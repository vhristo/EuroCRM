import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import { checkPassword, tooManyAttemptsResponse } from '@/lib/checkPassword'
import { connectDB } from '@/lib/db'
import { requireAuth, unauthorizedResponse } from '@/lib/auth'
import { cancelPasswordResets } from '@/lib/passwordReset'
import { issueSession, resolveActiveMembership, setRefreshCookie } from '@/lib/session'
import User from '@/models/User'

const UpdateProfileSchema = z.object({
  firstName: z.string().min(1).max(100).trim().optional(),
  lastName: z.string().min(1).max(100).trim().optional(),
})

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8).max(128),
})

export async function PUT(req: NextRequest) {
  const auth = await requireAuth(req)
  if (!auth) return unauthorizedResponse()

  const body: unknown = await req.json()

  // Check if this is a password change or profile update
  const passwordParsed = ChangePasswordSchema.safeParse(body)
  if (passwordParsed.success) {
    await connectDB()
    // Scoped by _id alone: auth.userId comes from a signature-verified token, and
    // a user editing themselves is not an organization-scoped operation. Filtering
    // by organization here would 404 for anyone whose active organization is not
    // the one they first registered.
    const user = await User.findOne({ _id: auth.userId })
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const { currentPassword } = passwordParsed.data
    const checked = await checkPassword(req.headers, user.email, currentPassword, user.passwordHash)
    if (!checked.ok && checked.retryAfterSeconds) {
      return tooManyAttemptsResponse(checked.retryAfterSeconds)
    }
    if (!checked.ok) return NextResponse.json({ error: 'Current password is incorrect' }, { status: 400 })

    // Ends every session, in the same write as the new password. Matching on the
    // old hash makes the slower of two simultaneous changes fail.
    const updated = await User.findOneAndUpdate(
      { _id: auth.userId, passwordHash: user.passwordHash },
      {
        $set: {
          passwordHash: await bcrypt.hash(passwordParsed.data.newPassword, 12),
          refreshTokens: [],
        },
        $inc: { sessionVersion: 1 },
      },
      { returnDocument: 'after' }
    )
    if (!updated) return NextResponse.json({ error: 'Current password is incorrect' }, { status: 400 })

    await cancelPasswordResets(auth.userId)

    // Then starts a new one for this browser. Its old refresh token cannot be kept
    // instead: the cookie is limited to /api/auth and is not sent here.
    const response = NextResponse.json({ success: true })
    const membership = await resolveActiveMembership(auth.userId, auth.organizationId)
    const session = membership && (await issueSession(updated, membership))
    if (session) setRefreshCookie(response, session.refreshToken)
    return response
  }

  const parsed = UpdateProfileSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  }

  await connectDB()

  const updated = await User.findOneAndUpdate(
    { _id: auth.userId },
    { $set: parsed.data },
    { returnDocument: 'after' }
  ).lean<Record<string, unknown>>()

  if (!updated) return NextResponse.json({ error: 'User not found' }, { status: 404 })

  return NextResponse.json({
    id: String(updated._id),
    email: updated.email,
    firstName: updated.firstName,
    lastName: updated.lastName,
    // The role in the active organization, not the deprecated one on the user
    // document — the settings page feeds this straight back into the admin gate.
    role: auth.role,
  })
}
