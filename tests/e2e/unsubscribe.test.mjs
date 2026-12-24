// Unsubscribe links in campaign emails.

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { startApp } from './support/app.mjs'
import { login, openBrowser } from './support/browser.mjs'
import { createCompany, request } from './support/company.mjs'
import { createDatabase } from './support/db.mjs'
import { startMailServer } from './support/smtp.mjs'
import { waitUntil } from './support/wait.mjs'

const PATH = '/api/public/unsubscribe/'

let database, app, context, suppressions
before(async () => {
  database = await createDatabase()
  app = await startApp({ mongoUri: database.uri })
  context = { app, db: database.db }
  suppressions = database.db.collection('emailsuppressions')
})
after(async () => {
  await app?.kill()
  await database?.drop()
})

async function setUp(contacts, campaignFields) {
  const mail = await startMailServer()
  const company = await createCompany(context, { mail, contacts })
  const campaign = await company.createCampaign(campaignFields)
  await campaign.sendAndFinish()
  return { mail, company, campaign, linkFor: (address) => mail.to(address).find(PATH) }
}

/** What Gmail and others send when their own unsubscribe button is pressed. */
const oneClick = (link) =>
  fetch(app.url + link, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'List-Unsubscribe=One-Click',
  }).then(async (response) => ({ status: response.status, body: await response.text() }))

const countFor = (company) =>
  suppressions.countDocuments({ organizationId: company.organizationId })

test('every email carries a personal link and the one-click headers', async () => {
  const mail = await startMailServer()
  const company = await createCompany(context, { mail, contacts: 1 })
  await database.db
    .collection('organizations')
    .updateOne({ _id: company.organizationId }, { $set: { name: 'A<b>$& Co' } })
  const campaign = await company.createCampaign({
    htmlBody: '<html><body><a href="https://shop.example/">shop</a></body></html>',
    textBody: 'Hello',
  })
  await campaign.sendAndFinish()

  const message = mail.to(company.address(0))
  const link = message.find(PATH)
  assert.ok(link, 'the link is there and does not go through the click tracker')
  assert.ok(message.headers['list-unsubscribe'].endsWith(`${link}>`))
  assert.equal(message.headers['list-unsubscribe-post'], 'List-Unsubscribe=One-Click')
  assert.ok(message.content.includes('from A&lt;b&gt;$&amp; Co. '), 'the company name is escaped')
  assert.match(message.content, /Unsubscribe<\/a><\/p>(<img[^>]*>)?<\/body>/)
  assert.match(message.content, /Unsubscribe: https?:\/\//, 'also in the text version')
})

test('opening the link only asks; confirming unsubscribes and counts once', async () => {
  const { company, campaign, linkFor } = await setUp(2)
  const link = linkFor(company.address(0))

  const page = await request(app, 'GET', link)
  assert.equal(page.status, 200)
  assert.match(page.body, /<form method="post">/)
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(await countFor(company), 0, 'mail scanners open links, so a GET changes nothing')

  const responses = await Promise.all([1, 2, 3, 4].map(() => oneClick(link)))
  assert.ok(responses.every(({ status }) => status === 200))
  assert.equal(await countFor(company), 1)
  const { stats } = await campaign.get()
  assert.deepEqual([stats.unsubscribed, stats.clicked, stats.opened], [1, 0, 0])
  const stored = await suppressions.find({ organizationId: company.organizationId }).toArray()
  assert.ok(!JSON.stringify(stored).includes('@'), 'the address itself is not stored')
  assert.match((await request(app, 'GET', link)).body, /You are unsubscribed/)
})

test('rejects forged links', async () => {
  const { company, linkFor } = await setUp(1)
  const link = linkFor(company.address(0))
  const at = PATH.length + 30
  const forged = link.slice(0, at) + (link[at] === 'A' ? 'B' : 'A') + link.slice(at + 1)
  for (const path of [forged, `${link}AAAA`, `${PATH}x`]) {
    assert.equal((await oneClick(path)).status, 400, path)
  }
  assert.equal(await countFor(company), 0)
})

test('later campaigns skip the address, even if the contact is created again', async () => {
  const { mail, company, linkFor } = await setUp(3)
  const address = company.address(1)
  await oneClick(linkFor(address))
  mail.clear()

  const next = await company.createCampaign({
    htmlBody: '<p><a href="{{unsubscribeUrl}}">stop</a></p>',
  })
  await next.sendAndFinish()
  assert.deepEqual(mail.recipients().sort(), [company.address(0), company.address(2)])
  const { content } = mail.messages[0]
  assert.ok(!content.includes('You received this email'), 'no footer when the author placed the link')

  const contact = await company.contact(address)
  const direct = await company.api('POST', '/api/email/send', {
    to: address,
    subject: 'Invoice',
    htmlBody: 'x',
    contactId: String(contact._id),
  })
  assert.equal(direct.status, 201, 'one-to-one emails are still possible')
  assert.ok(!('list-unsubscribe' in mail.to(address).headers))

  await company.api('DELETE', `/api/contacts/${contact._id}`)
  const { id } = await company.create('/api/contacts', {
    firstName: 'Re',
    lastName: 'Created',
    email: address.toUpperCase(),
  })
  assert.ok((await company.api('GET', `/api/contacts/${id}`)).body.unsubscribedAt)
})

test('applies to one company only', async () => {
  const { company, linkFor } = await setUp(1)
  const address = company.address(0)
  await oneClick(linkFor(address))

  const mail = await startMailServer()
  const other = await createCompany(context, { mail })
  await other.create('/api/contacts', { firstName: 'Same', lastName: 'Person', email: address })
  await (await other.createCampaign()).sendAndFinish()
  assert.deepEqual(mail.recipients(), [address])

  const contact = await company.contact(address)
  const attempt = await other.api('PUT', `/api/contacts/${contact._id}/subscription`, {
    subscribed: true,
  })
  assert.equal(attempt.status, 404)
})

test('stops an email that is still waiting in a running campaign', async () => {
  const mail = await startMailServer({ delayMs: 120 })
  const company = await createCompany(context, { mail, contacts: 12 })
  const campaign = await company.createCampaign()
  await campaign.start()
  await waitUntil('some emails went out', () => mail.messages.length >= 2)
  await campaign.pause()
  await campaign.waitForIdle()

  const last = company.address(11)
  const contact = await company.contact(last)
  await company.api('PUT', `/api/contacts/${contact._id}/subscription`, { subscribed: false })
  await campaign.sendAndFinish()
  assert.equal(mail.messages.length, 11)
  assert.ok(!mail.to(last))
})

test('the link outlives its campaign', async () => {
  const { company, campaign, linkFor } = await setUp(1)
  const link = linkFor(company.address(0))
  await company.api('DELETE', `/api/campaigns/${campaign.id}`)
  assert.equal((await oneClick(link)).status, 200)
  assert.equal(await countFor(company), 1)

  const next = await (await company.createCampaign()).send()
  assert.equal(next.status, 422)
  assert.match(next.body.error, /unsubscribed/)
})

test('previews and test emails contain a link that does nothing', async () => {
  const { mail, company, campaign } = await setUp(1)
  const preview = await company.api('POST', `/api/campaigns/${campaign.id}/preview`)
  assert.ok(preview.body.htmlBody.includes(`${PATH}test"`))

  await company.create(`/api/campaigns/${campaign.id}/test`, {})
  const link = mail.to(company.email).find(PATH)
  assert.equal(link, `${PATH}test`)
  assert.match((await oneClick(link)).body, /Test link/)
  assert.equal(await countFor(company), 0)
})

test('the subscription endpoint checks its input and the login', async () => {
  const company = await createCompany(context, { contacts: 1 })
  const { _id } = await company.contact(company.address(0))
  const path = `/api/contacts/${_id}/subscription`
  for (const body of [{}, { subscribed: 'yes' }]) {
    assert.equal((await company.api('PUT', path, body)).status, 400)
  }
  assert.equal((await request(app, 'PUT', path, { body: { subscribed: true } })).status, 401)
})

test('in the browser: unsubscribe, and resubscribe from the contact page', async (t) => {
  const { mail, company, campaign, linkFor } = await setUp(1)
  const address = company.address(0)
  const browser = await openBrowser()
  t.after(browser.close)
  const { page } = browser

  await page.goto(app.url + linkFor(address))
  await page.getByRole('button', { name: 'Unsubscribe' }).click()
  await page.getByText('You are unsubscribed').waitFor()

  await login(page, company)
  await page.goto(`${app.url}/campaigns/${campaign.id}`)
  await page.getByText('Unsubscribed').waitFor()

  const { _id } = await company.contact(address)
  await page.goto(`${app.url}/contacts/${_id}`)
  await page.getByText(/Unsubscribed on/).waitFor()
  await browser.screenshot('unsubscribed-contact')
  await page.getByRole('button', { name: 'Resubscribe' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Resubscribe' }).click()
  await page.getByText('Subscribed', { exact: true }).waitFor()
  assert.deepEqual(browser.problems, [])

  mail.clear()
  await (await company.createCampaign()).sendAndFinish()
  assert.deepEqual(mail.recipients(), [address])
})
