import { nanoid } from 'nanoid'
import type { Types } from 'mongoose'
import { z } from 'zod'
import { escapeHtml, unsubscribeFooter } from '@/lib/campaignProcessor'
import { getUnsubscribedAt, hashEmail } from '@/lib/campaigns/suppression'
import { createUnsubscribeToken, unsubscribeUrl } from '@/lib/campaigns/unsubscribeLink'
import { connectDB } from '@/lib/db'
import { sendEmail } from '@/lib/email'
import Contact from '@/models/Contact'
import EmailConfig from '@/models/EmailConfig'
import EmailMessage from '@/models/EmailMessage'
import Organization from '@/models/Organization'
import { formatCurrency, formatDate } from '@/utils/formatters'
import type { ActionContext, ActionResult } from './actions'
import { replaceTemplateVars } from './templateReplacer'
import type { WorkflowEntityName } from './updatableFields'

const HOUR_MS = 60 * 60 * 1000
/** Per company. Keeps a public form from being used to send emails in bulk. */
const MAX_FORM_REPLIES_PER_HOUR = 100

/** Web addresses, also without `https://`, because mail programs make those clickable too. */
const WEB_ADDRESS = /:\/\/|[\p{L}\p{N}-]\.\p{L}{2,}/u

/**
 * Sends the email of a `send_email` action and records it like any other email.
 *
 * Errors end up in the execution log, which a GDPR erasure does not search, so
 * they must not contain the address.
 */
export async function executeSendEmail(
  config: Record<string, unknown>,
  entity: Record<string, unknown>,
  entityName: WorkflowEntityName | null,
  context: ActionContext
): Promise<ActionResult> {
  const { to: toTemplate, subject, body } = config
  if (!isFilled(toTemplate) || !isFilled(subject) || !isFilled(body)) {
    return { success: false, error: 'The email needs a recipient, a subject and a body' }
  }

  await connectDB()
  const { organizationId } = context

  const { contactId, contact } = await findContact(entity, entityName, organizationId)
  const values: Record<string, unknown> = { ...entity, contact }
  if (entityName === 'Deal' && typeof entity.value === 'number') {
    values.value = formatCurrency(entity.value, String(entity.currency ?? 'EUR'))
  }

  const recipient = z.string().email().safeParse(
    replaceTemplateVars(toTemplate, values).trim().toLowerCase()
  )
  if (!recipient.success) {
    return { success: false, error: 'There is no valid email address to send to' }
  }
  const to = recipient.data
  const emailHash = hashEmail(to)

  // The address of a contact or lead, and not a fixed one such as a colleague's.
  const isFromRecord = toTemplate.includes('{{')
  // Whoever fills in a public form chooses this address, and it may not be theirs.
  const isFormReply = isFromRecord && context.trigger === 'form_submitted'

  // Someone who has just sent a form expects the answer to it.
  if (!isFormReply && (await getUnsubscribedAt(organizationId, emailHash))) {
    return { success: true, skipped: 'The recipient has unsubscribed' }
  }

  const emailConfig = await EmailConfig.findOne({ organizationId })
  if (!emailConfig) {
    return { success: false, error: 'No email configuration found. Configure SMTP in Settings.' }
  }

  const format = (value: unknown): string => {
    const text = value instanceof Date ? formatDate(value) : String(value)
    const isUnwanted = isFormReply && text.toLowerCase() !== to && WEB_ADDRESS.test(text)
    return isUnwanted ? '' : text
  }
  const textBody = replaceTemplateVars(body, values, format)
  const content = {
    to,
    subject: replaceTemplateVars(subject, values, format).replace(/\s+/g, ' ').trim(),
    // The body is plain text, and its values can come from a public form.
    htmlBody: escapeHtml(textBody).replace(/\r?\n/g, '<br>\n'),
    textBody,
    trackingId: nanoid(24),
  }

  // The unique index behind `formReplyKey` has to exist before relying on it.
  await EmailMessage.init()
  const day = new Date().toISOString().slice(0, 10)
  let message
  try {
    message = await EmailMessage.create({
      ...content,
      organizationId,
      from: emailConfig.fromEmail,
      contactId,
      dealId: entityName === 'Deal' ? entity.id : entity.dealId,
      leadId: entityName === 'Lead' ? entity.id : undefined,
      senderId: context.createdBy,
      status: 'queued',
      formReplyKey: isFormReply
        ? `${context.workflowId}:${context.actionIndex}:${emailHash}:${day}`
        : undefined,
    })
  } catch (error: unknown) {
    if (isFormReply && (error as { code?: number }).code === 11000) {
      return { success: true, skipped: 'This address already got this reply today' }
    }
    throw error
  }

  if (isFormReply) {
    // Counted after storing it, so simultaneous submissions cannot exceed the limit.
    const recentReplies = await EmailMessage.countDocuments({
      organizationId,
      createdAt: { $gte: new Date(Date.now() - HOUR_MS) },
      formReplyKey: { $exists: true },
    })
    if (recentReplies > MAX_FORM_REPLIES_PER_HOUR) {
      await EmailMessage.deleteOne({ _id: message._id, organizationId })
      return {
        success: true,
        skipped: `The limit of ${MAX_FORM_REPLIES_PER_HOUR} form replies per hour was reached`,
      }
    }
  }

  try {
    // Not for a colleague at a fixed address, nor for someone who has just asked for this email.
    const unsubscribeParts =
      isFromRecord && !isFormReply
        ? await withUnsubscribeLink(content, organizationId, String(message._id), emailHash)
        : {}
    await sendEmail(emailConfig, {
      ...content,
      ...unsubscribeParts,
      autoSubmitted: isFormReply ? 'auto-replied' : 'auto-generated',
    })
  } catch (error: unknown) {
    message.status = 'failed'
    message.errorMessage = error instanceof Error ? error.message : 'Unknown SMTP error'
    // Another submission may try again
    message.formReplyKey = undefined
    await message.save()
    return {
      success: false,
      error: 'The mail server did not accept the email. The reason is on the Email page.',
    }
  }

  message.status = 'sent'
  message.sentAt = new Date()
  await message.save()
  return { success: true }
}

/**
 * Only for the email that goes out. The stored copy has no link, because a
 * colleague reading it could unsubscribe the recipient with it.
 */
async function withUnsubscribeLink(
  { htmlBody, textBody }: { htmlBody: string; textBody: string },
  organizationId: string,
  messageId: string,
  emailHash: string
): Promise<{ htmlBody: string; textBody: string; unsubscribeUrl: string }> {
  const organization = await Organization.findOne({ _id: organizationId })
    .select('name')
    .lean<{ name: string } | null>()
  const link = unsubscribeUrl(
    createUnsubscribeToken({ organizationId, recipientId: messageId, emailHash })
  )
  const footer = unsubscribeFooter({
    organizationName: organization?.name ?? 'this sender',
    unsubscribeUrl: link,
  })
  return {
    htmlBody: htmlBody + footer.html,
    textBody: textBody + footer.text,
    unsubscribeUrl: link,
  }
}

function isFilled(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/** The contact a record is about, for `{{contact.email}}` and for the contact's email history. */
async function findContact(
  entity: Record<string, unknown>,
  entityName: WorkflowEntityName | null,
  organizationId: string
): Promise<{ contactId?: Types.ObjectId; contact?: Record<string, unknown> }> {
  const id = entityName === 'Contact' ? entity.id : (entity.contactId ?? entity.convertedToContactId)
  if (!id) return {}

  const contact = await Contact.findOne({ _id: id, organizationId })
    .select('firstName lastName email phone company jobTitle country city')
    .lean<(Record<string, unknown> & { _id: Types.ObjectId }) | null>()
  return contact ? { contactId: contact._id, contact } : {}
}
