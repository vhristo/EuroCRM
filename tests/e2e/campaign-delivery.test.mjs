// Sending campaigns, and what happens when the mail server misbehaves.

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { startApp } from './support/app.mjs'
import { assertUnique, createCompany } from './support/company.mjs'
import { createDatabase, ObjectId } from './support/db.mjs'
import { startMailServer } from './support/smtp.mjs'
import { sleep, waitUntil } from './support/wait.mjs'

let database, app, context
before(async () => {
  database = await createDatabase()
  app = await startApp({ mongoUri: database.uri })
  context = { app, db: database.db }
})
after(async () => {
  await app?.kill()
  await database?.drop()
})

describe('campaign delivery', { concurrency: 4 }, () => {
  test('sends to every recipient once, also beyond one batch of 50', async () => {
    const mail = await startMailServer()
    const company = await createCompany(context, { mail, contacts: 130 })
    await company.addContacts([
      { email: company.address(0) }, // a second contact with the same address
      { email: 'redacted-1@deleted.invalid' }, // erased under GDPR
      { firstName: 'No address' },
    ])
    const campaign = await company.createCampaign()

    const responses = await Promise.all([campaign.send(), campaign.send(), campaign.send()])
    assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409, 409])
    assert.equal(responses.find(({ status }) => status === 200).body.totalRecipients, 130)

    const { stats, ...sent } = await campaign.waitForStatus('sent')
    assert.equal(mail.messages.length, 130)
    assertUnique(mail.recipients())
    assert.equal(stats.sent, 130)
    assert.equal(stats.failed, 0)
    assert.equal(mail.to(company.address(5)).subject, 'Hello P5')
    assert.ok(!('delivery' in sent), 'queue internals stay on the server')
    assert.equal((await campaign.send()).status, 409, 'a sent campaign cannot be sent again')
  })

  test('pauses and resumes', async () => {
    const mail = await startMailServer({ delayMs: 40 })
    const company = await createCompany(context, { mail, contacts: 60 })
    const campaign = await company.createCampaign()
    await campaign.start()
    await waitUntil('some emails went out', () => mail.messages.length > 8)

    const deletion = await company.api('DELETE', `/api/campaigns/${campaign.id}`)
    assert.ok(deletion.status >= 400, 'cannot be deleted while sending')

    assert.equal((await campaign.pause()).status, 200)
    await campaign.waitForIdle()
    const sentBeforePause = mail.messages.length
    assert.ok(sentBeforePause < 60)
    await sleep(1000)
    assert.equal(mail.messages.length, sentBeforePause)

    const { stats } = await campaign.sendAndFinish()
    assert.equal(stats.sent, 60)
    assert.equal(mail.messages.length, 60)
    assertUnique(mail.recipients())
  })

  test('retries temporary rejections, but not permanent ones', async () => {
    const mail = await startMailServer({
      onRecipient(address, attempt) {
        if (address.startsWith('p1@') && attempt === 1) return 'defer'
        if (address.startsWith('p5@')) return 'defer'
        if (address.startsWith('p3@')) return 'reject'
        return 'accept'
      },
    })
    const company = await createCompany(context, { mail, contacts: 8 })
    const campaign = await company.createCampaign()
    await campaign.start()
    await campaign.waitForRetry()
    assert.equal(mail.messages.length, 5, 'the others are not held up')

    await campaign.skipRetryDelay()
    await waitUntil('p5 was tried again', () => mail.attempts[company.address(5)] === 2)
    await campaign.waitForRetry()
    await campaign.skipRetryDelay()

    const { stats } = await campaign.waitForStatus('sent')
    assert.equal(stats.sent, 6)
    assert.equal(stats.failed, 2)
    assert.equal(mail.attempts[company.address(1)], 2)
    assert.equal(mail.attempts[company.address(3)], 1)
    assert.equal(mail.attempts[company.address(5)], 3)
  })

  test('pauses with a reason when the login is refused', async () => {
    const mail = await startMailServer({ acceptLogin: false })
    const company = await createCompany(context, { mail, contacts: 3 })
    const campaign = await company.createCampaign()
    await campaign.start()
    const paused = await campaign.waitForStatus('paused')
    assert.match(paused.lastError, /bad credentials/)

    mail.acceptLogin = true
    const sent = await campaign.sendAndFinish()
    assert.equal(sent.stats.sent, 3)
    assert.ok(!sent.lastError)
  })

  test('pauses after three failed connections without giving up on anyone', async () => {
    const mail = await startMailServer()
    const company = await createCompany(context, { contacts: 4 })
    await company.useMailServer(9) // nothing listens there
    const campaign = await company.createCampaign()
    await campaign.start()

    for (const failures of [1, 2]) {
      await waitUntil(`${failures} failures`, async () => {
        return (await campaign.stored()).delivery.connectionFailures === failures
      })
      await campaign.waitForRetry()
      assert.ok((await campaign.get()).lastError)
      await campaign.skipRetryDelay()
    }
    await campaign.waitForStatus('paused')
    for (const recipient of await campaign.recipients()) {
      assert.equal(recipient.status, 'pending')
      assert.equal(recipient.attempts, 0)
    }

    await company.useMailServer(mail.port)
    assert.equal((await campaign.sendAndFinish()).stats.sent, 4)
  })

  test('never repeats an email that may have arrived', async () => {
    const mail = await startMailServer({
      onRecipient: (address) => (address.startsWith('p2@') ? 'drop-after-data' : 'accept'),
    })
    const company = await createCompany(context, { mail, contacts: 6 })
    const campaign = await company.createCampaign()
    await campaign.start()
    await campaign.waitForRetry()
    await campaign.skipRetryDelay()

    const { stats } = await campaign.waitForStatus('sent')
    assert.equal(stats.sent, 5)
    assert.equal(mail.attempts[company.address(2)], 1)
    const dropped = (await campaign.recipients()).find(({ email }) => email === company.address(2))
    assert.equal(dropped.status, 'failed')
    assert.match(dropped.errorMessage, /may have been delivered/)
  })

  for (const [moment, behaviour] of Object.entries({
    MAIL: () => ({ dropAtMail: 1 }),
    RCPT: () => ({ onRecipient: dropFirstAttempt('drop-at-rcpt') }),
    DATA: () => ({ onRecipient: dropFirstAttempt('drop-at-data') }),
  })) {
    test(`repeats an email when the connection drops at ${moment}, before the content`, async () => {
      const mail = await startMailServer(behaviour())
      const company = await createCompany(context, { mail, contacts: 4 })
      const campaign = await company.createCampaign()
      await campaign.start()
      await campaign.waitForRetry()
      assert.ok((await campaign.recipients()).every(({ status }) => status !== 'failed'))
      await campaign.skipRetryDelay()

      const { stats, lastError } = await campaign.waitForStatus('sent')
      assert.equal(stats.sent, 4)
      assert.equal(stats.failed, 0)
      assert.ok(!lastError)
      assert.equal(mail.messages.length, 4)
      assertUnique(mail.recipients())
    })
  }

  test('does not start campaigns that an old version left in "sending"', async () => {
    const mail = await startMailServer()
    const company = await createCompany(context, { mail, contacts: 3 })
    const campaign = await company.createCampaign()
    const contacts = await database.db
      .collection('contacts')
      .find({ organizationId: company.organizationId })
      .toArray()
    await database.db.collection('campaignrecipients').insertMany(
      contacts.map((contact) => ({
        campaignId: new ObjectId(campaign.id),
        organizationId: company.organizationId,
        contactId: contact._id,
        email: contact.email,
        status: 'pending',
      }))
    )
    await database.db
      .collection('campaigns')
      .updateOne({ _id: campaign._id }, { $set: { status: 'sending', 'stats.totalRecipients': 3 } })

    await sleep(7000) // the worker looks for work every 5 seconds
    assert.equal(mail.messages.length, 0)

    await campaign.pause()
    await campaign.sendAndFinish()
    assert.equal(mail.messages.length, 3)
  })
})

function dropFirstAttempt(action) {
  return (address, attempt) => (address.startsWith('p1@') && attempt === 1 ? action : 'accept')
}
