import { Types } from 'mongoose'
import { connectDB } from '@/lib/db'
import Campaign from '@/models/Campaign'
import CampaignRecipient from '@/models/CampaignRecipient'
import EmailMessage from '@/models/EmailMessage'

interface TrackingClient {
  ip?: string
  userAgent?: string
}

/**
 * A tracking id is either an EmailMessage's `trackingId` (individual emails) or
 * a CampaignRecipient's `_id` (campaigns). These endpoints are public, so there
 * is no organization to scope by: the id itself is the capability.
 */
export async function recordOpen(trackingId: string, client: TrackingClient): Promise<void> {
  await connectDB()

  const message = await EmailMessage.updateOne(
    { trackingId },
    { $push: { opens: { timestamp: new Date(), ...client } } }
  )
  if (message.matchedCount === 0) await recordCampaignEvent(trackingId, 'opened')
}

export async function recordClick(
  trackingId: string,
  url: string,
  client: TrackingClient
): Promise<void> {
  await connectDB()

  const message = await EmailMessage.updateOne(
    { trackingId },
    { $push: { clicks: { timestamp: new Date(), url, ...client } } }
  )
  if (message.matchedCount > 0) return

  // A click proves the email was opened, even when the client blocks images.
  await recordCampaignEvent(trackingId, 'opened')
  await recordCampaignEvent(trackingId, 'clicked')
}

/** Counts each recipient once per event, however often they open or click. */
async function recordCampaignEvent(
  recipientId: string,
  event: 'opened' | 'clicked'
): Promise<void> {
  if (!/^[0-9a-f]{24}$/i.test(recipientId)) return

  const timestampField = event === 'opened' ? 'openedAt' : 'clickedAt'

  const recipient = await CampaignRecipient.findOneAndUpdate(
    {
      _id: new Types.ObjectId(recipientId),
      // `sending`: the email can be opened before the worker records it as sent
      status: { $in: ['sending', 'sent', 'opened', 'clicked'] },
      [timestampField]: null,
    },
    { $set: { [timestampField]: new Date() } }
  ).lean<{ campaignId: Types.ObjectId; organizationId: Types.ObjectId } | null>()

  if (!recipient) return

  await Promise.all([
    // `sending` is left alone; the worker derives the status from the timestamps
    CampaignRecipient.updateOne(
      {
        _id: recipientId,
        status: { $in: event === 'opened' ? ['sent'] : ['sent', 'opened'] },
      },
      { $set: { status: event } }
    ),
    Campaign.updateOne(
      { _id: recipient.campaignId, organizationId: recipient.organizationId },
      { $inc: { [`stats.${event}`]: 1 } }
    ),
  ])
}
