// Campaigns that start by themselves at a chosen time.

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { startApp } from './support/app.mjs'
import { login, openBrowser } from './support/browser.mjs'
import { assertUnique, createCompany } from './support/company.mjs'
import { createDatabase } from './support/db.mjs'
import { startMailServer } from './support/smtp.mjs'
import { sleep, waitUntil } from './support/wait.mjs'

const SECOND = 1000
const HOUR = 3600 * SECOND
const DAY = 24 * HOUR
const fromNow = (ms) => new Date(Date.now() + ms)

let database, db, app, secondApp, context
before(async () => {
  database = await createDatabase()
  db = database.db
  app = await startApp({ mongoUri: database.uri })
  secondApp = await startApp({ mongoUri: database.uri })
  context = { app, db }
})
after(async () => {
  await Promise.all([app?.kill(), secondApp?.kill()])
  await database?.drop()
})

async function setUp(contacts = 2) {
  const mail = await startMailServer()
  const company = await createCompany(context, { mail, contacts })
  return { mail, company, campaign: await company.createCampaign() }
}

async function schedule(campaign, date) {
  const { status, body } = await campaign.schedule(date)
  assert.equal(status, 200, JSON.stringify(body))
}

/** As if the time had come, or had passed while the app was down. */
const moveTo = (campaign, date) =>
  db.collection('campaigns').updateOne({ _id: campaign._id }, { $set: { scheduledAt: date } })

// Mostly waiting, and every test has its own company, so they can overlap
describe('scheduled campaigns', { concurrency: 4 }, () => {
  test('starts on time, with the contacts of that moment', async () => {
    const { mail, company, campaign } = await setUp()
    const date = fromNow(4 * SECOND)
    await schedule(campaign, date)
    assert.equal((await campaign.get()).scheduledAt, date.toISOString())

    const { _id } = await company.contact(company.address(0))
    await company.api('PUT', `/api/contacts/${_id}/subscription`, { subscribed: false })
    await company.addContacts([{ email: 'late@company.example' }])

    await campaign.waitForStatus('sent')
    assert.deepEqual(mail.recipients().sort(), ['late@company.example', company.address(1)].sort())
    const { delivery } = await campaign.stored()
    const delay = delivery.startedAt - date
    assert.ok(delay >= 0 && delay < 10 * SECOND, `started ${delay} ms after the scheduled time`)
  })

  test('a cancelled or moved campaign does not start at the old time', async () => {
    const { mail, company, campaign: cancelled } = await setUp()
    const moved = await company.createCampaign()
    await Promise.all([cancelled, moved].map((campaign) => schedule(campaign, fromNow(3 * SECOND))))

    const edit = () => company.api('PUT', `/api/campaigns/${cancelled.id}`, { subject: 'New' })
    assert.equal((await edit()).status, 409, 'cannot be edited while scheduled')
    assert.equal((await cancelled.cancelSchedule()).status, 200)
    assert.equal((await edit()).status, 200)
    await schedule(moved, fromNow(HOUR))

    await sleep(10 * SECOND)
    const { status, scheduledAt } = await cancelled.get()
    assert.deepEqual([status, scheduledAt], ['draft', undefined])
    assert.equal((await moved.get()).status, 'scheduled')
    assert.deepEqual(mail.recipients(), [])
  })

  test('cancelling at the last moment either works or is refused', async (t) => {
    const { mail, company } = await setUp(0)
    // One email, but a recipient list that takes a while to build
    await company.addContacts(Array.from({ length: 10_000 }, () => ({ email: 'same@one.example' })))
    const campaigns = await Promise.all(
      Array.from({ length: 10 }, (_, i) => company.createCampaign({ subject: `Campaign ${i}` }))
    )
    await Promise.all(campaigns.map((campaign) => schedule(campaign, fromNow(2 * SECOND))))

    const cancelled = await Promise.all(
      campaigns.map(async (campaign, i) => {
        while (!(await campaign.stored()).delivery) await sleep(2)
        // From right after the start until after the end
        await sleep(i * 20)
        const { status } = await campaign.cancelSchedule()
        assert.ok([200, 409].includes(status), `status ${status}`)
        return status === 200
      })
    )
    t.diagnostic(`${cancelled.filter(Boolean).length} of ${campaigns.length} cancelled in time`)

    await Promise.all(
      campaigns.map((campaign, i) => cancelled[i] || campaign.waitForStatus('sent'))
    )
    await sleep(6 * SECOND)
    for (const [i, campaign] of campaigns.entries()) {
      assert.equal((await campaign.get()).status, cancelled[i] ? 'draft' : 'sent')
    }
    assert.deepEqual(
      mail.messages.map(({ subject }) => subject).sort(),
      campaigns.map((_, i) => `Campaign ${i}`).filter((_, i) => !cancelled[i])
    )
  })

  test('two servers start each campaign once', async () => {
    const { mail, company } = await setUp(5)
    const campaigns = await Promise.all(
      Array.from({ length: 6 }, (_, i) => company.createCampaign({ subject: `Campaign ${i}` }))
    )
    await Promise.all(campaigns.map((campaign) => schedule(campaign, fromNow(3 * SECOND))))
    await Promise.all(campaigns.map((campaign) => campaign.waitForStatus('sent')))
    assert.equal(mail.messages.length, 30)
    assertUnique(mail.messages.map(({ to, subject }) => `${to} ${subject}`))
  })

  test('is sent late after a short interruption, but not after more than a day', async () => {
    const { mail, company, campaign: short } = await setUp(1)
    const long = await company.createCampaign({ subject: 'Too late' })
    await Promise.all([short, long].map((campaign) => schedule(campaign, fromNow(HOUR))))
    await Promise.all([moveTo(short, fromNow(-23 * HOUR)), moveTo(long, fromNow(-DAY - HOUR))])

    await short.waitForStatus('sent')
    const { lastError, scheduledAt } = await long.waitForStatus('draft')
    assert.match(lastError, /not running at the scheduled time/)
    assert.equal(scheduledAt, undefined)
    assert.equal(mail.messages.length, 1)
  })

  test('goes back to a draft with the reason when it cannot start', async () => {
    const { company, campaign: noRecipients } = await setUp(0)
    await schedule(noRecipients, fromNow(SECOND))
    assert.match((await noRecipients.waitForStatus('draft')).lastError, /No contacts match/)

    const noConfig = await company.createCampaign()
    await schedule(noConfig, fromNow(HOUR))
    await db.collection('emailconfigs').deleteMany({ organizationId: company.organizationId })
    await moveTo(noConfig, new Date())
    assert.match((await noConfig.waitForStatus('draft')).lastError, /No email configuration/)
  })

  test('"send now" does not wait for the time', async () => {
    const { mail, campaign } = await setUp()
    await schedule(campaign, fromNow(HOUR))
    await campaign.sendAndFinish()
    assert.equal(mail.messages.length, 2)
    assert.equal((await campaign.schedule(fromNow(HOUR))).status, 409)
    assert.equal((await campaign.cancelSchedule()).status, 409)
  })

  test('checks the time, the company and the mail settings', async () => {
    const { company, campaign } = await setUp()
    for (const date of [fromNow(-1000), fromNow(400 * DAY)]) {
      assert.equal((await campaign.schedule(date)).status, 400)
    }
    const path = `/api/campaigns/${campaign.id}/schedule`
    assert.equal((await company.api('POST', path, { scheduledAt: 'tomorrow' })).status, 400)

    const body = { scheduledAt: fromNow(HOUR).toISOString() }
    const other = await createCompany(context, { mail: await startMailServer() })
    assert.equal((await other.api('POST', path, body)).status, 404)
    await schedule(campaign, fromNow(HOUR))
    assert.equal((await other.api('DELETE', path)).status, 404)
    assert.equal((await campaign.get()).status, 'scheduled')

    const unconfigured = await createCompany(context)
    const draft = await unconfigured.createCampaign()
    assert.equal((await draft.schedule(fromNow(HOUR))).status, 422)
  })

  test('a date saved by an older version does not start a draft', async () => {
    const { mail, campaign } = await setUp()
    await moveTo(campaign, new Date())
    await sleep(8 * SECOND)
    assert.equal((await campaign.get()).status, 'draft')
    assert.equal(mail.messages.length, 0)
    // And it can still be sent by hand
    await campaign.sendAndFinish()
  })

  test('in the browser: schedule, change the time, and cancel', async (t) => {
    const { company, campaign } = await setUp()
    const browser = await openBrowser()
    t.after(browser.close)
    const { page } = browser
    await login(page, company)
    await page.goto(`${app.url}/campaigns/${campaign.id}`)

    await page.getByRole('button', { name: 'Schedule' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Send at').fill('2020-01-01T09:00')
    await dialog.getByRole('button', { name: 'Schedule' }).click()
    await dialog.getByText('Choose a time in the future').waitFor()

    const day = fromNow(3 * DAY)
    const date = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9, 30)
    const pad = (n) => String(n).padStart(2, '0')
    const input = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T09:30`
    await dialog.getByLabel('Send at').fill(input)
    await browser.screenshot('schedule-dialog')
    await dialog.getByRole('button', { name: 'Schedule' }).click()
    await page.getByText(/Sending starts on .*09:30/).waitFor()
    assert.equal((await campaign.get()).scheduledAt, date.toISOString(), 'in the local time zone')
    assert.equal(await page.getByRole('button', { name: 'Edit' }).count(), 0)

    await page.getByRole('button', { name: 'Change Time' }).click()
    assert.equal(await dialog.getByLabel('Send at').inputValue(), input)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await dialog.waitFor({ state: 'detached' })
    await browser.screenshot('campaign-scheduled')

    await page.getByRole('button', { name: 'Cancel Schedule' }).click()
    await page.getByRole('button', { name: 'Edit' }).waitFor()
    assert.equal((await campaign.get()).status, 'draft')
    assert.deepEqual(browser.problems, [])
  })
})
