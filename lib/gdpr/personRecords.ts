import type { Types } from 'mongoose'
import Activity, { type IActivityDocument } from '@/models/Activity'
import CampaignRecipient from '@/models/CampaignRecipient'
import Contact, { type IContactDocument } from '@/models/Contact'
import DataRequest from '@/models/DataRequest'
import Deal, { type IDealDocument } from '@/models/Deal'
import Lead, { type ILeadDocument } from '@/models/Lead'
import { ERASED_EMAIL_DOMAIN } from '@/utils/constants'

type Lean<T> = T & { _id: Types.ObjectId }

/**
 * Finds everything stored about the person behind a contact. Used by both the
 * export and the erasure, so that what is exported is also what gets erased.
 *
 * A record belongs to the person when it is linked to the contact, or when it
 * carries an address the contact has or had and is not linked to another contact.
 */
export async function findPersonRecords(organizationId: string, contactId: string) {
  const contact = await Contact.findOne({
    _id: contactId,
    organizationId,
  }).lean<Lean<IContactDocument> | null>()
  if (!contact) {
    throw new Error('Contact not found')
  }

  const [convertedLeads, recipientEmails, requestEmails] = await Promise.all([
    Lead.find({ organizationId, convertedToContactId: contactId }).lean<Lean<ILeadDocument>[]>(),
    CampaignRecipient.distinct('email', { organizationId, contactId }),
    DataRequest.distinct('contactEmail', { organizationId, contactId }),
  ])

  // Includes addresses the contact had earlier, and those of contacts erased by
  // versions that did not clean up everything.
  const emails = knownEmails([
    contact.email,
    ...convertedLeads.map((lead) => lead.email),
    ...recipientEmails,
    ...requestEmails,
  ])

  const otherContacts = await Contact.find({
    organizationId,
    _id: { $ne: contactId },
    email: { $in: emails },
  })
    .select('_id')
    .lean<Array<{ _id: Types.ObjectId }>>()
  const notOtherContacts = { $nin: otherContacts.map(({ _id }) => _id) }

  const leadFilter = {
    organizationId,
    $or: [
      { convertedToContactId: contactId },
      { email: { $in: emails }, convertedToContactId: notOtherContacts },
    ],
  }

  const [deals, leads] = await Promise.all([
    Deal.find({ organizationId, contactId }).lean<Lean<IDealDocument>[]>(),
    Lead.find(leadFilter).lean<Lean<ILeadDocument>[]>(),
  ])

  const activities = await Activity.find({
    organizationId,
    $or: [{ contactId }, { dealId: { $in: deals.map(({ _id }) => _id) } }],
  }).lean<Lean<IActivityDocument>[]>()

  return {
    contact,
    emails,
    convertedLeads,
    deals,
    leads,
    activities,
    /** Separate records that share an address. They are not part of the result. */
    sameAddressContacts: otherContacts.length,
    leadFilter,
    emailMessageFilter: {
      organizationId,
      $or: [
        { contactId },
        { to: { $in: emails }, contactId: notOtherContacts },
        { leadId: { $in: leads.map(({ _id }) => _id) } },
      ],
    },
    campaignRecipientFilter: {
      organizationId,
      $or: [{ contactId }, { email: { $in: emails }, contactId: notOtherContacts }],
    },
  }
}

function knownEmails(candidates: Array<string | undefined>): string[] {
  const emails = candidates
    .map((email) => email?.trim().toLowerCase() ?? '')
    // Data requests of contacts without an address say "unknown"
    .filter((email) => email.includes('@') && !email.endsWith(`@${ERASED_EMAIL_DOMAIN}`))
  return [...new Set(emails)]
}
