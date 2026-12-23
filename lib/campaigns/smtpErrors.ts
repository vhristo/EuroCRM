/**
 * What a failed send tells us about the message:
 *
 * - `connection`: never handed over, and the next one would fail the same way
 * - `temporary`:  the server declined it for now (4xx); safe to retry
 * - `rejected`:   the server refused it for good, or the address is invalid
 * - `unknown`:    the connection dropped mid-message, so it may have arrived
 */
export type SendFailure = 'connection' | 'temporary' | 'rejected' | 'unknown'

interface SmtpErrorFields {
  code?: string
  command?: string
  responseCode?: number
  /** Set by `sendEmail`: whether the server got as far as asking for the message. */
  contentRead?: boolean
}

const SETUP_ERROR_CODES = new Set([
  'EAUTH', 'ENOAUTH', 'EOAUTH2', 'EDNS', 'ETLS', 'ECONFIG', 'EPROXY',
])

export function classifySendError(error: unknown): SendFailure {
  const { code, command, responseCode, contentRead } = (error ?? {}) as SmtpErrorFields

  if (code && SETUP_ERROR_CODES.has(code)) return 'connection'

  // Nodemailer reports CONN for a connection lost at any point, so on its own it
  // does not say whether the message went out.
  if (command === 'CONN' && contentRead === false) return 'connection'

  if (responseCode) {
    // 503 is about the session's state, not the message.
    return responseCode >= 500 && responseCode !== 503 ? 'rejected' : 'temporary'
  }

  if (code === 'EENVELOPE' || code === 'EMESSAGE') return 'rejected'

  return contentRead === false ? 'connection' : 'unknown'
}

/** Wrong credentials stay wrong, so there is no point retrying them. */
export function isAuthError(error: unknown): boolean {
  const { code } = (error ?? {}) as SmtpErrorFields
  return code === 'EAUTH' || code === 'ENOAUTH'
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown error'
}
