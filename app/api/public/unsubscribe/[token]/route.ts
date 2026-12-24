import { NextRequest, NextResponse } from 'next/server'
import { connectDB } from '@/lib/db'
import { escapeHtml } from '@/lib/campaignProcessor'
import { getUnsubscribedAt, suppress } from '@/lib/campaigns/suppression'
import {
  parseUnsubscribeToken,
  TEST_UNSUBSCRIBE_TOKEN,
  type UnsubscribeClaims,
} from '@/lib/campaigns/unsubscribeLink'
import Campaign from '@/models/Campaign'
import CampaignRecipient from '@/models/CampaignRecipient'
import Organization from '@/models/Organization'
import type { Types } from 'mongoose'

type RouteContext = { params: Promise<{ token: string }> }

// PUBLIC route — the signed token in the link is the authorization

/**
 * Only asks for confirmation. Mail scanners open every link in an email, so a
 * GET must never unsubscribe anyone.
 */
export async function GET(_req: NextRequest, context: RouteContext): Promise<NextResponse> {
  const { token } = await context.params
  if (token === TEST_UNSUBSCRIBE_TOKEN) return testPage()

  const claims = parseUnsubscribeToken(token)
  if (!claims) return invalidPage()

  try {
    await connectDB()
    const [sender, unsubscribedAt] = await Promise.all([
      senderName(claims),
      getUnsubscribedAt(claims.organizationId, claims.emailHash),
    ])
    if (unsubscribedAt) return donePage(sender)

    return page(
      'Unsubscribe',
      `<p>Stop receiving marketing emails from <strong>${escapeHtml(sender)}</strong>?</p>
       <form method="post"><button type="submit">Unsubscribe</button></form>`
    )
  } catch (error: unknown) {
    console.error('[GET /api/public/unsubscribe]', error)
    return errorPage()
  }
}

/**
 * Called by the button above, and directly by mail apps with a built-in
 * unsubscribe button (RFC 8058). The request body carries nothing we need.
 */
export async function POST(_req: NextRequest, context: RouteContext): Promise<NextResponse> {
  const { token } = await context.params
  if (token === TEST_UNSUBSCRIBE_TOKEN) return testPage()

  const claims = parseUnsubscribeToken(token)
  if (!claims) return invalidPage()

  try {
    await connectDB()
    await suppress(claims.organizationId, claims.emailHash, { source: 'link' })
  } catch (error: unknown) {
    console.error('[POST /api/public/unsubscribe]', error)
    return errorPage()
  }

  // The person is unsubscribed at this point; statistics must not undo that.
  await countUnsubscribe(claims).catch((error: unknown) => {
    console.error('[POST /api/public/unsubscribe] stats', error)
  })
  const sender = await senderName(claims).catch(() => 'this sender')
  return donePage(sender)
}

/** Counts each recipient once. The campaign may have been deleted since. */
async function countUnsubscribe({ organizationId, recipientId }: UnsubscribeClaims) {
  const recipient = await CampaignRecipient.findOneAndUpdate(
    { _id: recipientId, organizationId, unsubscribedAt: null },
    { $set: { unsubscribedAt: new Date() } }
  ).lean<{ campaignId: Types.ObjectId } | null>()
  if (!recipient) return

  await Campaign.updateOne(
    { _id: recipient.campaignId, organizationId },
    { $inc: { 'stats.unsubscribed': 1 } }
  )
}

async function senderName({ organizationId }: UnsubscribeClaims): Promise<string> {
  const organization = await Organization.findOne({ _id: organizationId })
    .select('name')
    .lean<{ name: string } | null>()
  return organization?.name ?? 'this sender'
}

// ---------------------------------------------------------------------------
// Pages. Plain HTML, so they work without JavaScript.
// ---------------------------------------------------------------------------

function donePage(sender: string) {
  return page(
    'You are unsubscribed',
    `<p>You will no longer receive marketing emails from <strong>${escapeHtml(sender)}</strong>.</p>`
  )
}

function testPage() {
  return page(
    'Test link',
    '<p>This link comes from a preview or test email, so it does not unsubscribe anyone. Real campaign emails contain a personal link.</p>'
  )
}

function invalidPage() {
  return page(
    'This link does not work',
    '<p>It may be incomplete. Try opening it from the email again, or reply to the email to ask the sender to remove you.</p>',
    400
  )
}

function errorPage() {
  return page('Something went wrong', '<p>You have not been unsubscribed. Please try again.</p>', 500)
}

function page(title: string, content: string, status = 200): NextResponse {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
body { margin: 0; padding: 15vh 24px 24px; background: #f8fafc; color: #0f172a; font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 440px; margin: 0 auto; padding: 32px; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; text-align: center; overflow-wrap: anywhere; }
h1 { margin: 0 0 12px; font-size: 22px; }
p { margin: 0; }
button { margin-top: 24px; padding: 12px 24px; border: 0; border-radius: 8px; background: #2563eb; color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
</style>
</head>
<body><main><h1>${title}</h1>${content}</main></body>
</html>`

  return new NextResponse(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      // The URL is a credential: keep it out of referrers and search engines
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
    },
  })
}
