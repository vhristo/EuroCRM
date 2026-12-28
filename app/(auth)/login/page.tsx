import { connection } from 'next/server'
import LoginForm from '@/components/auth/LoginForm'
import { canRegister } from '@/lib/registration'
import { hasSystemMail } from '@/lib/systemEmail'

export default async function LoginPage() {
  // The settings are those of the running server, not of the build
  await connection()
  return <LoginForm canResetPassword={hasSystemMail()} canRegister={await canRegister()} />
}
