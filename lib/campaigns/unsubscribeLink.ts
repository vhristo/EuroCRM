import { createHash, createHmac, timingSafeEqual } from 'crypto'

const OBJECT_ID = /^[0-9a-f]{24}$/
const PAYLOAD_BYTES = 12 + 12 + 32
const SIGNATURE_BYTES = 16

/** Used in previews and test emails, where there is nobody to unsubscribe. */
export const TEST_UNSUBSCRIBE_TOKEN = 'test'

export interface UnsubscribeClaims {
  organizationId: string
  recipientId: string
  emailHash: string
}

/**
 * The token holds everything needed to unsubscribe, so links in old emails keep
 * working after the campaign or contact is deleted. It is signed, so nobody can
 * unsubscribe an address they did not get an email for.
 */
export function createUnsubscribeToken(claims: UnsubscribeClaims): string {
  if (!OBJECT_ID.test(claims.organizationId) || !OBJECT_ID.test(claims.recipientId)) {
    throw new Error('Invalid unsubscribe claims')
  }
  const payload = Buffer.from(
    claims.organizationId + claims.recipientId + claims.emailHash,
    'hex'
  )
  return Buffer.concat([payload, sign(payload)]).toString('base64url')
}

export function parseUnsubscribeToken(token: string): UnsubscribeClaims | null {
  const bytes = Buffer.from(token, 'base64url')
  if (bytes.length !== PAYLOAD_BYTES + SIGNATURE_BYTES) return null

  const payload = bytes.subarray(0, PAYLOAD_BYTES)
  if (!timingSafeEqual(bytes.subarray(PAYLOAD_BYTES), sign(payload))) return null

  return {
    organizationId: payload.toString('hex', 0, 12),
    recipientId: payload.toString('hex', 12, 24),
    emailHash: payload.toString('hex', 24),
  }
}

export function unsubscribeUrl(token: string): string {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000'
  return `${appUrl}/api/public/unsubscribe/${token}`
}

function sign(payload: Buffer): Buffer {
  const secret = process.env.ENCRYPTION_KEY
  if (!secret) throw new Error('ENCRYPTION_KEY is not set')

  // A key of its own, so these signatures are useless anywhere else
  const key = createHash('sha256').update(`unsubscribe:${secret}`).digest()
  return createHmac('sha256', key).update(payload).digest().subarray(0, SIGNATURE_BYTES)
}
