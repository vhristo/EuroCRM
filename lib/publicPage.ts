import { NextResponse } from 'next/server'

/**
 * A small page for people who follow a link in an email. Plain HTML, so it works
 * without JavaScript. `content` is HTML: escape everything variable in it.
 */
export function publicPage(title: string, content: string, status = 200): NextResponse {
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
button, .button { display: inline-block; margin-top: 24px; padding: 12px 24px; border: 0; border-radius: 8px; background: #2563eb; color: #fff; font: inherit; font-weight: 600; text-decoration: none; cursor: pointer; }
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
