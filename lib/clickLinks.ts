import { replaceHtmlMergeTags, type MergeContact } from '@/lib/campaignProcessor'
import { connectDB } from '@/lib/db'
import { isSignatureValid, sign } from '@/lib/signing'
import Campaign from '@/models/Campaign'
import CampaignRecipient from '@/models/CampaignRecipient'
import Contact from '@/models/Contact'
import EmailMessage from '@/models/EmailMessage'
import type { Types } from 'mongoose'

const PURPOSE = 'click'
const signedText = (trackingId: string, url: string) => `${trackingId}\n${url}`

/** Matches the opening of a link up to its address: `<a class="x" href="https://..."`. */
const LINK = /<a\s+([^>]*?)href=["']([^"']+)["']/gi

/** `&` is written `&amp;` in an HTML attribute; the redirect needs the real URL. */
function decodeAmpersands(attributeValue: string): string {
  return attributeValue.replace(/&(amp|#38|#x26);/gi, '&')
}

/**
 * Rewrites all <a href="..."> links to go through the click tracker:
 * /api/email/track/click?tid=<trackingId>&url=<encodedUrl>&sig=<signature>
 *
 * The signature proves that the link comes from us. Without it, anyone could
 * make a link that starts with our domain and leads to their page.
 */
export function rewriteLinks(html: string, trackingId: string): string {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000'

  return html.replace(LINK, (match, attrs: string, href: string) => {
    // Only web links can be redirected to; leaves mailto:, tel:, #anchors etc.
    if (!/^https?:\/\//i.test(href) || href.includes('/api/email/track/')) return match
    // Unsubscribing is not interest in the campaign, and must not depend on the tracker
    if (href.startsWith(`${appUrl}/api/public/unsubscribe/`)) return match

    const url = decodeAmpersands(href)
    const signature = sign(PURPOSE, signedText(trackingId, url)).toString('base64url')
    const trackUrl = `${appUrl}/api/email/track/click?tid=${encodeURIComponent(trackingId)}&amp;url=${encodeURIComponent(url)}&amp;sig=${signature}`
    return `<a ${attrs}href="${trackUrl}"`
  })
}

/** Whether we put this link into an email, so that it is safe to redirect to. */
export async function isOwnLink(
  trackingId: string,
  url: string,
  signature: string | null
): Promise<boolean> {
  if (
    signature &&
    isSignatureValid(PURPOSE, signedText(trackingId, url), Buffer.from(signature, 'base64url'))
  ) {
    return true
  }
  // Emails sent before links were signed, or before ENCRYPTION_KEY was changed
  const html = await findSentHtml(trackingId)
  return Array.from(html?.matchAll(LINK) ?? []).some(([, , href]) => decodeAmpersands(href) === url)
}

/**
 * The body of an email that was sent. As in lib/emailTracking.ts, the tracking
 * id is the capability, so there is no organization to scope the first lookup by.
 */
async function findSentHtml(trackingId: string): Promise<string | undefined> {
  await connectDB()

  const message = await EmailMessage.findOne({ trackingId })
    .select('htmlBody')
    .lean<{ htmlBody: string } | null>()
  if (message) return message.htmlBody
  if (!/^[0-9a-f]{24}$/i.test(trackingId)) return

  const recipient = await CampaignRecipient.findOne({ _id: trackingId })
    .select('campaignId contactId organizationId')
    .lean<Record<'campaignId' | 'contactId' | 'organizationId', Types.ObjectId> | null>()
  if (!recipient) return

  const { organizationId } = recipient
  const [campaign, contact] = await Promise.all([
    Campaign.findOne({ _id: recipient.campaignId, organizationId })
      .select('htmlBody')
      .lean<{ htmlBody: string } | null>(),
    Contact.findOne({ _id: recipient.contactId, organizationId }).lean<MergeContact | null>(),
  ])
  return campaign ? replaceHtmlMergeTags(campaign.htmlBody, contact ?? {}) : undefined
}
