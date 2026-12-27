import { connectDB } from '@/lib/db'
import Campaign from '@/models/Campaign'
import CampaignRecipient from '@/models/CampaignRecipient'
import Contact from '@/models/Contact'
import type { IContactDocument } from '@/models/Contact'
import type { Types } from 'mongoose'
import { ERASED_EMAIL_DOMAIN } from '@/utils/constants'
import { getSuppressedHashes, hashEmail } from '@/lib/campaigns/suppression'

// ---------------------------------------------------------------------------
// Merge tag replacement
// ---------------------------------------------------------------------------

export interface MergeContact {
  firstName?: string
  lastName?: string
  email?: string
  company?: string
}

type MergeValues = MergeContact & { unsubscribeUrl?: string }

const MERGE_TAG = /\{\{(firstName|lastName|email|company|unsubscribeUrl)\}\}/g

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char])
}

/**
 * Replaces the merge tags in an HTML body. Values are escaped: contact data can originate from a public web
 * form, so it must never be interpreted as markup.
 */
export function replaceHtmlMergeTags(html: string, contact: MergeValues): string {
  return html.replace(MERGE_TAG, (_, key: keyof MergeValues) => escapeHtml(contact[key] ?? ''))
}

/** Same as `replaceHtmlMergeTags`, for plain-text bodies. Not safe for HTML. */
export function replaceTextMergeTags(text: string, contact: MergeValues): string {
  return text.replace(MERGE_TAG, (_, key: keyof MergeValues) => contact[key] ?? '')
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const UNSUBSCRIBE_TAG = '{{unsubscribeUrl}}'

interface Sender {
  organizationName: string
  unsubscribeUrl: string
}

/** Says who sent the email and how to stop getting more, for both versions of the body. */
export function unsubscribeFooter({ organizationName, unsubscribeUrl }: Sender): {
  html: string
  text: string
} {
  return {
    html: `<p style="margin:32px 0 0;font:12px/1.5 sans-serif;color:#6b7280;text-align:center">You received this email from ${escapeHtml(organizationName)}. <a href="${escapeHtml(unsubscribeUrl)}" style="color:#6b7280">Unsubscribe</a></p>`,
    text: `\n\n--\nYou received this email from ${organizationName}.\nUnsubscribe: ${unsubscribeUrl}\n`,
  }
}

interface CampaignContent {
  subject: string
  htmlBody: string
  textBody?: string
}

/**
 * Fills in a campaign for one contact. Every body ends up with an unsubscribe
 * link: a footer is added unless the author placed {{unsubscribeUrl}}.
 */
export function renderCampaign(
  campaign: CampaignContent,
  contact: MergeContact,
  sender: Sender
): CampaignContent {
  const values: MergeValues = {
    firstName: contact.firstName,
    lastName: contact.lastName,
    email: contact.email,
    company: contact.company,
    unsubscribeUrl: sender.unsubscribeUrl,
  }

  const footer = unsubscribeFooter(sender)

  let htmlBody = replaceHtmlMergeTags(campaign.htmlBody, values)
  if (!campaign.htmlBody.includes(UNSUBSCRIBE_TAG)) {
    // A function, because `$` has a special meaning in a replacement string
    htmlBody = /<\/body>/i.test(htmlBody)
      ? htmlBody.replace(/<\/body>/i, (tag) => footer.html + tag)
      : htmlBody + footer.html
  }

  let textBody: string | undefined
  if (campaign.textBody) {
    textBody = replaceTextMergeTags(campaign.textBody, values)
    if (!campaign.textBody.includes(UNSUBSCRIBE_TAG)) {
      textBody += footer.text
    }
  }

  return { subject: replaceTextMergeTags(campaign.subject, contact), htmlBody, textBody }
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
 * creates CampaignRecipient documents for those with an email address that has
 * not unsubscribed, and returns how many were created.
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

  const [contacts, suppressed] = await Promise.all([
    Contact.find(contactFilter)
      .select('_id email')
      .sort({ _id: 1 })
      .lean<Array<Pick<IContactDocument, 'email'> & { _id: Types.ObjectId }>>(),
    getSuppressedHashes(orgId),
  ])

  // One email per address, even when several contacts share it
  const contactsByEmail = new Map<string, { _id: Types.ObjectId; email: string }>()
  for (const { _id, email } of contacts) {
    if (email && !contactsByEmail.has(email.toLowerCase()) && !suppressed.has(hashEmail(email))) {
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
