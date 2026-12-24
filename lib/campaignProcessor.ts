import { connectDB } from '@/lib/db'
import Campaign from '@/models/Campaign'
import CampaignRecipient from '@/models/CampaignRecipient'
import Contact from '@/models/Contact'
import type { IContactDocument } from '@/models/Contact'
import type { Types } from 'mongoose'
import { ERASED_EMAIL_DOMAIN } from '@/utils/constants'

// ---------------------------------------------------------------------------
// Merge tag replacement
// ---------------------------------------------------------------------------

interface MergeContact {
  firstName?: string
  lastName?: string
  email?: string
  company?: string
}

const MERGE_TAG = /\{\{(firstName|lastName|email|company)\}\}/g

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char])
}

/**
 * Replaces {{firstName}}, {{lastName}}, {{email}}, {{company}} merge tags in an
 * HTML body. Values are escaped: contact data can originate from a public web
 * form, so it must never be interpreted as markup.
 */
export function replaceHtmlMergeTags(html: string, contact: MergeContact): string {
  return html.replace(MERGE_TAG, (_, key: keyof MergeContact) => escapeHtml(contact[key] ?? ''))
}

/** Same as `replaceHtmlMergeTags`, for plain-text bodies. Not safe for HTML. */
export function replaceTextMergeTags(text: string, contact: MergeContact): string {
  return text.replace(MERGE_TAG, (_, key: keyof MergeContact) => contact[key] ?? '')
}

// ---------------------------------------------------------------------------
// Helper: build recipient list from contact filter
// ---------------------------------------------------------------------------

interface RecipientFilter {
  tags?: string[]
  ownerId?: string
  country?: string
}

/**
 * Queries contacts matching the campaign recipient filter (scoped to orgId),
 * creates CampaignRecipient documents for those with an email address, and
 * returns how many were created.
 */
export async function buildRecipientList(
  campaignId: string,
  orgId: string,
  filter: RecipientFilter
): Promise<number> {
  await connectDB()

  const contactFilter: Record<string, unknown> = {
    organizationId: orgId,
    // Skips contacts without an address and contacts whose data was erased
    email: { $exists: true, $ne: '', $not: new RegExp(`@${ERASED_EMAIL_DOMAIN}$`) },
  }

  if (filter.tags && filter.tags.length > 0) {
    contactFilter.tags = { $in: filter.tags }
  }
  if (filter.ownerId) {
    contactFilter.ownerId = filter.ownerId
  }
  if (filter.country) {
    contactFilter.country = filter.country
  }

  const contacts = await Contact.find(contactFilter)
    .select('_id email')
    .sort({ _id: 1 })
    .lean<Array<Pick<IContactDocument, 'email'> & { _id: Types.ObjectId }>>()

  // One email per address, even when several contacts share it
  const contactsByEmail = new Map<string, { _id: Types.ObjectId; email: string }>()
  for (const { _id, email } of contacts) {
    if (email && !contactsByEmail.has(email.toLowerCase())) {
      contactsByEmail.set(email.toLowerCase(), { _id, email })
    }
  }

  if (contactsByEmail.size === 0) return 0

  await CampaignRecipient.insertMany(
    Array.from(contactsByEmail.values(), (contact) => ({
      campaignId,
      organizationId: orgId,
      contactId: contact._id,
      email: contact.email,
      status: 'pending' as const,
    }))
  )

  return contactsByEmail.size
}
