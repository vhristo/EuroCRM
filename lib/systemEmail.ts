import nodemailer from 'nodemailer'

/**
 * The mail server of this installation, for emails about accounts. The ones that
 * companies enter in their settings must not be used for that: an account can belong
 * to several companies, and the admin of one could read its emails.
 */
function readSettings() {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM } = process.env
  if (!SMTP_HOST || !SMTP_FROM) return null
  const port = Number(SMTP_PORT || 587)
  return {
    from: SMTP_FROM,
    server: {
      host: SMTP_HOST,
      port,
      // On other ports the connection is encrypted after it starts, if the server can
      secure: port === 465,
      auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASS ?? '' } : undefined,
      connectionTimeout: 30_000,
      greetingTimeout: 30_000,
      socketTimeout: 60_000,
    },
  }
}

export function hasSystemMail(): boolean {
  return readSettings() !== null
}

export async function sendSystemEmail(message: {
  to: string
  subject: string
  text: string
  html: string
}): Promise<void> {
  const settings = readSettings()
  if (!settings) throw new Error('SMTP_HOST and SMTP_FROM are not set')
  await nodemailer.createTransport(settings.server).sendMail({
    ...message,
    from: settings.from,
    headers: { 'Auto-Submitted': 'auto-generated' },
  })
}
