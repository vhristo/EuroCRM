import { connectDB } from '@/lib/db'
import Activity from '@/models/Activity'
import CampaignRecipient from '@/models/CampaignRecipient'
import Contact from '@/models/Contact'
import DataRequest from '@/models/DataRequest'
import Deal from '@/models/Deal'
import EmailMessage from '@/models/EmailMessage'
import Lead from '@/models/Lead'
import WebhookDelivery from '@/models/WebhookDelivery'
import { ERASED_EMAIL_DOMAIN } from '@/utils/constants'
import { findPersonRecords } from './personRecords'
import { createRedactor } from './redact'

const REDACTED_NAME = 'REDACTED'
const REDACTED_TEXT = '[Redacted - contact data erased per GDPR request]'

export interface ErasureResult {
  /** What was erased, for the audit trail. Must not contain personal data. */
  anonymizedFields: string[]
  /** Other contacts with the same address. They are separate records and were left alone. */
  sameAddressContacts: number
}

/**
 * Erases a contact's personal data everywhere it is stored.
 *
 * Can be repeated. The contact comes last because its name and address are what
 * finds the rest: if a step fails, running the erasure again finishes the job.
 */
export async function anonymizeContact(
  organizationId: string,
  contactId: string
): Promise<ErasureResult> {
  await connectDB()

  const {
    contact,
    emails,
    convertedLeads,
    deals,
    leads,
    activities,
    sameAddressContacts,
    leadFilter,
    emailMessageFilter,
    campaignRecipientFilter,
  } = await findPersonRecords(organizationId, contactId)

  const erasedEmail = `redacted-${contactId}@${ERASED_EMAIL_DOMAIN}`
  const anonymizedFields: string[] = []
  const report = (what: string, count: number) => {
    if (count > 0) anonymizedFields.push(`${what} (${count})`)
  }

  const redact = createRedactor([
    ...emails,
    contact.phone,
    `${contact.firstName} ${contact.lastName}`,
    `${contact.lastName} ${contact.firstName}`,
    contact.firstName,
    contact.lastName,
    ...convertedLeads.flatMap((lead) => [lead.name, lead.phone]),
  ].filter((term) => term !== REDACTED_NAME && term !== `${REDACTED_NAME} ${REDACTED_NAME}`))

  // --- Webhook delivery logs, which hold copies of all of these records -----

  const recordIds = [
    contactId,
    ...[...leads, ...deals, ...activities].map(({ _id }) => String(_id)),
  ]
  const deliveries = await WebhookDelivery.deleteMany({
    organizationId,
    $or: [
      { 'payload.id': { $in: recordIds } },
      { 'payload.contactId': contactId },
      { 'payload.email': { $in: emails } },
    ],
  })
  report('webhook delivery logs deleted', deliveries.deletedCount)

  // --- Activities and deals: kept as business records ------------------------

  for (const activity of activities) {
    const isLinked = String(activity.contactId) === contactId
    await Activity.updateOne(
      { _id: activity._id, organizationId },
      isLinked
        ? {
            $set: { subject: redact(activity.subject), description: REDACTED_TEXT },
            $unset: { contactId: '' },
          }
        : {
            $set: {
              subject: redact(activity.subject),
              ...(activity.description && { description: redact(activity.description) }),
            },
          }
    )
  }
  report('activities redacted and unlinked', activities.length)

  for (const deal of deals) {
    await Deal.updateOne(
      { _id: deal._id, organizationId },
      {
        $set: {
          title: redact(deal.title),
          ...(deal.notes && { notes: redact(deal.notes) }),
          ...(deal.lostReason && { lostReason: redact(deal.lostReason) }),
          ...Object.fromEntries(
            Object.entries(deal.customFields ?? {})
              .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
              .map(([key, value]) => [`customFields.${key}`, redact(value)])
          ),
        },
        $unset: { contactId: '' },
      }
    )
  }
  report('deals redacted and unlinked', deals.length)

  // --- Emails ----------------------------------------------------------------

  const messages = await EmailMessage.updateMany(
    emailMessageFilter,
    [
      {
        $set: {
          to: erasedEmail,
          subject: REDACTED_TEXT,
          htmlBody: REDACTED_TEXT,
          // A new id stops opens and clicks from recording an IP address again
          trackingId: { $concat: ['erased-', { $toString: '$_id' }] },
          opens: {
            $map: { input: '$opens', as: 'open', in: { timestamp: '$$open.timestamp' } },
          },
          clicks: {
            $map: {
              input: '$clicks',
              as: 'click',
              in: { timestamp: '$$click.timestamp', url: '[redacted]' },
            },
          },
        },
      },
      { $unset: ['textBody', 'errorMessage', 'formReplyKey'] },
    ],
    { updatePipeline: true }
  )
  report('sent emails redacted', messages.matchedCount)

  const isPending = { $eq: ['$status', 'pending'] }
  const recipients = await CampaignRecipient.updateMany(
    campaignRecipientFilter,
    [
      {
        $set: {
          email: erasedEmail,
          // A campaign that is still being sent must skip this recipient
          status: { $cond: [isPending, 'failed', '$status'] },
          errorMessage: { $cond: [isPending, "The contact's data was erased", '$$REMOVE'] },
        },
      },
    ],
    { updatePipeline: true }
  )
  report('campaign recipients redacted', recipients.matchedCount)

  // --- Leads -----------------------------------------------------------------

  const erasedLeads = await Lead.updateMany(leadFilter, {
    $set: {
      name: REDACTED_NAME,
      email: erasedEmail,
      phone: null,
      company: null,
      tags: [],
      notes: null,
      customFields: {},
    },
  })
  report('leads anonymized', erasedLeads.matchedCount)

  // --- Data requests: kept as the audit trail --------------------------------

  // Older versions stored a full copy of the data with each export.
  const requests = await DataRequest.updateMany(
    { organizationId, contactId },
    { $set: { contactEmail: erasedEmail }, $unset: { 'result.exportData': '' } }
  )
  report('data requests stripped of address and exports', requests.matchedCount)

  // --- The contact itself ----------------------------------------------------

  const contactUpdates = {
    firstName: REDACTED_NAME,
    lastName: REDACTED_NAME,
    email: erasedEmail,
    phone: null,
    company: null,
    jobTitle: null,
    country: null,
    city: null,
    address: null,
    tags: [],
    notes: null,
    customFields: {},
  }
  await Contact.updateOne({ _id: contactId, organizationId }, { $set: contactUpdates })
  anonymizedFields.push(...Object.keys(contactUpdates).map((field) => `contact.${field}`))

  return { anonymizedFields, sameAddressContacts }
}
