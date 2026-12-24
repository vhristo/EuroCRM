import type { Types } from 'mongoose'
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

  const contact = await Contact.findOne({ _id: contactId, organizationId }).lean<{
    firstName: string
    lastName: string
    email?: string
    phone?: string
  } | null>()
  if (!contact) {
    throw new Error('Contact not found')
  }

  const erasedEmail = `redacted-${contactId}@${ERASED_EMAIL_DOMAIN}`
  const anonymizedFields: string[] = []
  const report = (what: string, count: number) => {
    if (count > 0) anonymizedFields.push(`${what} (${count})`)
  }

  // --- What identifies this person -----------------------------------------

  const convertedLeads = await Lead.find({ organizationId, convertedToContactId: contactId })
    .select('name email phone')
    .lean<Array<{ name: string; email?: string; phone?: string }>>()

  // Includes addresses the contact had earlier, and those of contacts erased by
  // versions that did not clean up everything.
  const emails = knownEmails([
    contact.email,
    ...convertedLeads.map((lead) => lead.email),
    ...(await CampaignRecipient.distinct('email', { organizationId, contactId })),
    ...(await DataRequest.distinct('contactEmail', { organizationId, contactId })),
  ])

  const otherContacts = await Contact.find({
    organizationId,
    _id: { $ne: contactId },
    email: { $in: emails },
  })
    .select('_id')
    .lean<Array<{ _id: Types.ObjectId }>>()

  // Records that name the address but belong to another contact are theirs.
  const notOtherContacts = { $nin: otherContacts.map(({ _id }) => _id) }

  const leadFilter = {
    organizationId,
    $or: [
      { convertedToContactId: contactId },
      { email: { $in: emails }, convertedToContactId: notOtherContacts },
    ],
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

  const [deals, leadIds] = await Promise.all([
    Deal.find({ organizationId, contactId }).lean<LeanDeal[]>(),
    Lead.distinct('_id', leadFilter),
  ])
  const dealIds = deals.map(({ _id }) => _id)

  const activities = await Activity.find({
    organizationId,
    $or: [{ contactId }, { dealId: { $in: dealIds } }],
  }).lean<LeanActivity[]>()

  // --- Webhook delivery logs, which hold copies of all of these records -----

  const recordIds = [contactId, ...[...leadIds, ...dealIds, ...activities.map((a) => a._id)].map(String)]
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
    {
      organizationId,
      $or: [{ contactId }, { to: { $in: emails }, contactId: notOtherContacts }],
    },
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
      { $unset: ['textBody', 'errorMessage'] },
    ],
    { updatePipeline: true }
  )
  report('sent emails redacted', messages.matchedCount)

  const isPending = { $eq: ['$status', 'pending'] }
  const recipients = await CampaignRecipient.updateMany(
    {
      organizationId,
      $or: [{ contactId }, { email: { $in: emails }, contactId: notOtherContacts }],
    },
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

  const leads = await Lead.updateMany(leadFilter, {
    $set: {
      name: REDACTED_NAME,
      email: erasedEmail,
      phone: null,
      company: null,
      notes: null,
      customFields: {},
    },
  })
  report('leads anonymized', leads.matchedCount)

  // --- Data requests: kept as the audit trail --------------------------------

  // A completed export holds a full copy of the data.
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

  return { anonymizedFields, sameAddressContacts: otherContacts.length }
}

interface LeanDeal {
  _id: Types.ObjectId
  title: string
  notes?: string
  lostReason?: string
  customFields?: Record<string, unknown>
}

interface LeanActivity {
  _id: Types.ObjectId
  subject: string
  description?: string
  contactId?: Types.ObjectId
}

function knownEmails(candidates: Array<string | undefined>): string[] {
  const emails = candidates
    .map((email) => email?.trim().toLowerCase() ?? '')
    // Data requests of contacts without an address say "unknown"
    .filter((email) => email.includes('@') && !email.endsWith(`@${ERASED_EMAIL_DOMAIN}`))
  return [...new Set(emails)]
}
