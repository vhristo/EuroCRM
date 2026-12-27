// Webhooks: every way to change a record fires the documented event.

import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import http from 'node:http'
import { after, before, describe, test } from 'node:test'
import { startApp } from './support/app.mjs'
import { login, openBrowser } from './support/browser.mjs'
import { addMember, createCompany, request } from './support/company.mjs'
import { createDatabase, ObjectId } from './support/db.mjs'
import { sleep, waitUntil } from './support/wait.mjs'

const ALL_EVENTS = [
  'contact.created', 'contact.updated', 'contact.deleted',
  'deal.created', 'deal.updated', 'deal.won', 'deal.lost', 'deal.deleted',
  'lead.created', 'lead.updated', 'lead.converted', 'lead.deleted',
  'activity.created', 'activity.completed', 'activity.deleted',
]

let database, db, app
before(async () => {
  database = await createDatabase()
  db = database.db
  app = await startApp({ mongoUri: database.uri })
})
after(async () => {
  await app?.kill()
  await database?.drop()
})

/** A company with a webhook, and the server that receives its events. */
async function setUp({ events = ALL_EVENTS } = {}) {
  const company = await createCompany({ app, db })
  const receiver = { requests: [], status: 200, delayMs: 0 }
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    receiver.requests.push({ headers: req.headers, raw, ...JSON.parse(raw) })
    await sleep(receiver.delayMs)
    res.writeHead(receiver.status).end('ok')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  server.unref()
  const webhook = await company.create('/api/settings/webhooks', {
    url: `http://127.0.0.1:${server.address().port}/`, events,
  })
  const pipelines = (await company.api('GET', '/api/pipeline')).body
  const pipeline = (pipelines.items ?? pipelines)[0]

  return {
    company, receiver, webhook,
    stages: pipeline.stages.map(({ id }) => id),
    newDeal: (fields) => ({
      title: 'D', value: 100, currency: 'EUR', stage: pipeline.stages[0].id,
      pipelineId: pipeline.id, ...fields,
    }),
    /** Waits for exactly these events, in any order, and returns their data by event. */
    async expect(...names) {
      await waitUntil(`${names} arrive`, () => receiver.requests.length >= names.length, 10_000)
      await sleep(200) // Nothing else may follow
      const received = receiver.requests.splice(0)
      assert.deepEqual(received.map(({ event }) => event).sort(), [...names].sort())
      return Object.fromEntries(received.map(({ event, data }) => [event, data]))
    },
    async change(method, path, body) {
      const response = await company.api(method, path, body)
      assert.ok(response.status < 300, `${method} ${path}: ${JSON.stringify(response.body)}`)
      return response.body
    },
  }
}

test('contacts', async () => {
  const { expect, change } = await setUp()
  const { id } = await change('POST', '/api/contacts', { firstName: 'A', lastName: 'B' })
  const created = (await expect('contact.created'))['contact.created']
  assert.partialDeepStrictEqual(created, { id, firstName: 'A' })
  await change('PUT', `/api/contacts/${id}`, { firstName: 'C' })
  const updated = (await expect('contact.updated'))['contact.updated']
  assert.partialDeepStrictEqual(updated, { id, firstName: 'C', lastName: 'B' })
  await change('DELETE', `/api/contacts/${id}`)
  assert.deepEqual(await expect('contact.deleted'), { 'contact.deleted': { id } })
})

test('deals', async () => {
  const { expect, change, newDeal, stages } = await setUp()
  const { id } = await change('POST', '/api/deals', newDeal())
  assert.equal((await expect('deal.created'))['deal.created'].id, id)
  await change('PUT', `/api/deals/${id}`, { title: 'E' })
  assert.equal((await expect('deal.updated'))['deal.updated'].title, 'E')
  await change('PUT', `/api/deals/${id}/stage`, { stage: stages[1] })
  assert.equal((await expect('deal.updated'))['deal.updated'].stage, stages[1])
  await change('PUT', `/api/deals/${id}`, { status: 'won' })
  assert.equal((await expect('deal.won'))['deal.won'].status, 'won')
  await change('PUT', `/api/deals/${id}`, { status: 'lost' })
  await expect('deal.lost')
  await change('DELETE', `/api/deals/${id}`)
  await expect('deal.deleted')
})

test('leads, also from a web form', async () => {
  const { company, expect, change, newDeal } = await setUp()
  const { id } = await change('POST', '/api/leads', { name: 'Lea D', source: 'other' })
  assert.equal((await expect('lead.created'))['lead.created'].id, id)
  await change('PUT', `/api/leads/${id}`, { phone: '123' })
  assert.partialDeepStrictEqual((await expect('lead.updated'))['lead.updated'], { id, phone: '123' })

  const { stage, pipelineId } = newDeal()
  const { contact, deal } = await change('POST', `/api/leads/${id}/convert`, {
    dealTitle: 'D', dealValue: 1, currency: 'EUR', stage, pipelineId,
  })
  const data = await expect('lead.converted', 'contact.created', 'deal.created')
  assert.partialDeepStrictEqual(data['lead.converted'], {
    id, status: 'converted', convertedToContactId: contact._id, convertedToDealId: deal._id,
  })
  assert.equal(data['contact.created'].id, contact._id)
  assert.equal(data['deal.created'].contactId, contact._id)
  await change('DELETE', `/api/leads/${id}`)
  await expect('lead.deleted')

  const form = await company.create('/api/web-forms', {
    name: 'F',
    fields: [{ id: '1', name: 'name', label: 'Name', type: 'text', required: true, order: 0, mapTo: 'name' }],
  })
  await request(app, 'POST', `/api/public/forms/${form.slug}`, { body: { name: 'Web' } })
  const fromForm = (await expect('lead.created'))['lead.created']
  assert.partialDeepStrictEqual(fromForm, { name: 'Web', source: 'website' })
})

test('activities', async () => {
  const { expect, change } = await setUp()
  const { id } = await change('POST', '/api/activities', { type: 'call', subject: 'S' })
  assert.equal((await expect('activity.created'))['activity.created'].id, id)
  await change('PUT', `/api/activities/${id}`, { subject: 'T' })
  await change('PUT', `/api/activities/${id}/done`)
  const completed = (await expect('activity.completed'))['activity.completed']
  assert.partialDeepStrictEqual(completed, { id, subject: 'T', done: true })
  await change('PUT', `/api/activities/${id}/done`)
  await change('DELETE', `/api/activities/${id}`)
  await expect('activity.deleted')
})

test('changes made by an automation', async () => {
  const { company, expect, change, newDeal } = await setUp()
  const { userId: other } = await addMember({ app, db }, company, 'sales_rep')
  await company.create('/api/workflows', {
    name: 'W', trigger: 'deal_created',
    actions: [
      { type: 'update_field', config: { field: 'notes', value: 'automatic' } },
      { type: 'create_activity', config: { type: 'task', subject: 'Call' } },
    ],
  })
  await company.create('/api/workflows', {
    name: 'W', trigger: 'contact_created',
    actions: [
      { type: 'add_tag', config: { tag: 'new' } },
      { type: 'assign_owner', config: { ownerId: String(other) } },
    ],
  })
  await change('POST', '/api/deals', newDeal())
  const data = await expect('deal.created', 'deal.updated', 'activity.created')
  assert.equal(data['deal.updated'].notes, 'automatic')
  assert.equal(data['activity.created'].dealId, data['deal.created'].id)

  const { id } = await change('POST', '/api/contacts', { firstName: 'A', lastName: 'B' })
  await expect('contact.created', 'contact.updated', 'contact.updated')
  const contact = await db.collection('contacts').findOne({ _id: new ObjectId(id) })
  assert.deepEqual([contact.tags, contact.ownerId], [['new'], other])
})

test('the app and the public API send the same fields', async () => {
  const { company, expect, change, newDeal } = await setUp()
  const { key: apiKey } = await company.create('/api/settings/api-keys', {
    name: 'test',
    permissions: ['contacts:write', 'deals:write', 'leads:write', 'activities:write'],
  })
  const ownerId = String(company.userId)
  for (const [name, body] of [
    ['contact', { firstName: 'A', lastName: 'B' }],
    ['deal', newDeal()],
    ['lead', { name: 'L', source: 'other' }],
    ['activity', { type: 'call', subject: 'S' }],
  ]) {
    const path = name === 'activity' ? 'activities' : `${name}s`
    await change('POST', `/api/${path}`, body)
    const viaApp = (await expect(`${name}.created`))[`${name}.created`]
    const response = await request(app, 'POST', `/api/v1/${path}`, { apiKey, body: { ...body, ownerId } })
    assert.equal(response.status, 201, JSON.stringify(response.body))
    const viaApi = (await expect(`${name}.created`))[`${name}.created`]
    const comparable = (data) => ({ ...data, id: 0, createdAt: 0, updatedAt: 0, stageEnteredAt: 0 })
    assert.deepEqual(comparable(viaApp), comparable(viaApi), name)
  }
})

test('go only to subscribers of the same company, and are signed', async () => {
  const { company, receiver, webhook, expect, change, newDeal } = await setUp({ events: ['deal.created'] })
  const other = await setUp()
  await change('POST', '/api/contacts', { firstName: 'A', lastName: 'B' })
  await change('POST', '/api/deals', newDeal())
  await waitUntil('it arrives', () => receiver.requests.length > 0)
  const [{ raw, headers, organizationId }] = receiver.requests
  const signature = createHmac('sha256', webhook.secret).update(raw).digest('hex')
  assert.equal(headers['x-webhook-signature'], `sha256=${signature}`)
  assert.equal(organizationId, String(company.organizationId))
  await expect('deal.created')
  assert.equal(other.receiver.requests.length, 0)
})

test('a slow receiver does not hold up the app', async () => {
  const { receiver, change } = await setUp()
  receiver.delayMs = 3000
  const start = Date.now()
  await change('POST', '/api/contacts', { firstName: 'A', lastName: 'B' })
  assert.ok(Date.now() - start < 2000, 'the response does not wait')
  await waitUntil('it arrives', () => receiver.requests.length === 1)
})

describe('a failed delivery', () => {
  const deliveries = () => db.collection('webhookdeliveries')
  const webhooks = () => db.collection('webhooks')
  const stored = ({ company }, filter) =>
    deliveries().findOne({ organizationId: company.organizationId, ...filter })
  /** Waits until the attempt is over: a new attempt is then due in more than a minute's lease. */
  const waitForAttempt = (context, attempts) =>
    waitUntil(`attempt ${attempts} has failed`, () =>
      stored(context, { attempts, responseStatus: { $ne: null }, deliveredAt: { $gt: context.since } }))
  /** Skips the waiting time between two attempts. */
  const skipDelay = async (context) => {
    context.since = new Date()
    await deliveries().updateMany(
      { organizationId: context.company.organizationId, nextAttemptAt: { $exists: true } },
      { $set: { nextAttemptAt: new Date(0) } }
    )
  }
  const failing = async () => {
    const context = { ...(await setUp()), since: new Date(0) }
    context.receiver.status = 500
    await context.change('POST', '/api/contacts', { firstName: 'A', lastName: 'B' })
    await waitForAttempt(context, 1)
    return context
  }

  test('is repeated unchanged until it succeeds', async () => {
    const context = await failing()
    const { company, receiver, webhook } = context
    const { nextAttemptAt, deliveredAt } = await stored(context)
    assert.equal(nextAttemptAt - deliveredAt, 60_000)
    await skipDelay(context)
    const second = await waitForAttempt(context, 2)
    assert.equal(second.nextAttemptAt - second.deliveredAt, 5 * 60_000)

    receiver.status = 200
    await skipDelay(context)
    await waitUntil('it succeeds', () => stored(context, { success: true }))
    assert.equal(receiver.requests.length, 3)
    assert.equal(new Set(receiver.requests.map(({ raw }) => raw)).size, 1)
    assert.equal(new Set(receiver.requests.map(({ headers }) => headers['x-eurocrm-event-id'])).size, 1)
    for (const { raw, headers } of receiver.requests) {
      const signature = createHmac('sha256', webhook.secret).update(raw).digest('hex')
      assert.equal(headers['x-webhook-signature'], `sha256=${signature}`)
    }
    const { body } = await company.api('GET', `/api/settings/webhooks/${webhook.id}/deliveries`)
    assert.equal(body.items.length, 1)
    assert.partialDeepStrictEqual(body.items[0], { success: true, attempts: 3, nextAttemptAt: null })
    assert.equal((await webhooks().findOne({ _id: new ObjectId(webhook.id) })).failureCount, 0)
  })

  test('is given up after six attempts, and ten in a row switch the webhook off', async () => {
    const context = await failing()
    const { company, change, webhook } = context
    const _id = new ObjectId(webhook.id)
    assert.equal((await webhooks().findOne({ _id })).failureCount, 0, 'not counted yet')
    await webhooks().updateOne({ _id }, { $set: { failureCount: 9 } })
    await deliveries().updateOne({ organizationId: company.organizationId }, { $set: { attempts: 5 } })
    await change('POST', '/api/leads', { name: 'L', source: 'other' })
    await waitForAttempt(context, 1)
    await deliveries().updateOne(
      { organizationId: company.organizationId, attempts: 5 }, { $set: { nextAttemptAt: new Date(0) } }
    )
    await waitUntil('the webhook is switched off', async () => !(await webhooks().findOne({ _id })).active)
    await waitUntil('nothing is waiting any more', async () =>
      !(await stored(context, { nextAttemptAt: { $exists: true } })))
    assert.equal((await stored(context, { event: 'contact.created' })).attempts, 6)
    assert.match((await stored(context, { event: 'lead.created' })).error, /switched off/)
  })

  test('is dropped when the webhook is switched off, and deleted with it', async () => {
    const context = await failing()
    const { company, receiver, webhook } = context
    const path = `/api/settings/webhooks/${webhook.id}`
    await company.api('PUT', path, { active: false })
    await skipDelay(context)
    await waitUntil('it is dropped', () => stored(context, { nextAttemptAt: { $exists: false } }))
    assert.equal(receiver.requests.length, 1)
    assert.equal((await company.api('DELETE', path)).status, 200)
    assert.equal(await stored(context), null)
  })

  test('survives a crash, also in the middle of an attempt', async () => {
    const context = { ...(await setUp()), since: new Date(0) }
    const { receiver, change } = context
    receiver.delayMs = 8000
    await change('POST', '/api/contacts', { firstName: 'A', lastName: 'B' })
    await waitUntil('the attempt has begun', () => receiver.requests.length === 1)
    await app.kill()
    receiver.delayMs = 0
    await skipDelay(context)
    await app.start()
    const delivery = await waitUntil('it is repeated', () => stored(context, { success: true }))
    assert.equal(delivery.attempts, 2)
    assert.equal(receiver.requests[0].raw, receiver.requests[1].raw)
  })

  test('does not delay the events of other webhooks', async () => {
    const slow = await failing()
    slow.receiver.delayMs = 9000
    await db.collection('webhookdeliveries').insertMany(
      await Promise.all(Array.from({ length: 10 }, async () => {
        const { _id, ...copy } = await stored(slow)
        void _id
        return copy
      }))
    )
    const other = await failing()
    other.receiver.status = 200
    await skipDelay(slow)
    await waitUntil('the slow one is being served', () => slow.receiver.requests.length === 2)
    await skipDelay(other)
    await waitUntil('the other one is served', () => stored(other, { success: true }), 8000)
    assert.equal(slow.receiver.requests.length, 2, 'one at a time')
  })

  test('is shown in the settings', async (t) => {
    const { company } = await failing()
    const browser = await openBrowser()
    t.after(browser.close)
    const { page } = browser
    await login(page, company)
    await page.goto(`${app.url}/settings`)
    await page.getByRole('tab', { name: /Webhooks/ }).click()
    await page.getByRole('button', { name: /deliver/i }).first().click()
    await page.getByText('Waiting', { exact: true }).waitFor()
    await page.getByText(/^Next: /).waitFor()
    await browser.screenshot('webhook-deliveries')
    assert.deepEqual(browser.problems, [])
  })
})
