import { randomBytes } from 'crypto'
import bcrypt from 'bcryptjs'
import type { Types } from 'mongoose'
import { hashToken } from '@/lib/auth'
import { connectDB } from '@/lib/db'
import { sendSystemEmail } from '@/lib/systemEmail'
import PasswordReset from '@/models/PasswordReset'
import User from '@/models/User'

const LINK_LIFETIME_MS = 60 * 60 * 1000
/** Per account, within the lifetime of a link. Anyone can ask for them. */
const MAX_LINKS = 3

// Passwords belong to the user and not to one organization, so there is none to scope by.

/** Emails a link if there is an account. Never throws or says so: that would tell who has one. */
export async function sendPasswordReset(email: string): Promise<void> {
  try {
    await connectDB()
    const user = await User.findOne({ email }).select('_id').lean<{ _id: Types.ObjectId } | null>()
    if (!user) return

    const token = randomBytes(32).toString('base64url')
    const { _id } = await PasswordReset.create({
      userId: user._id,
      tokenHash: await hashToken(token),
      expiresAt: new Date(Date.now() + LINK_LIFETIME_MS),
    })
    // Counted after storing it, so simultaneous requests cannot exceed the limit. The
    // older links stay valid: otherwise anyone could keep somebody from using theirs.
    const active = await PasswordReset.countDocuments({
      userId: user._id,
      expiresAt: { $gt: new Date() },
    })
    if (active > MAX_LINKS) {
      await PasswordReset.deleteOne({ _id })
      return
    }

    const link = `${process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000'}/reset-password/${token}`
    const intro = 'Somebody, hopefully you, asked for a new password for your EuroCRM account.'
    const outro =
      'The link works once and for one hour. If it was not you, ignore this email: your password stays the same.'
    try {
      await sendSystemEmail({
        to: email,
        subject: 'Set a new password for EuroCRM',
        text: `${intro}\n\n${link}\n\n${outro}`,
        html: `<p>${intro}</p><p><a href="${link}">Set a new password</a></p><p>${outro}</p>`,
      })
    } catch (error: unknown) {
      // Does not count towards the limit
      await PasswordReset.deleteOne({ _id })
      throw error
    }
  } catch (error: unknown) {
    console.error('Could not send a password link:', error instanceof Error ? error.message : error)
  }
}

/** Sets the password and ends every session. Returns the account's email, or null if the link cannot be used. */
export async function resetPassword(token: string, password: string): Promise<string | null> {
  await connectDB()
  // Deleting it decides who may use it, when the link is used twice at the same moment
  const reset = await PasswordReset.findOneAndDelete({
    tokenHash: await hashToken(token),
    expiresAt: { $gt: new Date() },
  }).lean<{ userId: Types.ObjectId } | null>()
  if (!reset) return null

  const updated = await User.findOneAndUpdate(
    { _id: reset.userId },
    {
      $set: { passwordHash: await bcrypt.hash(password, 12), refreshTokens: [] },
      $inc: { sessionVersion: 1 },
    }
  )
    .select('email')
    .lean<{ email: string } | null>()
  await cancelPasswordResets(String(reset.userId))
  return updated?.email ?? null
}

/** After any change of the password, older links must not change it again. */
export async function cancelPasswordResets(userId: string): Promise<void> {
  await PasswordReset.deleteMany({ userId })
}
