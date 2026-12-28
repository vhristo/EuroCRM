import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { checkPassword, tooManyAttemptsResponse } from '@/lib/checkPassword'
import { connectDB } from '@/lib/db'
import {
  buildSessionResponse,
  issueSession,
  listOrganizations,
  resolveActiveMembership,
  setRefreshCookie,
} from '@/lib/session'
import { findInvitation } from '@/lib/team'
import { ExistingAccountSchema, NewAccountSchema } from '@/lib/validators/teamSchema'
import Invitation from '@/models/Invitation'
import Membership from '@/models/Membership'
import Organization from '@/models/Organization'
import User from '@/models/User'
import type { IInvitationPreview } from '@/types/team'

type RouteContext = { params: Promise<{ token: string }> }

const invalidLink = () =>
  NextResponse.json(
    { error: 'This invitation is no longer valid. Ask for a new one.', code: 'INVITATION_INVALID' },
    { status: 404 }
  )

export async function GET(_req: NextRequest, context: RouteContext) {
  await connectDB()
  const invitation = await findInvitation((await context.params).token)
  if (!invitation) return invalidLink()

  const [organization, account] = await Promise.all([
    Organization.findOne({ _id: invitation.organizationId })
      .select('name')
      .lean<{ name: string } | null>(),
    User.exists({ email: invitation.email }),
  ])
  if (!organization) return invalidLink()

  const preview: IInvitationPreview = {
    organizationName: organization.name,
    email: invitation.email,
    role: invitation.role,
    hasAccount: account !== null,
  }
  return NextResponse.json(preview, { headers: { 'Cache-Control': 'no-store' } })
}

/** Accepts the invitation, with a new account or the one the address already has. */
export async function POST(req: NextRequest, context: RouteContext) {
  try {
    const body: unknown = await req.json()

    await connectDB()
    const invitation = await findInvitation((await context.params).token)
    if (!invitation) return invalidLink()
    const { email, organizationId, role } = invitation

    let user = await User.findOne({ email })
    let newAccount: Record<string, unknown> | null = null

    if (user) {
      const parsed = ExistingAccountSchema.safeParse(body)
      if (!parsed.success) {
        return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
      }
      const { password } = parsed.data
      const checked = await checkPassword(req.headers, email, password, user.passwordHash)
      if (!checked.ok && checked.retryAfterSeconds) {
        return tooManyAttemptsResponse(checked.retryAfterSeconds)
      }
      if (!checked.ok) {
        return NextResponse.json({ error: 'The password is not correct' }, { status: 401 })
      }
      // An account from before memberships existed gets the one for its own company
      // now. With another membership in place, that would never happen.
      await resolveActiveMembership(user._id.toString())
    } else {
      const parsed = NewAccountSchema.safeParse(body)
      if (!parsed.success) {
        return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
      }
      const { password, firstName, lastName } = parsed.data
      newAccount = {
        email,
        firstName,
        lastName,
        passwordHash: await bcrypt.hash(password, 12),
        refreshTokens: [],
        // Deprecated, written for the same reason as at registration
        organizationId,
        role,
        membershipsBackfilledAt: new Date(),
      }
    }

    // Deleting it decides who may use it, when the link is opened twice or the
    // invitation is withdrawn or replaced at the same moment.
    const claimed = await Invitation.findOneAndDelete({
      _id: invitation._id,
      organizationId,
      tokenHash: invitation.tokenHash,
    })
    if (!claimed) return invalidLink()

    let membership
    try {
      if (!user) user = await User.create({ ...newAccount })
      membership = await Membership.findOneAndUpdate(
        { userId: user._id, organizationId },
        { $setOnInsert: { userId: user._id, organizationId, role } },
        { upsert: true, returnDocument: 'after' }
      )
    } catch (error: unknown) {
      // Give the link back, unless there is a newer invitation by now
      await Invitation.create(invitation).catch(() => {})
      throw error
    }

    const session = await issueSession(user, membership)
    if (!session) {
      // The password was changed since it was checked above. They are in, and can sign in.
      return NextResponse.json({ error: 'Please sign in' }, { status: 401 })
    }
    await User.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } })

    const organizations = await listOrganizations(user._id.toString())
    const response = NextResponse.json(
      buildSessionResponse(user, membership, organizations, session.accessToken),
      { status: 201 }
    )
    setRefreshCookie(response, session.refreshToken)
    return response
  } catch (error: unknown) {
    console.error('Accept invitation error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
