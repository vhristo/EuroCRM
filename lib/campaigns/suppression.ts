import { createHash } from 'crypto'
import type { Types } from 'mongoose'
import EmailSuppression from '@/models/EmailSuppression'

type OrganizationId = string | Types.ObjectId

export function hashEmail(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex')
}

/** When the address unsubscribed, or null if it may receive campaigns and automatic emails. */
export async function getUnsubscribedAt(
  organizationId: OrganizationId,
  emailHash: string
): Promise<Date | null> {
  const entry = await EmailSuppression.findOne({ organizationId, emailHash })
    .select('createdAt')
    .lean<{ createdAt: Date } | null>()
  return entry?.createdAt ?? null
}

export async function getSuppressedHashes(organizationId: OrganizationId): Promise<Set<string>> {
  const entries = await EmailSuppression.find({ organizationId })
    .select('emailHash')
    .lean<Array<{ emailHash: string }>>()
  return new Set(entries.map(({ emailHash }) => emailHash))
}

/** Safe to repeat: the first entry is kept. */
export async function suppress(
  organizationId: OrganizationId,
  emailHash: string,
  details: { source: 'link' } | { source: 'staff'; createdBy: string }
): Promise<void> {
  try {
    await EmailSuppression.updateOne(
      { organizationId, emailHash },
      { $setOnInsert: details },
      { upsert: true }
    )
  } catch (error: unknown) {
    // Two simultaneous requests can both try to insert; either one will do.
    if ((error as { code?: number }).code !== 11000) throw error
  }
}

export async function unsuppress(organizationId: OrganizationId, emailHash: string): Promise<void> {
  await EmailSuppression.deleteOne({ organizationId, emailHash })
}
