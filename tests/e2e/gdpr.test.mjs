// GDPR export and erasure.
//
// Plants a person's data everywhere the app can store it. The export must then
// contain all of it, and after the erasure no collection may contain any of it.
// When a new feature stores personal data, plant it here as well.

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import { after, before, describe, test } from 'node:test'
import { startApp } from './support/app.mjs'
import { login, openBrowser } from './support/browser.mjs'
import { createCompany, request, visit } from './support/company.mjs'
import { createDatabase, ObjectId } from './support/db.mjs'
import { startMailServer } from './support/smtp.mjs'
import { waitUntil } from './support/wait.mjs'

const EMAIL = 'zelda.quux@person.example'
const OLD_EMAIL = 'zelda.old@person.example'
const COLLEAGUE = 'colleague@acme.example'
const WEBHOOK_EVENTS = [
  'contact.created', 'contact.updated', 'deal.created', 'deal.updated',
  'lead.created', 'activity.created',
]
const PHONE = '+49 151 5550001'
const IP = '10.9.8.7'
const PERSONAL = [
  'zelda', 'quux', EMAIL, OLD_EMAIL, PHONE, IP,
  'wibblecorp', 'secretnote', 'frobnitz', 'secretbrowser', 'secretbody',
]

let database, db, app, context
before(async () => {
  database = await createDatabase()
  db = database.db
  app = await startApp({ mongoUri: database.uri })
  context = { app, db }
})
after(async () => {
  await app?.kill()
  await database?.drop()
})

/** Every `collection: word` where a company's data contains one of the words. */
async function findTraces(company, words) {
  const traces = new Set()
  for (const { name } of await db.listCollections().toArray()) {
    for (const document of await db
      .collection(name)
      .find({ organizationId: company.organizationId })
      .toArray()) {
      const text = JSON.stringify(document).toLowerCase()
      words.filter((word) => text.includes(word)).forEach((word) => traces.add(`${name}: ${word}`))
    }
  }
  return [...traces].sort()
}

const newRequest = async (company, type, contactId) =>
  (await company.create('/api/gdpr/request', { type, contactId })).id
const download = (company, id) => company.api('GET', `/api/gdpr/requests/${id}/download`)
const confirm = (company, id, confirmation = 'DELETE') =>
  company.api('POST', `/api/gdpr/requests/${id}/confirm`, { confirmation })
const storedRequest = (id) => db.collection('datarequests').findOne({ _id: new ObjectId(id) })

describe('a person known to every part of the app', () => {
  let mail, company, otherCompany, contactId, dealId, exportId, emailId, trackingId, clickLink
  let pausedCampaign, sharedContactId, erasureId, exported

  before(async () => {
    mail = await startMailServer()
    company = await createCompany(context, { mail, contacts: 6 })
    otherCompany = await createCompany(context, { mail })
    const pipelines = (await company.api('GET', '/api/pipeline')).body
    const pipeline = (pipelines.items ?? pipelines)[0]
    const stage = pipeline.stages[0].id

    // A lead that became a contact: the lead keeps the old address
    const lead = await company.create('/api/leads', {
      name: 'Zelda Quux', email: OLD_EMAIL, phone: PHONE, company: 'Wibblecorp',
      notes: 'secretnote', source: 'website', tags: ['zelda'],
    })
    const converted = await company.create(`/api/leads/${lead.id}/convert`, {
      dealTitle: 'Zelda Quux - Annual plan', dealValue: 100, currency: 'EUR',
      stage, pipelineId: pipeline.id,
    })
    contactId = String(converted.contact._id)
    dealId = String(converted.deal._id)
    await company.api('PUT', `/api/contacts/${contactId}`, {
      email: EMAIL, phone: PHONE, jobTitle: 'Frobnitz', address: 'secretnote street',
      city: 'Frobnitz', notes: 'secretnote', tags: ['zelda'],
    })
    await company.api('PUT', `/api/deals/${dealId}`, {
      notes: `Call zelda  quux at ${PHONE} or ${EMAIL}`,
    })
    await company.create('/api/activities', {
      type: 'call', subject: 'Call Zelda about Annual plan', description: 'secretnote', contactId,
    })
    await company.create('/api/activities', {
      type: 'task', subject: 'Prepare for Quux', description: `mail ${EMAIL}`, dealId,
    })

    // Another lead with the same address, through the public API, so that a
    // webhook log is written
    const receiver = http.createServer((req, res) => req.resume().on('end', () => res.end('ok')))
    await new Promise((resolve) => receiver.listen(0, '127.0.0.1', resolve))
    receiver.unref()
    await company.create('/api/settings/webhooks', {
      url: `http://127.0.0.1:${receiver.address().port}/`, events: WEBHOOK_EVENTS,
    })
    const apiKey = await company.create('/api/settings/api-keys', {
      name: 'test', permissions: ['leads:write'],
    })
    const viaApi = await request(app, 'POST', '/api/v1/leads', {
      apiKey: apiKey.key,
      body: { name: 'Zelda Quux', email: EMAIL },
    })
    assert.equal(viaApi.status, 201, JSON.stringify(viaApi.body))
    await waitUntil('the webhook delivery is logged', () =>
      db.collection('webhookdeliveries').findOne({ organizationId: company.organizationId })
    )

    await company.api('PUT', `/api/contacts/${contactId}`, { phone: PHONE })
    await company.api('PUT', `/api/deals/${dealId}`, { probability: 20 })
    await waitUntil('changes in the app are logged too', async () =>
      (await db.collection('webhookdeliveries').distinct('event', {
        organizationId: company.organizationId,
      })).length === 3
    )

    // Emails: one linked to the contact and tracked, one only by address
    ;({ id: emailId } = await company.create('/api/email/send', {
      to: EMAIL, subject: 'Dear Zelda', contactId, textBody: 'secretbody',
      htmlBody: '<a href="https://shop.example/?u=zelda">secretbody</a>',
    }))
    await company.create('/api/email/send', { to: OLD_EMAIL, subject: 'Hi', htmlBody: 'secretbody' })

    // A web form with an automation that tells a colleague about it
    await company.create('/api/workflows', {
      name: 'Notify', trigger: 'form_submitted',
      actions: [{
        type: 'send_email',
        config: { to: COLLEAGUE, subject: '{{name}}', body: '{{email}} {{phone}} {{notes}}' },
      }],
    })
    const field = (name, order) => ({
      id: name, name, label: name, type: 'text', required: true, order, mapTo: name,
    })
    const form = await company.create('/api/web-forms', {
      name: 'Form', fields: ['name', 'email', 'phone', 'notes'].map(field),
    })
    const submitted = await request(app, 'POST', `/api/public/forms/${form.slug}`, {
      body: { name: 'Zelda Quux', email: EMAIL, phone: PHONE, notes: 'secretnote' },
    })
    assert.equal(submitted.status, 201)
    await waitUntil('the colleague is told', () => mail.to(COLLEAGUE))
    await waitUntil('the automation is logged', () =>
      db.collection('workflowexecutions').findOne({ organizationId: company.organizationId })
    )

    const visitor = { 'user-agent': 'secretbrowser', 'x-forwarded-for': IP }
    await visit(app, mail.to(EMAIL).find('/track/open'), visitor)
    clickLink = mail.to(EMAIL).find('/track/click')
    await visit(app, clickLink, visitor)
    ;({ trackingId } = await db.collection('emailmessages').findOne({ _id: new ObjectId(emailId) }))

    // One finished campaign, and one paused before it reached the person
    await (await company.createCampaign({ name: 'Finished' })).sendAndFinish()
    pausedCampaign = await company.createCampaign({ name: 'Paused' })
    mail.acceptLogin = false // Pauses the campaign before anyone gets an email
    await pausedCampaign.start()
    await pausedCampaign.waitForStatus('paused')
    mail.acceptLogin = true

    // Data that belongs to others
    ;({ id: sharedContactId } = await company.create('/api/contacts', {
      firstName: 'Partner', lastName: 'Shared', email: EMAIL,
    }))
    await company.create('/api/email/send', {
      to: EMAIL, subject: 'For the partner', htmlBody: 'keep this', contactId: sharedContactId,
    })
    await company.create('/api/deals', {
      title: 'Unrelated deal', value: 1, currency: 'EUR', stage, pipelineId: pipeline.id,
    })
    await otherCompany.create('/api/contacts', {
      firstName: 'Zelda', lastName: 'Quux', email: EMAIL,
    })
    await otherCompany.create('/api/leads', { name: 'Zelda Quux', email: EMAIL })
  })

  test('the export contains everything about the person', async () => {
    exportId = await newRequest(company, 'export', contactId)
    const response = await download(company, exportId)
    assert.equal(response.status, 200)
    exported = response.body

    const text = JSON.stringify(exported).toLowerCase()
    assert.deepEqual(PERSONAL.filter((word) => !text.includes(word)), [], 'missing details')
    assert.equal(exported.leads.length, 3)
    assert.equal(exported.deals.length, 1)
    assert.equal(exported.activities.length, 2)
    assert.deepEqual(exported.emails.map(({ to }) => to).sort(), [COLLEAGUE, OLD_EMAIL, EMAIL].sort())
    assert.equal(exported.emails.find(({ to }) => to === EMAIL).opens[0].ip, IP)
    assert.deepEqual(
      exported.campaigns.map(({ campaign, status }) => [campaign, status]).sort(),
      [['Finished', 'sent'], ['Paused', 'pending']]
    )
    assert.deepEqual(
      exported.campaignSubscriptions.map(({ email }) => email).sort(),
      [OLD_EMAIL, EMAIL].sort()
    )
    assert.equal(exported.dataRequests.length, 1)
  })

  test('the export leaves out other people and internals', () => {
    const text = JSON.stringify(exported)
    for (const word of ['Partner', 'keep this', 'Unrelated', company.address(0), 'trackingId', '__v']) {
      assert.ok(!text.includes(word), word)
    }
  })

  test('the export is not stored, and copies of older versions are dropped', async () => {
    assert.ok(!(await storedRequest(exportId)).result?.exportData)
    await db
      .collection('datarequests')
      .updateOne({ _id: new ObjectId(exportId) }, { $set: { 'result.exportData': exported } })
    await download(company, exportId)
    assert.ok(!(await storedRequest(exportId)).result?.exportData)
  })

  test('the export can exceed the 16 MB limit of a MongoDB document', async () => {
    const messages = db.collection('emailmessages')
    const template = await messages.findOne({ _id: new ObjectId(emailId) })
    const copies = Array.from({ length: 44 }, (_, i) => ({
      ...template,
      _id: new ObjectId(),
      trackingId: `large-${i}`,
      htmlBody: 'x'.repeat(500_000),
    }))
    await messages.insertMany(copies)
    const response = await download(company, exportId)
    await messages.deleteMany({ _id: { $in: copies.map(({ _id }) => _id) } })
    assert.equal(response.status, 200)
    assert.equal(response.body.emails.length, 47)
  })

  test('requests are private to the company', async () => {
    assert.equal((await download(otherCompany, exportId)).status, 404)
    const anonymous = await request(app, 'GET', `/api/gdpr/requests/${exportId}/download`)
    assert.equal(anonymous.status, 401)
  })

  test('an erasure that fails partway can be repeated', async () => {
    // A copy stored by an older version, which the erasure must find too
    await db
      .collection('datarequests')
      .updateOne({ _id: new ObjectId(exportId) }, { $set: { 'result.exportData': exported } })
    const otherCompanyBefore = await findTraces(otherCompany, PERSONAL)

    erasureId = await newRequest(company, 'erasure', contactId)
    assert.equal((await confirm(company, erasureId, 'delete')).status, 400)

    await db.command({ collMod: 'contacts', validator: { firstName: { $ne: 'REDACTED' } } })
    const failed = await confirm(company, erasureId)
    await db.command({ collMod: 'contacts', validator: {} })
    assert.equal(failed.status, 500)
    assert.equal((await storedRequest(erasureId)).status, 'failed')

    const { status, body } = await confirm(company, erasureId)
    assert.equal(status, 200)
    assert.equal(body.sameAddressContacts, 1)
    const report = JSON.stringify(body).toLowerCase()
    assert.deepEqual(PERSONAL.filter((word) => report.includes(word)), [])
    assert.deepEqual(await findTraces(otherCompany, PERSONAL), otherCompanyBefore)
  })

  test('a contact who shares the address keeps their data', async () => {
    const contacts = db.collection('contacts')
    const messages = db.collection('emailmessages')
    const contact = await contacts.findOne({ _id: new ObjectId(sharedContactId) })
    const message = await messages.findOne({ contactId: contact._id })
    assert.equal(contact.email, EMAIL)
    assert.equal(message.to, EMAIL)
    assert.ok(message.htmlBody.includes('keep this'))
    // Out of the way for the search below
    await contacts.deleteOne({ _id: contact._id })
    await messages.deleteOne({ _id: message._id })
  })

  test('no trace of the person is left in any collection', async () => {
    assert.deepEqual(await findTraces(company, PERSONAL), [])
  })

  test('business records and statistics survive', async () => {
    const deal = await db.collection('deals').findOne({ _id: new ObjectId(dealId) })
    assert.equal(deal.title, '[redacted] - Annual plan')
    assert.equal(deal.notes, 'Call [redacted] at [redacted] or [redacted]')
    assert.equal(deal.value, 100)
    assert.ok(!deal.contactId)

    const subjects = await db
      .collection('activities')
      .distinct('subject', { organizationId: company.organizationId })
    assert.deepEqual(subjects.sort(), [
      'Call [redacted] about Annual plan',
      'Prepare for [redacted]',
    ])

    const email = await db.collection('emailmessages').findOne({ _id: new ObjectId(emailId) })
    assert.equal(email.opens.length, 1)
    assert.equal(email.clicks.length, 1)
    assert.equal((await company.api('GET', '/api/email/messages')).status, 200)
  })

  test('nothing is recorded about the person afterwards', async () => {
    const visitor = { 'user-agent': 'secretbrowser', 'x-forwarded-for': IP }
    await visit(app, `/api/email/track/open?tid=${trackingId}`, visitor)
    const click = await visit(app, clickLink, visitor)
    assert.equal(click.status, 302, 'links in old emails keep working')

    mail.clear()
    const { stats } = await pausedCampaign.sendAndFinish()
    assert.ok(mail.messages.length > 0)
    assert.ok(!mail.to(EMAIL))
    assert.equal(stats.failed, 1)
    assert.equal(stats.sent + stats.failed, stats.totalRecipients)

    assert.deepEqual(await findTraces(company, PERSONAL), [])
  })
})

test('repeating an erasure cleans up after an older version', async () => {
  const mail = await startMailServer()
  const company = await createCompany(context, { mail })
  const email = 'legacy.lou@person.example'
  const { id } = await company.create('/api/contacts', { firstName: 'Lou', lastName: 'L', email })
  await company.create('/api/email/send', { to: email, subject: 'x', htmlBody: 'x' })
  await newRequest(company, 'export', id)
  // Older versions only changed the contact
  await db.collection('contacts').updateOne(
    { _id: new ObjectId(id) },
    {
      $set: {
        firstName: 'REDACTED',
        lastName: 'REDACTED',
        email: `redacted-${id}@deleted.invalid`,
      },
    }
  )
  assert.equal((await findTraces(company, [email])).length, 2)

  assert.equal((await confirm(company, await newRequest(company, 'erasure', id))).status, 200)
  assert.deepEqual(await findTraces(company, [email]), [])
})

test('an unsubscribe outlasts the erasure', async () => {
  const company = await createCompany(context, { contacts: 1 })
  const email = company.address(0)
  const id = String((await company.contact(email))._id)
  await company.api('PUT', `/api/contacts/${id}/subscription`, { subscribed: false })
  const { body } = await download(company, await newRequest(company, 'export', id))
  assert.ok(body.campaignSubscriptions[0].unsubscribedAt)

  await confirm(company, await newRequest(company, 'erasure', id))
  const again = await company.create('/api/contacts', { firstName: 'A', lastName: 'B', email })
  assert.ok((await company.api('GET', `/api/contacts/${again.id}`)).body.unsubscribedAt)
})

test('erasing a contact without an address touches nobody else', async () => {
  const company = await createCompany(context, { contacts: 3 })
  const { id } = await company.create('/api/contacts', { firstName: 'No', lastName: 'Mail' })
  const { body } = await confirm(company, await newRequest(company, 'erasure', id))
  assert.equal(body.sameAddressContacts, 0)
  const untouched = { organizationId: company.organizationId, email: /^p\d@/ }
  assert.equal(await db.collection('contacts').countDocuments(untouched), 3)
})

test('in the browser: export, then erase', async (t) => {
  const company = await createCompany(context, { contacts: 1 })
  const { id } = await company.create('/api/contacts', {
    firstName: 'Ulla', lastName: 'Interface', email: company.address(0),
  })
  const browser = await openBrowser()
  t.after(browser.close)
  const { page } = browser
  await login(page, company)
  await page.goto(`${app.url}/contacts/${id}`)

  // The buttons take their accessible names from their tooltips
  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: /Export all personal data/ }).click()
  const file = JSON.parse(await readFile(await (await downloading).path(), 'utf8'))
  assert.equal(file.contact.firstName, 'Ulla')

  await page.getByRole('button', { name: /Right to Erasure/ }).click()
  await page.getByPlaceholder('DELETE').fill('DELETE')
  await page.getByRole('button', { name: 'Confirm Erasure' }).click()
  await page.getByText(/Another contact has the same email address/).waitFor()
  await page.getByText('REDACTED REDACTED').first().waitFor()
  await browser.screenshot('erased-contact')
  assert.equal(await page.getByText('Ulla').count(), 0, 'updates without a reload')
  assert.deepEqual(browser.problems, [])
})
