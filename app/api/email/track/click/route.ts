import { NextRequest, NextResponse } from 'next/server'
import { recordClick } from '@/lib/emailTracking'

// PUBLIC route — no auth required
export async function GET(req: NextRequest): Promise<NextResponse> {
  const { searchParams } = new URL(req.url)
  const tid = searchParams.get('tid')
  const url = searchParams.get('url')

  // Record the click asynchronously before redirecting
  if (tid && url && isValidUrl(url)) {
    void recordClick(tid, url, trackingClient(req)).catch((error: unknown) => {
      console.error('[email tracking] click', error)
    })
  }

  // Redirect to the original URL; fall back to homepage if missing/invalid
  const destination =
    url && isValidUrl(url) ? url : (process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000')

  return NextResponse.redirect(destination, { status: 302 })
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
