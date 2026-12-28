import { connectDB } from '@/lib/db'
import User from '@/models/User'

/**
 * Whether anyone may create an account and a company. With `REGISTRATION=closed`, people
 * can only join by invitation. The first account of an installation is always allowed:
 * there is nobody yet who could invite.
 */
export async function canRegister(): Promise<boolean> {
  const setting = process.env.REGISTRATION?.trim().toLowerCase()
  // Anything else counts as closed, so that a typing mistake does not leave it open
  if (!setting || setting === 'open') return true
  try {
    await connectDB()
    return (await User.exists({})) === null
  } catch (error: unknown) {
    console.error('Could not check for accounts:', error instanceof Error ? error.message : error)
    return false
  }
}
