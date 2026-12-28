import { escapeHtml } from '@/lib/campaignProcessor'
import { sendEmail } from '@/lib/email'
import EmailConfig from '@/models/EmailConfig'
import Membership from '@/models/Membership'
import Organization from '@/models/Organization'
import User from '@/models/User'

const HOUR_MS = 60 * 60 * 1000
/** Per person. An automation can assign every lead of a public form. */
const MAX_EMAILS_PER_HOUR = 30
/** When this process sent the recent emails of each person. */
const recentEmails = new Map<string, number[]>()

export type OwnedRecordName = 'Contact' | 'Deal' | 'Lead' | 'Activity'

/** Leads and activities have no page of their own. */
const PATHS: Record<OwnedRecordName, (id: string) => string> = {
  Contact: (id) => `/contacts/${id}`,
  Deal: (id) => `/deals/${id}`,
  Lead: () => '/leads',
  Activity: () => '/activities',
}

interface Handover {
  organizationId: string
  ownerId: string
  /** Missing for automations. People are not told about what they did themselves. */
  assignedBy?: string
}

/** Tells somebody that a record is theirs now. Never throws, so it can run in the background. */
export async function emailNewOwner(
  handover: Handover,
  recordName: OwnedRecordName,
  record: Record<string, unknown>
): Promise<void> {
  const kind = recordName.toLowerCase()
  const title = [record.firstName, record.lastName, record.title, record.name, record.subject]
    .filter((part) => typeof part === 'string' && part !== '')
    .join(' ')
    .slice(0, 100)

  await emailOwner(handover, (assigner, company) => ({
    subject: `New ${kind}: ${title}`,
    text: `${assigner ?? 'An automation'} assigned the ${kind} "${title}" to you in ${company}.`,
    path: PATHS[recordName](String(record._id)),
  }))
}

/** One email for everything somebody takes over from a person who was removed. */
export async function emailTakeover(
  handover: Handover,
  removedUserId: string,
  counts: Record<OwnedRecordName, number>
): Promise<void> {
  const plurals: Record<OwnedRecordName, string> = {
    Contact: 'contacts', Deal: 'deals', Lead: 'leads', Activity: 'activities',
  }
  const list = (Object.keys(plurals) as OwnedRecordName[])
    .filter((name) => counts[name] > 0)
    .map((name) => `${counts[name]} ${counts[name] === 1 ? name.toLowerCase() : plurals[name]}`)
  if (list.length === 0) return

  await emailOwner(handover, async (assigner, company) => {
    const removed = (await fullName(removedUserId)) ?? 'a colleague'
    return {
      subject: `You take over from ${removed}`,
      text: `${assigner ?? 'An admin'} removed ${removed} from ${company}. You take over: ${list.join(', ')}.`,
      path: '/dashboard',
    }
  })
}

interface Message {
  subject: string
  text: string
  path: string
}

async function emailOwner(
  { organizationId, ownerId, assignedBy }: Handover,
  compose: (assigner: string | undefined, company: string) => Message | Promise<Message>
): Promise<void> {
  if (ownerId === assignedBy) return
  try {
    const [config, membership, owner] = await Promise.all([
      EmailConfig.findOne({ organizationId }),
      Membership.exists({ userId: ownerId, organizationId }),
      User.findOne({ _id: ownerId }).select('email').lean<{ email: string } | null>(),
    ])
    if (!config || !membership || !owner || !isWithinLimit(`${organizationId}:${ownerId}`)) return

    const [assigner, organization] = await Promise.all([
      assignedBy ? fullName(assignedBy) : undefined,
      Organization.findOne({ _id: organizationId }).select('name').lean<{ name: string } | null>(),
    ])
    const { subject, text, path } = await compose(assigner, organization?.name ?? 'your company')
    const link = (process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000') + path

    await sendEmail(config, {
      to: owner.email,
      subject: subject.replace(/\s+/g, ' ').trim(),
      htmlBody: `<p>${escapeHtml(text)}</p><p><a href="${escapeHtml(link)}">Open in EuroCRM</a></p>`,
      textBody: `${text}\n\n${link}`,
      autoSubmitted: 'auto-generated',
    })
  } catch (error: unknown) {
    console.error('Could not email a new owner:', error instanceof Error ? error.message : error)
  }
}

async function fullName(userId: string): Promise<string | undefined> {
  const user = await User.findOne({ _id: userId })
    .select('firstName lastName')
    .lean<{ firstName: string; lastName: string } | null>()
  return user ? `${user.firstName} ${user.lastName}` : undefined
}

function isWithinLimit(key: string): boolean {
  const since = Date.now() - HOUR_MS
  for (const [other, times] of recentEmails) {
    if (times[times.length - 1] < since) recentEmails.delete(other)
  }
  const times = (recentEmails.get(key) ?? []).filter((time) => time >= since)
  if (times.length >= MAX_EMAILS_PER_HOUR) return false
  recentEmails.set(key, [...times, Date.now()])
  return true
}
