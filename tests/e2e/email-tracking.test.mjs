// Opens and clicks, for campaigns and for individual emails.

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { startApp } from './support/app.mjs'
import { createCompany, visit } from './support/company.mjs'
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
