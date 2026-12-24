// The campaign queue across crashes, several servers and a late database.

import assert from 'node:assert/strict'
import net from 'node:net'
import { after, before, test } from 'node:test'
import { getFreePort, startApp } from './support/app.mjs'
import { assertUnique, createCompany } from './support/company.mjs'
import { createDatabase, databaseUri, mongoAddress } from './support/db.mjs'
import { startMailServer } from './support/smtp.mjs'
import { sleep, waitUntil } from './support/wait.mjs'

let database
const apps = []
const start = async (mongoUri = database.uri) => {
  const app = await startApp({ mongoUri })
  apps.push(app)
  return app
}

before(async () => {
  database = await createDatabase()
})
after(async () => {
  await Promise.all(apps.map((app) => app.kill()))
  await database?.drop()
})

test('continues after a crash without sending anything twice', async () => {
  const app = await start()
  const mail = await startMailServer({ delayMs: 40 })
  const company = await createCompany({ app, db: database.db }, { mail, contacts: 80 })
  const campaign = await company.createCampaign()
  await campaign.start()
  await waitUntil('some emails went out', () => mail.messages.length > 20)

  await app.kill()
  await sleep(300)
  const sentBeforeCrash = mail.messages.length
  await app.start()
  await sleep(5500)
  assert.equal(mail.messages.length, sentBeforeCrash, 'waits for the lease of the dead process')

  await database.db
    .collection('campaigns')
    .updateOne({ _id: campaign._id }, { $set: { 'delivery.leaseUntil': new Date(0) } })
  const { stats } = await campaign.waitForStatus('sent')

  assertUnique(mail.recipients())
  // The email in flight during the crash may or may not have arrived, so it is not repeated.
  assert.ok(stats.failed <= 1, `${stats.failed} failed`)
  assert.equal(stats.sent + stats.failed, 80)
  for (const { status, email } of await campaign.recipients()) {
    assert.ok(status === 'failed' || mail.to(email), `${email} is ${status} but got no email`)
  }
})

test('two servers share the work', async () => {
  const servers = await Promise.all([start(), start()])
  const mail = await startMailServer({ delayMs: 8 })
  const campaigns = await Promise.all(
    servers.map(async (app) => {
      const company = await createCompany({ app, db: database.db }, { mail, contacts: 160 })
      return company.createCampaign()
    })
  )
  await Promise.all(campaigns.map((campaign) => campaign.start()))
  await Promise.all(campaigns.map((campaign) => campaign.waitForStatus('sent', 60_000)))
  assert.equal(mail.messages.length, 320)
  assertUnique(mail.recipients())
})

test('recovers when MongoDB becomes available after the app started', async () => {
  // The app talks to a port where nothing listens yet; later it leads to MongoDB.
  const port = await getFreePort()
  const app = await start(databaseUri(database.name, `127.0.0.1:${port}`))
  await sleep(2000)
  const proxy = net.createServer((socket) => {
    const upstream = net.connect(mongoAddress())
    socket.pipe(upstream).pipe(socket)
    socket.on('error', () => upstream.destroy())
    upstream.on('error', () => socket.destroy())
  })
  await new Promise((resolve) => proxy.listen(port, '127.0.0.1', resolve))
  proxy.unref()

  const mail = await startMailServer()
  const company = await createCompany({ app, db: database.db }, { mail, contacts: 1 })
  const campaign = await company.createCampaign()
  await campaign.start()
  await campaign.waitForStatus('sent', 60_000)
  assert.equal(mail.messages.length, 1)
})
