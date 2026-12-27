import { isSignatureValid, sign } from '@/lib/signing'

const OBJECT_ID = /^[0-9a-f]{24}$/
const PAYLOAD_BYTES = 12 + 12 + 32
const PURPOSE = 'unsubscribe'

/** Used in previews and test emails, where there is nobody to unsubscribe. */
export const TEST_UNSUBSCRIBE_TOKEN = 'test'

export interface UnsubscribeClaims {
  organizationId: string
  /** The campaign recipient, for the statistics. In an automatic email, the email itself. */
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
  return Buffer.concat([payload, sign(PURPOSE, payload)]).toString('base64url')
}

export function parseUnsubscribeToken(token: string): UnsubscribeClaims | null {
  const bytes = Buffer.from(token, 'base64url')
  const payload = bytes.subarray(0, PAYLOAD_BYTES)
  if (!isSignatureValid(PURPOSE, payload, bytes.subarray(PAYLOAD_BYTES))) return null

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
