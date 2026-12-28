import { NextRequest, NextResponse } from 'next/server'
import { isValidObjectId } from 'mongoose'
import { emailTakeover } from '@/lib/assignmentEmail'
import { connectDB } from '@/lib/db'
import { requireAuth, unauthorizedResponse, type AuthPayload } from '@/lib/auth'
import { requireTeamAdmin } from '@/lib/team'
import { RemoveMemberSchema, UpdateMemberSchema } from '@/lib/validators/teamSchema'
import { transferWorkflowOwner } from '@/lib/workflows/transferOwner'
import Activity from '@/models/Activity'
import Contact from '@/models/Contact'
import Deal from '@/models/Deal'
import Lead from '@/models/Lead'
import Membership from '@/models/Membership'

type RouteContext = { params: Promise<{ userId: string }> }

const notFound = () => NextResponse.json({ error: 'Member not found' }, { status: 404 })

/** Admins cannot demote or remove themselves, so a company always keeps one. */
function refuseSelf(auth: AuthPayload, userId: string): NextResponse | null {
  if (userId !== auth.userId) return null
  return NextResponse.json(
    { error: 'Another admin has to do this for you', code: 'OWN_MEMBERSHIP' },
    { status: 400 }
  )
}

export async function PUT(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return unauthorizedResponse()

  const parsed = UpdateMemberSchema.safeParse(await req.json())
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  }

  await connectDB()
  const denied = await requireTeamAdmin(auth)
  if (denied) return denied

  const { userId } = await context.params
  if (!isValidObjectId(userId)) return notFound()
  const refused = refuseSelf(auth, userId)
  if (refused) return refused

  const updated = await Membership.updateOne(
    { userId, organizationId: auth.organizationId },
    { $set: { role: parsed.data.role } }
  )
  return updated.matchedCount === 0 ? notFound() : NextResponse.json({ success: true })
}

export async function DELETE(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return unauthorizedResponse()

  const parsed = RemoveMemberSchema.safeParse({
    transferTo: req.nextUrl.searchParams.get('transferTo'),
  })
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  }

  await connectDB()
  const denied = await requireTeamAdmin(auth)
  if (denied) return denied

  const { userId } = await context.params
  if (!isValidObjectId(userId)) return notFound()
  const refused = refuseSelf(auth, userId)
  if (refused) return refused

  const { organizationId } = auth
  const { transferTo } = parsed.data
  if (!(await Membership.exists({ userId, organizationId }))) return notFound()
  if (transferTo === userId || !(await Membership.exists({ userId: transferTo, organizationId }))) {
    return NextResponse.json({ error: 'The new owner is not in this company' }, { status: 400 })
  }

  // Before the membership goes: if this fails halfway, the admin can simply try again
  const counts = { Contact: 0, Deal: 0, Lead: 0, Activity: 0 }
  for (const [name, model] of [
    ['Contact', Contact],
    ['Deal', Deal],
    ['Lead', Lead],
    ['Activity', Activity],
  ] as const) {
    const { modifiedCount } = await model.updateMany(
      { organizationId, ownerId: userId },
      { $set: { ownerId: transferTo } }
    )
    counts[name] = modifiedCount
  }
  await transferWorkflowOwner(organizationId, userId, transferTo)
  await Membership.deleteOne({ userId, organizationId })
  void emailTakeover(
    { organizationId, ownerId: transferTo, assignedBy: auth.userId },
    userId,
    counts
  )

  return NextResponse.json({ success: true })
}
