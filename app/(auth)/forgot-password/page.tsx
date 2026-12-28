import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import ForgotPasswordForm from '@/components/auth/ForgotPasswordForm'
import { hasSystemMail } from '@/lib/systemEmail'

export const metadata: Metadata = { title: 'Forgot password – EuroCRM' }

export default async function ForgotPasswordPage() {
  await connection()
  if (!hasSystemMail()) notFound()
  return <ForgotPasswordForm />
}
