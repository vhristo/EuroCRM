import { NextRequest, NextResponse } from 'next/server'
import { isValidObjectId } from 'mongoose'
import { emailNewOwner } from '@/lib/assignmentEmail'
import { requireAuth, unauthorizedResponse } from '@/lib/auth'
import { connectDB } from '@/lib/db'
import { requirePermission } from '@/lib/rbac'
import { serializeContact, serializeDeal, serializeLead } from '@/lib/v1/handlers'
import { AssignOwnerSchema } from '@/lib/validators/teamSchema'
import { fireWebhooks } from '@/lib/webhooks'
import Activity from '@/models/Activity'
import Contact from '@/models/Contact'
import Deal from '@/models/Deal'
import Lead from '@/models/Lead'
import Membership from '@/models/Membership'

const RECORDS = {
  contact: { model: Contact, name: 'Contact', event: 'contact.updated', serialize: serializeContact, link: 'contactId' },
  deal: { model: Deal, name: 'Deal', event: 'deal.updated', serialize: serializeDeal, link: 'dealId' },
  // Activities cannot be linked to a lead
  lead: { model: Lead, name: 'Lead', event: 'lead.updated', serialize: serializeLead, link: null },
} as const

/**
 * Handles `PUT /api/<records>/:id/owner`. Activities on the record move with it if
 * they belong to the previous owner: a sales rep who takes over would not see them.
 */
export async function assignOwner(
  req: NextRequest,
  kind: keyof typeof RECORDS,
  id: string
): Promise<NextResponse> {
  const auth = await requireAuth(req)
  if (!auth) return unauthorizedResponse()
  const denied = requirePermission(auth, 'records:assign')
  if (denied) return denied

  const parsed = AssignOwnerSchema.safeParse(await req.json())
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  }

  const { model, name, event, serialize, link } = RECORDS[kind]
  const { ownerId } = parsed.data
  const { organizationId } = auth
  const notFound = () => NextResponse.json({ error: `${name} not found` }, { status: 404 })
  if (!isValidObjectId(id)) return notFound()

  await connectDB()

  if (!(await Membership.exists({ userId: ownerId, organizationId }))) {
    return NextResponse.json({ error: 'The new owner is not in this company' }, { status: 400 })
  }

  const before = await model
    .findOne({ _id: id, organizationId })
    .select('ownerId')
    .lean<{ ownerId: unknown } | null>()
  if (!before) return notFound()
  if (String(before.ownerId) === ownerId) return NextResponse.json({ success: true })

  const updated = await model
    .findOneAndUpdate({ _id: id, organizationId }, { $set: { ownerId } }, { returnDocument: 'after' })
    .lean<Record<string, unknown> | null>()
  if (!updated) return notFound()

  if (link) {
    await Activity.updateMany(
      { organizationId, [link]: id, ownerId: before.ownerId },
      { $set: { ownerId } }
    )
  }
  void fireWebhooks(organizationId, event, serialize(updated))
  void emailNewOwner({ organizationId, ownerId, assignedBy: auth.userId }, name, updated)

  return NextResponse.json({ success: true })
}
