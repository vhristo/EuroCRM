import { connection } from 'next/server'
import RegisterForm from '@/components/auth/RegisterForm'
import RegistrationClosed from '@/components/auth/RegistrationClosed'
import { canRegister } from '@/lib/registration'

export default async function RegisterPage() {
  // The settings are those of the running server, not of the build
  await connection()
  return (await canRegister()) ? <RegisterForm /> : <RegistrationClosed />
}
