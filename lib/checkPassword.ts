import { createHmac, randomUUID } from 'crypto'
import { isIPv6 } from 'net'
import bcrypt from 'bcryptjs'
import { NextResponse } from 'next/server'
import PasswordAttempts, { type IPasswordAttempts } from '@/models/PasswordAttempts'

const WINDOW_MS = 15 * 60 * 1000

/** Wrong passwords within the window. After that, even the right one has to wait. */
const LIMITS = {
  /** One visitor, one account. Low, because it stops nobody else. */
  visitorAndAccount: 10,
  /** One visitor, all accounts: a few common passwords tried on many people. */
  visitor: 50,
  /**
   * All visitors, one account: many computers at once. High, because it also stops the
   * owner, and one visitor alone must not be able to reach it.
   */
  account: 50,
}

type Result = { ok: true } | { ok: false; retryAfterSeconds?: number }

/**
 * Every check of a password goes through here, so that guessing is limited everywhere.
 * Without a `passwordHash` (no such account) it answers and counts just the same: a
 * difference would tell who has an account. Needs a database connection.
 */
export async function checkPassword(
  headers: Headers,
  email: string,
  password: string,
  passwordHash: string | undefined
): Promise<Result> {
  const visitor = getVisitor(headers)
  const attempts = [
    { key: getKey('visitorAndAccount', visitor, email), limit: LIMITS.visitorAndAccount },
    { key: getKey('visitor', visitor), limit: LIMITS.visitor },
    { key: getKey('account', email), limit: LIMITS.account },
  ]

  // Counted before the check, which is slow: otherwise many simultaneous attempts would
  // all get through. In this order, because an attempt that is stopped by the visitor's
  // own limits must not count against the owner of the account.
  const counted: string[] = []
  for (const { key, limit } of attempts) {
    const { count, expiresAt } = await countAttempt(key)
    counted.push(key)
    if (count > limit) {
      await uncount(counted)
      const seconds = Math.ceil((expiresAt.getTime() - Date.now()) / 1000)
      return { ok: false, retryAfterSeconds: Math.max(1, seconds) }
    }
  }

  const matches = await bcrypt.compare(password, passwordHash ?? (await getUnusedHash()))
  if (!matches || !passwordHash) return { ok: false }

  // The other two only get this attempt back. Otherwise, signing in to an account of
  // their own would let somebody start over with everyone else's.
  await uncount(counted)
  await PasswordAttempts.deleteOne({ _id: attempts[0].key })
  return { ok: true }
}

/** For whoever just proved that the account is theirs in another way. */
export async function forgetWrongPasswords(headers: Headers, email: string): Promise<void> {
  await PasswordAttempts.deleteMany({
    _id: { $in: [getKey('visitorAndAccount', getVisitor(headers), email), getKey('account', email)] },
  })
}

export function tooManyAttemptsResponse(retryAfterSeconds: number): NextResponse {
  const minutes = Math.ceil(retryAfterSeconds / 60)
  return NextResponse.json(
    {
      error: `Too many wrong passwords. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`,
      code: 'TOO_MANY_ATTEMPTS',
    },
    { status: 429, headers: { 'Retry-After': String(retryAfterSeconds) } }
  )
}

/** Adds one, or starts a new window if the last one is over. */
async function countAttempt(key: string): Promise<IPasswordAttempts> {
  const now = new Date()
  const isActive = { $gt: ['$expiresAt', now] }
  return PasswordAttempts.findOneAndUpdate(
    { _id: key },
    [
      {
        $set: {
          count: { $cond: [isActive, { $add: ['$count', 1] }, 1] },
          expiresAt: { $cond: [isActive, '$expiresAt', new Date(now.getTime() + WINDOW_MS)] },
        },
      },
    ],
    { upsert: true, returnDocument: 'after', updatePipeline: true }
  )
    .orFail()
    .lean<IPasswordAttempts>()
}

async function uncount(keys: string[]): Promise<void> {
  await PasswordAttempts.updateMany({ _id: { $in: keys }, count: { $gt: 0 } }, { $inc: { count: -1 } })
}

function getKey(...parts: string[]): string {
  return createHmac('sha256', process.env.JWT_SECRET!).update(JSON.stringify(parts)).digest('hex')
}

/**
 * The last address is the one our own proxy saw; visitors can make up the ones before.
 * Without a proxy, Next.js fills in the address of the connection.
 */
function getVisitor(headers: Headers): string {
  const address = headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() ?? ''
  if (!isIPv6(address) || address.includes('.')) return address.replace(/^::ffff:/i, '')
  // With IPv6, one connection has a whole /64 of addresses to choose from
  const [start, end] = address.toLowerCase().split('%')[0].split('::')
  const groups = start ? start.split(':') : []
  if (end !== undefined) {
    const last = end ? end.split(':') : []
    groups.push(...Array<string>(8 - groups.length - last.length).fill('0'), ...last)
  }
  return groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(':')
}

let unusedHash: Promise<string> | undefined
/** Takes as long to compare as a real one. Nobody knows its password. */
function getUnusedHash(): Promise<string> {
  return (unusedHash ??= bcrypt.hash(randomUUID(), 12))
}
