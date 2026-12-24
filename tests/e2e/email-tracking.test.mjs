// Opens and clicks, for campaigns and for individual emails.

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { startApp } from './support/app.mjs'
import { openBrowser } from './support/browser.mjs'
import { createCompany, request, visit } from './support/company.mjs'
import { createDatabase, ObjectId } from './support/db.mjs'
import { startMailServer } from './support/smtp.mjs'

const OPEN = '/api/email/track/open'
const CLICK = '/api/email/track/click'
const BODY =
  '<p><a href="https://shop.example/x?a=1&amp;b=2">shop</a> <a href="mailto:a@b.example">mail</a></p>'

let database, app, mail, company, campaign
before(async () => {
  database = await createDatabase()
  app = await startApp({ mongoUri: database.uri })
  mail = await startMailServer()
  company = await createCompany({ app, db: database.db }, { mail, contacts: 3 })
  campaign = await company.createCampaign({ htmlBody: BODY })
  await campaign.sendAndFinish()
})
after(async () => {
  await app?.kill()
  await database?.drop()
})

test('counts a recipient once, however often they open or click', async () => {
  const message = mail.to(company.address(0))
  assert.ok(message.content.includes('href="mailto:a@b.example"'), 'mailto links are not tracked')

  const pixel = await visit(app, message.find(OPEN))
  await visit(app, message.find(OPEN))
  assert.match(pixel.headers.get('content-type'), /^image\//)
  let { stats } = await campaign.get()
  assert.deepEqual([stats.opened, stats.clicked], [1, 0])

  const click = await visit(app, message.find(CLICK))
  await visit(app, message.find(CLICK))
  assert.equal(click.status, 302)
  assert.equal(click.headers.get('location'), 'https://shop.example/x?a=1&b=2')
  ;({ stats } = await campaign.get())
  assert.deepEqual([stats.opened, stats.clicked], [1, 1])
})

test('a click counts as an open, because many mail apps block the pixel', async () => {
  const before = (await campaign.get()).stats
  const link = mail.to(company.address(1)).find(CLICK)
  await Promise.all([visit(app, link), visit(app, link), visit(app, link)])
  const { stats } = await campaign.get()
  assert.equal(stats.opened, before.opened + 1)
  assert.equal(stats.clicked, before.clicked + 1)
})

test('tracks individual emails', async () => {
  const { id } = await company.create('/api/email/send', {
    to: 'solo@person.example',
    subject: 'Hi',
    htmlBody: BODY,
  })
  const message = mail.to('solo@person.example')
  assert.match(message.headers.from, /^"Acme, Inc\." <sales@acme\.example>$/)
  await visit(app, message.find(OPEN))
  await visit(app, message.find(CLICK))
  const stored = await database.db.collection('emailmessages').findOne({ _id: new ObjectId(id) })
  assert.equal(stored.opens.length, 1)
  assert.equal(stored.clicks.length, 1)
})

/** Changes a tracking link; `null` removes a parameter. */
function alter(link, changes) {
  const url = new URL(link, 'http://localhost')
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) url.searchParams.delete(name)
    else url.searchParams.set(name, value)
  }
  return url.pathname + url.search
}

test('does not redirect to made-up links, and does not count them', async () => {
  const [mine, other] = [0, 2].map((i) => mail.to(company.address(i)).find(CLICK))
  const before = (await campaign.get()).stats
  const evil = 'https://evil.example/login'
  const signatureOf = (link) => new URL(link, 'http://localhost').searchParams.get('sig')
  for (const link of [
    `${CLICK}?url=${encodeURIComponent(evil)}`,
    `${CLICK}?tid=unknown&url=${encodeURIComponent(evil)}`,
    alter(other, { url: evil }),
    alter(other, { url: evil, sig: null }),
    alter(other, { url: evil, sig: 'x' }),
    alter(other, { url: 'https://shop.example/x?a=1&b=3', sig: signatureOf(mine) }),
    alter(other, { url: 'https://shop.example.evil.example/x?a=1&b=2' }),
  ]) {
    const { status, headers, body } = await visit(app, link)
    assert.deepEqual([status, headers.get('location')], [200, null], link)
    assert.ok(body.includes('Check this link'))
  }
  assert.deepEqual((await campaign.get()).stats, before)
})

test('the page for such links shows the real destination, and only as text', async () => {
  const show = async (url) =>
    (await request(app, 'GET', `${CLICK}?url=${encodeURIComponent(url)}`)).body
  assert.match(await show('https://yourbank.example@evil.example/a'), /<strong>evil\.example<\/strong>/)
  const page = await show('https://evil.example/"><script>alert(1)</script>?q="onclick="x&\'')
  assert.ok(!page.includes('<script'))
  assert.ok(!page.includes('"onclick='))

  for (const url of ['javascript:alert(1)', 'data:text/html,x', '//evil.example', '']) {
    const { status, headers } = await request(app, 'GET', `${CLICK}?url=${encodeURIComponent(url)}`)
    assert.equal(status, 302)
    assert.equal(new URL(headers.get('location')).pathname, '/', url)
    assert.ok(!headers.get('location').includes('evil'))
  }
})

test('links in emails sent before links were signed still redirect', async () => {
  const unsigned = (address) => alter(mail.to(address).find(CLICK), { sig: null })
  const expect = async (link, location) => {
    const { status, headers } = await visit(app, link)
    assert.deepEqual([status, headers.get('location')], [302, location])
  }
  const before = (await campaign.get()).stats
  await expect(unsigned(company.address(2)), 'https://shop.example/x?a=1&b=2')
  assert.equal((await campaign.get()).stats.clicked, before.clicked + 1)

  const personal = await company.createCampaign({
    htmlBody: '<a class="x" href="https://shop.example/?for={{email}}&amp;n=1">x</a>',
  })
  mail.clear()
  await personal.sendAndFinish()
  const address = company.address(0)
  await expect(unsigned(address), `https://shop.example/?for=${address}&n=1`)

  await company.create('/api/email/send', { to: 'old@person.example', subject: 'x', htmlBody: BODY })
  await expect(unsigned('old@person.example'), 'https://shop.example/x?a=1&b=2')
})

test('signed links outlive the campaign', async () => {
  const short = await company.createCampaign({ htmlBody: BODY })
  mail.clear()
  await short.sendAndFinish()
  const link = mail.to(company.address(0)).find(CLICK)
  assert.equal((await company.api('DELETE', `/api/campaigns/${short.id}`)).status, 200)
  assert.equal((await visit(app, link)).headers.get('location'), 'https://shop.example/x?a=1&b=2')
  assert.equal((await visit(app, alter(link, { sig: null }))).status, 200, 'cannot be confirmed')
})

test('in the browser: a link that cannot be confirmed asks first', async (t) => {
  const browser = await openBrowser()
  t.after(browser.close)
  const { page } = browser
  const target = `${app.url}/login?from=email`
  await page.goto(`${app.url}${CLICK}?url=${encodeURIComponent(target)}`)
  await page.getByRole('heading', { name: 'Check this link' }).waitFor()
  await browser.screenshot('check-this-link')
  await page.getByRole('link', { name: 'Continue' }).click()
  await page.waitForURL(target)
  assert.deepEqual(browser.problems, [])
})
