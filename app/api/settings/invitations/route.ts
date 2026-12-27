import { NextRequest, NextResponse } from 'next/server'
import { connectDB } from '@/lib/db'
import { hashToken, requireAuth, unauthorizedResponse } from '@/lib/auth'
import { requirePermission } from '@/lib/rbac'
import {
  createInvitationToken,
  emailInvitation,
  INVITATION_DAYS,
  invitationUrl,
  requireTeamAdmin,
  serializeInvitation,
} from '@/lib/team'
import { InviteSchema } from '@/lib/validators/teamSchema'
import Invitation, { type IInvitationDocument } from '@/models/Invitation'
import Membership from '@/models/Membership'
import Organization from '@/models/Organization'
import User from '@/models/User'
import type { ICreatedInvitation } from '@/types/team'

/** Also the most that the list returns, so nothing in it can be missed. */
const MAX_OPEN_INVITATIONS = 100

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req)
  if (!auth) return unauthorizedResponse()
  const denied = requirePermission(auth, 'users:read')
  if (denied) return denied

  await connectDB()

  const invitations = await Invitation.find({
    organizationId: auth.organizationId,
    expiresAt: { $gt: new Date() },
  })
    .sort({ createdAt: 1 })
    .limit(MAX_OPEN_INVITATIONS)
    .lean<IInvitationDocument[]>()

  return NextResponse.json({
    items: invitations.map(serializeInvitation),
    total: invitations.length,
    page: 1,
    limit: MAX_OPEN_INVITATIONS,
  })
}

/** Invites an address, or gives it a new link when it already has an invitation. */
export async function POST(req: NextRequest) {
  const auth = await requireAuth(req)
  if (!auth) return unauthorizedResponse()

  const parsed = InviteSchema.safeParse(await req.json())
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  }

  await connectDB()
  const denied = await requireTeamAdmin(auth)
  if (denied) return denied

  const { organizationId } = auth
  const { email, role } = parsed.data

  const account = await User.findOne({ email }).select('_id').lean<{ _id: unknown } | null>()
  if (account && (await Membership.exists({ userId: account._id, organizationId }))) {
    return NextResponse.json({ error: 'This person is already in your company' }, { status: 409 })
  }

  const others = await Invitation.countDocuments({
    organizationId,
    email: { $ne: email },
    expiresAt: { $gt: new Date() },
  })
  if (others >= MAX_OPEN_INVITATIONS) {
    return NextResponse.json(
      { error: `You can have ${MAX_OPEN_INVITATIONS} open invitations at most` },
      { status: 409 }
    )
  }

  const token = createInvitationToken()
  const invitation = await Invitation.findOneAndUpdate(
    { organizationId, email },
    {
      $set: {
        role,
        tokenHash: await hashToken(token),
        invitedBy: auth.userId,
        expiresAt: new Date(Date.now() + INVITATION_DAYS * 24 * 60 * 60 * 1000),
      },
    },
    { upsert: true, returnDocument: 'after', runValidators: true }
  )

  const [organization, inviter] = await Promise.all([
    Organization.findOne({ _id: organizationId }).select('name').lean<{ name: string } | null>(),
    User.findOne({ _id: auth.userId })
      .select('firstName lastName')
      .lean<{ firstName: string; lastName: string } | null>(),
  ])
  const link = invitationUrl(token)
  const emailed = await emailInvitation(organizationId, {
    to: email,
    role,
    link,
    organizationName: organization?.name ?? 'a company',
    invitedBy: inviter ? `${inviter.firstName} ${inviter.lastName}` : 'A colleague',
  })

  const body: ICreatedInvitation = { invitation: serializeInvitation(invitation), link, emailed }
  return NextResponse.json(body, { status: 201 })
}
