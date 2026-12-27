import { NextRequest, NextResponse } from 'next/server'
import { isValidObjectId } from 'mongoose'
import { connectDB } from '@/lib/db'
import { requireAuth, unauthorizedResponse } from '@/lib/auth'
import { requireTeamAdmin } from '@/lib/team'
import Invitation from '@/models/Invitation'

type RouteContext = { params: Promise<{ id: string }> }

/** Withdraws an invitation. Its link stops working at once. */
export async function DELETE(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req)
  if (!auth) return unauthorizedResponse()

  await connectDB()
  const denied = await requireTeamAdmin(auth)
  if (denied) return denied

  const { id } = await context.params
  const deleted =
    isValidObjectId(id) &&
    (await Invitation.findOneAndDelete({ _id: id, organizationId: auth.organizationId }))
  if (!deleted) return NextResponse.json({ error: 'Invitation not found' }, { status: 404 })

  return NextResponse.json({ success: true })
}
