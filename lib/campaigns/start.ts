import { randomUUID } from 'crypto'
import { buildRecipientList } from '@/lib/campaignProcessor'
import Campaign, { type ICampaignDocument } from '@/models/Campaign'
import CampaignRecipient from '@/models/CampaignRecipient'
import EmailConfig from '@/models/EmailConfig'
import { HEARTBEAT_MS, LEASE_MS } from './delivery'

/** A campaign later than this (the app was down) is not sent without asking. */
const MAX_LATE_MS = 24 * 60 * 60 * 1000

export const NO_EMAIL_CONFIG = 'No email configuration found. Configure SMTP in Settings.'
export const NO_RECIPIENTS =
  'No contacts match the recipient filter, or all of them have no email address or are unsubscribed'

const UNLOCK = { 'delivery.leaseOwner': '', 'delivery.leaseUntil': '' }

type StartResult =
  | { status: 'started'; totalRecipients: number }
  | { status: 'no-recipients' }
  /** Somebody else is starting it, or it was changed or deleted meanwhile. */
  | { status: 'conflict' }

/** What sending needs to begin, both for the first time and after a pause. */
export const startUpdate = () => ({
  $set: { status: 'sending', 'delivery.startedAt': new Date() },
  $unset: { lastError: '', 'delivery.nextRunAt': '', 'delivery.connectionFailures': '' },
})

/**
 * Locks a campaign while its recipient list is built, so that a double click or
 * a second worker cannot build it twice. The lock expires by itself after a crash.
 */
function lockCampaign(
  filter: Record<string, unknown>,
  owner: string
): Promise<ICampaignDocument | null> {
  return Campaign.findOneAndUpdate(
    {
      ...filter,
      $or: [{ 'delivery.leaseUntil': null }, { 'delivery.leaseUntil': { $lt: new Date() } }],
    },
    {
      $set: {
        'delivery.leaseOwner': owner,
        'delivery.leaseUntil': new Date(Date.now() + LEASE_MS),
      },
    },
    { sort: { scheduledAt: 1 }, returnDocument: 'after', timestamps: false }
  ).exec()
}

/** Keeps the lock while `action` runs, however long a large list takes, then releases it. */
async function whileLocked<T>(
  campaign: ICampaignDocument,
  owner: string,
  action: () => Promise<T>
): Promise<T> {
  const lock = { ...scopeOf(campaign), 'delivery.leaseOwner': owner }
  const heartbeat = setInterval(() => {
    Campaign.updateOne(
      lock,
      { $set: { 'delivery.leaseUntil': new Date(Date.now() + LEASE_MS) } },
      { timestamps: false }
    ).catch(() => undefined)
  }, HEARTBEAT_MS)

  try {
    return await action()
  } finally {
    clearInterval(heartbeat)
    await Campaign.updateOne(lock, { $unset: UNLOCK }, { timestamps: false })
  }
}

/** Builds the recipient list of a draft or scheduled campaign and queues it for the worker. */
export async function startCampaign(id: string, organizationId: string): Promise<StartResult> {
  const owner = randomUUID()
  const campaign = await lockCampaign(
    { _id: id, organizationId, status: { $in: ['draft', 'scheduled'] } },
    owner
  )
  if (!campaign) return { status: 'conflict' }
  return whileLocked(campaign, owner, () => queueCampaign(campaign, owner))
}

/**
 * Starts the scheduled campaign that has been due the longest. Returns false
 * when there is none.
 *
 * Not scoped to an organization, on purpose: the worker serves all of them, and
 * everything done with the campaign afterwards is scoped to its organization.
 */
export async function startDueCampaign(): Promise<boolean> {
  const owner = randomUUID()
  const campaign = await lockCampaign(
    { status: 'scheduled', scheduledAt: { $lte: new Date() } },
    owner
  )
  if (!campaign) return false

  await whileLocked(campaign, owner, async () => {
    const problem = await startOrExplain(campaign, owner)
    if (!problem) return
    // Back to a draft, so that a person decides what happens next
    await Campaign.updateOne(unchanged(campaign, owner), {
      $set: { status: 'draft', lastError: `Scheduled sending did not start: ${problem}` },
      $unset: { scheduledAt: '' },
    })
  })
  return true
}

/** Returns the problem if the campaign cannot be sent. */
async function startOrExplain(
  campaign: ICampaignDocument,
  owner: string
): Promise<string | undefined> {
  if (Date.now() - (campaign.scheduledAt?.getTime() ?? 0) > MAX_LATE_MS) {
    return 'EuroCRM was not running at the scheduled time.'
  }
  if (!(await EmailConfig.exists({ organizationId: campaign.organizationId }))) {
    return NO_EMAIL_CONFIG
  }
  const result = await queueCampaign(campaign, owner)
  return result.status === 'no-recipients' ? NO_RECIPIENTS : undefined
}

async function queueCampaign(campaign: ICampaignDocument, owner: string): Promise<StartResult> {
  const recipients = { campaignId: campaign._id, organizationId: campaign.organizationId }

  // Leftovers of an attempt that never started sending
  await CampaignRecipient.deleteMany(recipients)
  const totalRecipients = await buildRecipientList(
    String(campaign._id),
    String(campaign.organizationId),
    campaign.recipientFilter
  )
  if (totalRecipients === 0) return { status: 'no-recipients' }

  const { $set, $unset } = startUpdate()
  const started = await Campaign.updateOne(unchanged(campaign, owner), {
    $set: {
      ...$set,
      stats: { totalRecipients, sent: 0, opened: 0, clicked: 0, failed: 0, unsubscribed: 0 },
    },
    $unset: { ...$unset, ...UNLOCK },
  })
  if (started.matchedCount === 1) return { status: 'started', totalRecipients }

  if (!(await Campaign.exists(scopeOf(campaign)))) await CampaignRecipient.deleteMany(recipients)
  return { status: 'conflict' }
}

const scopeOf = (campaign: ICampaignDocument) => ({
  _id: campaign._id,
  organizationId: campaign.organizationId,
})

/** Matches only while we hold the lock and nobody cancelled or moved the schedule. */
const unchanged = (campaign: ICampaignDocument, owner: string) => ({
  ...scopeOf(campaign),
  status: campaign.status,
  scheduledAt: campaign.scheduledAt ?? null,
  'delivery.leaseOwner': owner,
})
