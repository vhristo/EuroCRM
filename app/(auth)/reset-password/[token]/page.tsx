import type { Metadata } from 'next'
import ResetPasswordForm from '@/components/auth/ResetPasswordForm'

export const metadata: Metadata = {
  title: 'New password – EuroCRM',
  // Whoever has the address of this page can set the password
  referrer: 'no-referrer',
  robots: { index: false },
}

export default async function ResetPasswordPage({ params }: { params: Promise<{ token: string }> }) {
  return <ResetPasswordForm token={(await params).token} />
}
