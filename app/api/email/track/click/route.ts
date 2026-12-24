import { NextRequest, NextResponse } from 'next/server'
import { escapeHtml } from '@/lib/campaignProcessor'
import { isOwnLink } from '@/lib/clickLinks'
import { recordClick } from '@/lib/emailTracking'
import { publicPage } from '@/lib/publicPage'

// PUBLIC route — no auth required
export async function GET(req: NextRequest): Promise<NextResponse> {
  const { searchParams } = new URL(req.url)
  const tid = searchParams.get('tid')
  const url = searchParams.get('url')

  if (!url || !isValidUrl(url)) {
    const home = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000'
    return NextResponse.redirect(home, { status: 302 })
  }

  const isOwn =
    tid !== null &&
    (await isOwnLink(tid, url, searchParams.get('sig')).catch((error: unknown) => {
      console.error('[email tracking] link check', error)
      return false
    }))
  if (!tid || !isOwn) return confirmationPage(url)

  // Does not delay the redirect
  void recordClick(tid, url, trackingClient(req)).catch((error: unknown) => {
    console.error('[email tracking] click', error)
  })
  return NextResponse.redirect(url, { status: 302 })
}

/**
 * For links we cannot confirm: made up by somebody, or from an old email that
 * is no longer stored. Never redirect to them, because people trust our domain.
 */
function confirmationPage(url: string): NextResponse {
  const { href, host } = new URL(url)
  return publicPage(
    'Check this link',
    `<p>It leads to <strong>${escapeHtml(host)}</strong>, and we cannot confirm that it comes from one of our emails. Only continue if you know this website.</p>
     <p style="margin-top:12px;font-size:13px;color:#64748b">${escapeHtml(href)}</p>
     <a class="button" href="${escapeHtml(href)}" rel="noreferrer nofollow">Continue</a>`
  )
}

function isValidUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function trackingClient(req: NextRequest) {
  return {
    ip:
      req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
      req.headers.get('x-real-ip') ??
      undefined,
    userAgent: req.headers.get('user-agent') ?? undefined,
  }
}
