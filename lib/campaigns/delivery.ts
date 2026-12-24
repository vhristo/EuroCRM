import type { Types } from 'mongoose'
import { createTransporter, sendEmail } from '@/lib/email'
import { renderCampaign, type MergeContact } from '@/lib/campaignProcessor'
import Campaign, { type ICampaignDocument } from '@/models/Campaign'
import CampaignRecipient, { type ICampaignRecipientDocument } from '@/models/CampaignRecipient'
import Contact from '@/models/Contact'
import EmailConfig from '@/models/EmailConfig'
import Organization from '@/models/Organization'
import { ERASED_EMAIL_DOMAIN } from '@/utils/constants'
import { classifySendError, errorMessage, isAuthError } from './smtpErrors'
import { getUnsubscribedAt, hashEmail } from './suppression'
import { createUnsubscribeToken, unsubscribeUrl } from './unsubscribeLink'

/** Recipients handled before another campaign gets a turn. */
const BATCH_SIZE = 50
const MAX_ATTEMPTS = 3
const MAX_CONNECTION_FAILURES = 3
/** This many temporary rejections in a row look like rate limiting. */
const MAX_CONSECUTIVE_TEMPORARY = 3

const MINUTE = 60_000
export const LEASE_MS = 2 * MINUTE
export const HEARTBEAT_MS = 30_000

type Lease = { _id: Types.ObjectId; 'delivery.leaseOwner': string }

/**
 * Sends the next batch of a campaign. The caller must hold the campaign's lease
 * as `owner`; it is released here.
 *
 * A recipient moves to `sending` before the SMTP conversation starts. If the
 * process dies in between we cannot tell whether the message arrived, so it is
 * marked failed instead of being sent again: missing one email beats sending
 * someone the same campaign twice.
 */
export async function deliverBatch(campaign: ICampaignDocument, owner: string): Promise<void> {
  const lease: Lease = { _id: campaign._id as Types.ObjectId, 'delivery.leaseOwner': owner }
  // Keeps the lease alive through one slow SMTP conversation.
  const heartbeat = setInterval(() => {
    renewLease(lease).catch(() => undefined)
  }, HEARTBEAT_MS)

  let nextRunAt: Date | undefined
  try {
    nextRunAt = await runBatch(campaign, lease)
  } finally {
    clearInterval(heartbeat)
    await Campaign.updateOne(
      lease,
      {
        $set: { 'delivery.lastBatchAt': new Date(), 'delivery.nextRunAt': nextRunAt ?? new Date() },
        $unset: { 'delivery.leaseOwner': '', 'delivery.leaseUntil': '' },
      },
      { timestamps: false }
    )
  }
}

/** Returns when the campaign should run next; undefined means as soon as possible. */
async function runBatch(campaign: ICampaignDocument, lease: Lease): Promise<Date | undefined> {
  await failInterruptedRecipients(campaign)

  const config = await EmailConfig.findOne({ organizationId: campaign.organizationId })
  if (!config) {
    await pauseWithError(lease, 'No email configuration found. Configure SMTP in Settings.')
    return
  }

  let transporter: ReturnType<typeof createTransporter>
  try {
    transporter = createTransporter(config, { reuseConnection: true })
  } catch (error: unknown) {
    console.error('[campaigns] could not read the SMTP configuration', error)
    await pauseWithError(lease, 'The SMTP password could not be read. Save it again in Settings.')
    return
  }

  try {
    // Finds a broken server or wrong password before any recipient is touched.
    try {
      await transporter.verify()
    } catch (error: unknown) {
      return await handleConnectionFailure(campaign, lease, error)
    }

    const organization = await Organization.findOne({ _id: campaign.organizationId })
      .select('name')
      .lean<{ name: string } | null>()
    const organizationName = organization?.name ?? config.fromName

    let consecutiveTemporary = 0

    for (let i = 0; i < BATCH_SIZE; i++) {
      // Also notices that the campaign was paused.
      if (!(await renewLease(lease))) return

      const recipient = await claimRecipient(campaign)
      if (!recipient) return await finishOrWait(campaign, lease)

      const contact = await Contact.findOne({
        _id: recipient.contactId,
        organizationId: campaign.organizationId,
      }).lean<MergeContact | null>()

      if (!contact || contact.email?.endsWith(`@${ERASED_EMAIL_DOMAIN}`)) {
        await markFailed(campaign, recipient, 'The contact was deleted before the email was sent')
        continue
      }

      // They may have unsubscribed since the recipient list was built.
      const emailHash = hashEmail(recipient.email)
      if (await getUnsubscribedAt(campaign.organizationId, emailHash)) {
        await markFailed(campaign, recipient, 'Unsubscribed before the email was sent')
        continue
      }

      const link = unsubscribeUrl(
        createUnsubscribeToken({
          organizationId: String(campaign.organizationId),
          recipientId: String(recipient._id),
          emailHash,
        })
      )

      try {
        await sendEmail(
          config,
          {
            to: recipient.email,
            ...renderCampaign(campaign, contact, { organizationName, unsubscribeUrl: link }),
            unsubscribeUrl: link,
            trackingId: String(recipient._id),
          },
          transporter
        )
      } catch (error: unknown) {
        switch (classifySendError(error)) {
          case 'connection':
            await returnToQueue(recipient, { countAttempt: false })
            return await handleConnectionFailure(campaign, lease, error)

          case 'temporary':
            if (recipient.attempts >= MAX_ATTEMPTS) {
              await markFailed(campaign, recipient, errorMessage(error))
            } else {
              await returnToQueue(recipient, {
                countAttempt: true,
                retryAt: new Date(Date.now() + recipient.attempts * 5 * MINUTE),
              })
            }
            consecutiveTemporary++
            if (consecutiveTemporary >= MAX_CONSECUTIVE_TEMPORARY) {
              return new Date(Date.now() + MINUTE)
            }
            continue

          case 'rejected':
            await markFailed(campaign, recipient, errorMessage(error))
            consecutiveTemporary = 0
            continue

          case 'unknown':
            await markFailed(
              campaign,
              recipient,
              `Connection lost while sending, so it may have been delivered: ${errorMessage(error)}`
            )
            return await handleConnectionFailure(campaign, lease, error)
        }
      }

      consecutiveTemporary = 0
      await markSent(campaign, recipient)
      await clearConnectionFailures(campaign, lease)
    }
  } finally {
    transporter.close()
  }
}

async function renewLease(lease: Lease): Promise<boolean> {
  const result = await Campaign.updateOne(
    { ...lease, status: 'sending' },
    { $set: { 'delivery.leaseUntil': new Date(Date.now() + LEASE_MS) } },
    { timestamps: false }
  )
  return result.matchedCount === 1
}

// ---------------------------------------------------------------------------
// Recipients
// ---------------------------------------------------------------------------

function recipientsOf(campaign: ICampaignDocument) {
  return { campaignId: campaign._id, organizationId: campaign.organizationId }
}

function claimRecipient(campaign: ICampaignDocument): Promise<ICampaignRecipientDocument | null> {
  return CampaignRecipient.findOneAndUpdate(
    {
      ...recipientsOf(campaign),
      status: 'pending',
      // `null` also matches recipients without the field
      $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: new Date() } }],
    },
    { $set: { status: 'sending' }, $inc: { attempts: 1 } },
    { sort: { _id: 1 }, returnDocument: 'after' }
  ).exec()
}

async function returnToQueue(
  recipient: ICampaignRecipientDocument,
  opts: { countAttempt: boolean; retryAt?: Date }
): Promise<void> {
  await CampaignRecipient.updateOne(
    { _id: recipient._id, organizationId: recipient.organizationId, status: 'sending' },
    {
      $set: { status: 'pending', nextAttemptAt: opts.retryAt ?? null },
      ...(opts.countAttempt ? {} : { $inc: { attempts: -1 } }),
    }
  )
}

async function markSent(
  campaign: ICampaignDocument,
  recipient: ICampaignRecipientDocument
): Promise<void> {
  // An open or click can be recorded before we get here, so derive the status
  // from the timestamps instead of overwriting it.
  await CampaignRecipient.updateOne(
    { _id: recipient._id, organizationId: recipient.organizationId },
    [
      {
        $set: {
          sentAt: new Date(),
          status: {
            $cond: [
              { $ifNull: ['$clickedAt', false] },
              'clicked',
              { $cond: [{ $ifNull: ['$openedAt', false] }, 'opened', 'sent'] },
            ],
          },
        },
      },
    ],
    { updatePipeline: true }
  )
  await incrementStat(campaign, 'sent', 1)
}

async function markFailed(
  campaign: ICampaignDocument,
  recipient: ICampaignRecipientDocument,
  message: string
): Promise<void> {
  await CampaignRecipient.updateOne(
    { _id: recipient._id, organizationId: recipient.organizationId },
    { $set: { status: 'failed', errorMessage: message } }
  )
  await incrementStat(campaign, 'failed', 1)
}

/** Holding the lease means nobody else is sending, so these are leftovers of a crash. */
async function failInterruptedRecipients(campaign: ICampaignDocument): Promise<void> {
  const { modifiedCount } = await CampaignRecipient.updateMany(
    { ...recipientsOf(campaign), status: 'sending' },
    {
      $set: {
        status: 'failed',
        errorMessage: 'Interrupted while sending, so it may have been delivered',
      },
    }
  )
  if (modifiedCount > 0) await incrementStat(campaign, 'failed', modifiedCount)
}

// ---------------------------------------------------------------------------
// Campaign
// ---------------------------------------------------------------------------

async function incrementStat(
  campaign: ICampaignDocument,
  stat: 'sent' | 'failed',
  by: number
): Promise<void> {
  await Campaign.updateOne(
    { _id: campaign._id, organizationId: campaign.organizationId },
    { $inc: { [`stats.${stat}`]: by } }
  )
}

async function finishOrWait(
  campaign: ICampaignDocument,
  lease: Lease
): Promise<Date | undefined> {
  const waiting = await CampaignRecipient.findOne({ ...recipientsOf(campaign), status: 'pending' })
    .sort({ nextAttemptAt: 1 })
    .lean<{ nextAttemptAt?: Date | null } | null>()
  if (waiting) return waiting.nextAttemptAt ?? undefined

  // Recount rather than trust the running totals: a crash between updating a
  // recipient and its campaign would leave them off by one.
  const [sent, failed] = await Promise.all([
    CampaignRecipient.countDocuments({
      ...recipientsOf(campaign),
      status: { $in: ['sent', 'opened', 'clicked'] },
    }),
    CampaignRecipient.countDocuments({ ...recipientsOf(campaign), status: 'failed' }),
  ])

  await Campaign.updateOne(
    { ...lease, status: 'sending' },
    {
      $set: { status: 'sent', 'stats.sent': sent, 'stats.failed': failed },
      $unset: { lastError: '' },
    }
  )
}

/** Only a delivered email resets the count: some servers accept the login and then drop every message. */
async function clearConnectionFailures(campaign: ICampaignDocument, lease: Lease): Promise<void> {
  if (!campaign.delivery?.connectionFailures) return
  campaign.delivery.connectionFailures = 0
  await Campaign.updateOne(lease, {
    $unset: { 'delivery.connectionFailures': '', lastError: '' },
  })
}

async function handleConnectionFailure(
  campaign: ICampaignDocument,
  lease: Lease,
  error: unknown
): Promise<Date | undefined> {
  const message = `Mail server connection failed: ${errorMessage(error)}`
  const failures = (campaign.delivery?.connectionFailures ?? 0) + 1

  if (isAuthError(error) || failures >= MAX_CONNECTION_FAILURES) {
    await pauseWithError(lease, message)
    return
  }

  await Campaign.updateOne(lease, {
    $set: { 'delivery.connectionFailures': failures, lastError: message },
  })
  return new Date(Date.now() + failures * MINUTE)
}

async function pauseWithError(lease: Lease, message: string): Promise<void> {
  await Campaign.updateOne(
    { ...lease, status: 'sending' },
    { $set: { status: 'paused', lastError: message } }
  )
}
