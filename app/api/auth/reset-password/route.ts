import { NextRequest, NextResponse } from 'next/server'
import { resetPassword } from '@/lib/passwordReset'
import { ResetPasswordSchema } from '@/lib/validators/authSchema'

// PUBLIC route — the token from the email is the authorization

export async function POST(req: NextRequest) {
  const parsed = ResetPasswordSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  }
  try {
    if (await resetPassword(parsed.data.token, parsed.data.password)) {
      return NextResponse.json({ success: true })
    }
    return NextResponse.json(
      { error: 'This link was already used or is too old.', code: 'RESET_INVALID' },
      { status: 404 }
    )
  } catch (error: unknown) {
    console.error('Reset password error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
