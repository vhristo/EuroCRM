import { createHash, createHmac, timingSafeEqual } from 'crypto'

const SIGNATURE_BYTES = 16

/** Signs data that leaves the app in a link. Signatures only count for the same purpose. */
export function sign(purpose: string, payload: Buffer | string): Buffer {
  const secret = process.env.ENCRYPTION_KEY
  if (!secret) throw new Error('ENCRYPTION_KEY is not set')

  const key = createHash('sha256').update(`${purpose}:${secret}`).digest()
  return createHmac('sha256', key).update(payload).digest().subarray(0, SIGNATURE_BYTES)
}

export function isSignatureValid(
  purpose: string,
  payload: Buffer | string,
  signature: Buffer
): boolean {
  return signature.length === SIGNATURE_BYTES && timingSafeEqual(signature, sign(purpose, payload))
}
