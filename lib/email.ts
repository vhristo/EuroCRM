import { PassThrough } from 'stream'
import nodemailer, { type SentMessageInfo, type Transporter } from 'nodemailer'
import { rewriteLinks } from '@/lib/clickLinks'
import { decrypt } from '@/lib/encryption'
import type { IEmailConfigDocument } from '@/models/EmailConfig'

export interface SendEmailOptions {
  to: string
  subject: string
  htmlBody: string
  textBody?: string
  /** Without it, opens and clicks are not tracked and links stay as they are. */
  trackingId?: string
  /** Adds the headers behind the unsubscribe button of Gmail, Apple Mail etc. */
  unsubscribeUrl?: string
  /** Marks an automatic email, so that out-of-office replies do not answer it. */
  autoSubmitted?: 'auto-generated' | 'auto-replied'
}

/** The content of the message each reusable transporter is sending; they send one at a time. */
const contentStreams = new WeakMap<Transporter, PassThrough>()

/**
 * Creates a Nodemailer transporter from a stored EmailConfig document.
 * Decrypts the password before use. With `reuseConnection` the caller must
 * `close()` it when done.
 */
export function createTransporter(
  config: IEmailConfigDocument,
  opts: { reuseConnection?: boolean } = {}
): Transporter {
  const settings = {
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: {
      user: config.username,
      pass: decrypt(config.encryptedPassword),
    },
    connectionTimeout: 30_000,
    greetingTimeout: 30_000,
    socketTimeout: 60_000,
  }

  if (!opts.reuseConnection) return nodemailer.createTransport(settings)

  const transporter: Transporter = nodemailer.createTransport({
    ...settings,
    pool: true,
    maxConnections: 1,
    // The caller decides what to retry.
    maxRequeues: 0,
  })

  transporter.use('stream', (mail, done) => {
    mail.message.processFunc((input) => {
      const content = input.pipe(new PassThrough())
      contentStreams.set(transporter, content)
      return content
    })
    done()
  })

  return transporter
}

/**
 * Sends an email and returns the message info from Nodemailer.
 * Throws on SMTP error — the caller is responsible for recording failure.
 *
 * With a reusable transporter the error carries `contentRead`: false means the
 * server never asked for the message, so it cannot have been delivered.
 */
export async function sendEmail(
  config: IEmailConfigDocument,
  options: SendEmailOptions,
  transporter: Transporter = createTransporter(config)
): Promise<SentMessageInfo> {
  // An object, not `Name <address>`: nodemailer refuses a string whose name
  // contains characters such as commas.
  const from = { name: config.fromName, address: config.fromEmail }
  const { htmlBody, trackingId } = options
  const html = trackingId
    ? injectTrackingPixel(rewriteLinks(htmlBody, trackingId), trackingId)
    : htmlBody

  const isReusable = 'isIdle' in transporter
  contentStreams.delete(transporter)
  try {
    return await transporter.sendMail({
      from,
      to: options.to,
      subject: options.subject,
      html,
      text: options.textBody,
      headers: {
        ...(options.unsubscribeUrl && {
          'List-Unsubscribe': `<${options.unsubscribeUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        }),
        ...(options.autoSubmitted && { 'Auto-Submitted': options.autoSubmitted }),
      },
    })
  } catch (error: unknown) {
    if (error instanceof Error && isReusable) {
      Object.assign(error, { contentRead: contentStreams.get(transporter)?.readableDidRead ?? false })
    }
    throw error
  }
}

/**
 * Tests an SMTP connection by creating a transporter and calling verify().
 */
export async function testSmtpConnection(config: IEmailConfigDocument): Promise<void> {
  const transporter = createTransporter(config)
  await transporter.verify()
}

/**
 * Appends a 1x1 transparent tracking pixel to the HTML body.
 * The pixel hits /api/email/track/open?tid=<trackingId>.
 */
export function injectTrackingPixel(html: string, trackingId: string): string {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000'
  const pixelUrl = `${appUrl}/api/email/track/open?tid=${encodeURIComponent(trackingId)}`
  const pixel = `<img src="${pixelUrl}" width="1" height="1" alt="" style="display:none;" />`

  // Inject before </body> if it exists, otherwise append
  if (html.toLowerCase().includes('</body>')) {
    return html.replace(/<\/body>/i, `${pixel}</body>`)
  }
  return html + pixel
}
