import type { Types } from 'mongoose'
import { getUnsubscribedAt, hashEmail } from '@/lib/campaigns/suppression'
import { connectDB } from '@/lib/db'
import Campaign from '@/models/Campaign'
import CampaignRecipient, { type ICampaignRecipientDocument } from '@/models/CampaignRecipient'
import DataRequest, { type IDataRequestDocument } from '@/models/DataRequest'
import EmailMessage, { type IEmailMessageDocument } from '@/models/EmailMessage'
import { findPersonRecords } from './personRecords'

/** Everything stored about the person behind a contact, for a GDPR access request. */
export async function exportContactData(
  organizationId: string,
  contactId: string
): Promise<Record<string, unknown>> {
  await connectDB()

  const person = await findPersonRecords(organizationId, contactId)

  const [messages, recipients, requests, unsubscribes] = await Promise.all([
    EmailMessage.find(person.emailMessageFilter)
      .sort({ createdAt: 1 })
      .lean<IEmailMessageDocument[]>(),
    CampaignRecipient.find(person.campaignRecipientFilter)
      .sort({ _id: 1 })
      .lean<ICampaignRecipientDocument[]>(),
    DataRequest.find({ organizationId, contactId })
      .sort({ createdAt: 1 })
      .lean<Array<IDataRequestDocument & { createdAt: Date }>>(),
    Promise.all(
      person.emails.map(async (email) => ({
        email,
        unsubscribedAt: await getUnsubscribedAt(organizationId, hashEmail(email)),
      }))
    ),
  ])

  const campaigns = await Campaign.find({
    organizationId,
    _id: { $in: recipients.map(({ campaignId }) => campaignId) },
  })
    .select('name subject')
    .lean<Array<{ _id: Types.ObjectId; name: string; subject: string }>>()
  const campaignsById = new Map(campaigns.map((campaign) => [String(campaign._id), campaign]))

  return {
    exportedAt: new Date().toISOString(),
    contact: sanitize(person.contact),
    deals: person.deals.map(sanitize),
    activities: person.activities.map(sanitize),
    leads: person.leads.map(sanitize),
    emails: messages.map((message) => ({
      to: message.to,
      from: message.from,
      subject: message.subject,
      htmlBody: message.htmlBody,
      textBody: message.textBody,
      status: message.status,
      sentAt: message.sentAt,
      opens: message.opens,
      clicks: message.clicks,
    })),
    campaigns: recipients.map((recipient) => {
      const campaign = campaignsById.get(String(recipient.campaignId))
      return {
        campaign: campaign?.name,
        subject: campaign?.subject,
        email: recipient.email,
        status: recipient.status,
        sentAt: recipient.sentAt,
        openedAt: recipient.openedAt,
        clickedAt: recipient.clickedAt,
        unsubscribedAt: recipient.unsubscribedAt,
      }
    }),
    campaignSubscriptions: unsubscribes,
    dataRequests: requests.map((request) => ({
      type: request.type,
      status: request.status,
      createdAt: request.createdAt,
      completedAt: request.completedAt,
    })),
  }
}

function sanitize(doc: object): Record<string, unknown> {
  const { __v, ...rest } = doc as Record<string, unknown>
  void __v
  return rest
}
