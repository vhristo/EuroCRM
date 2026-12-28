import { NextRequest, NextResponse } from 'next/server'
import { sendPasswordReset } from '@/lib/passwordReset'
import { hasSystemMail } from '@/lib/systemEmail'
import { ForgotPasswordSchema } from '@/lib/validators/authSchema'

// PUBLIC route

export async function POST(req: NextRequest) {
  const parsed = ForgotPasswordSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
  }
  if (!hasSystemMail()) {
    return NextResponse.json(
      { error: 'This server cannot send emails', code: 'NO_SYSTEM_MAIL' },
      { status: 503 }
    )
  }

  // In the background: the time it takes would show whether there is an account
  void sendPasswordReset(parsed.data.email)
  return NextResponse.json({ success: true })
}
