import { NextResponse } from 'next/server'
import { isValidObjectId } from 'mongoose'
import type { AuthPayload } from './auth'
import { applyOwnerFilter } from './rbac'
import Contact from '@/models/Contact'
import Deal from '@/models/Deal'

interface RecordLinks {
  contactId?: string
  dealId?: string
}

/**
 * Refuses links to a contact or deal the user cannot open. Otherwise an automation
 * or an email could be aimed at somebody else's contact by its id.
 * Returns the error response, or null when the links are fine.
 */
export async function checkRecordLinks(
  auth: AuthPayload,
  { contactId, dealId }: RecordLinks
): Promise<NextResponse | null> {
  const visible = (id: string) =>
    applyOwnerFilter({ _id: id, organizationId: auth.organizationId }, auth)

  if (contactId && !(isValidObjectId(contactId) && (await Contact.exists(visible(contactId))))) {
    return NextResponse.json({ error: 'Contact not found' }, { status: 400 })
  }
  if (dealId && !(isValidObjectId(dealId) && (await Deal.exists(visible(dealId))))) {
    return NextResponse.json({ error: 'Deal not found' }, { status: 400 })
  }
  return null
}

/**
 * The links an update would change. Forms send every field, and a record may already
 * point to a contact that was deleted or belongs to a colleague.
 */
export function changedLinks(current: RecordLinksSource, next: RecordLinks): RecordLinks {
  const changed = (key: keyof RecordLinks) =>
    next[key] && next[key] !== String(current[key] ?? '') ? next[key] : undefined
  return { contactId: changed('contactId'), dealId: changed('dealId') }
}

type RecordLinksSource = { [key in keyof RecordLinks]?: unknown }
