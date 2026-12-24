// Webhooks: every way to change a record fires the documented event.

import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import http from 'node:http'
import { after, before, test } from 'node:test'
import { startApp } from './support/app.mjs'
import { createCompany, request } from './support/company.mjs'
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
  const other = new ObjectId()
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

test('a slow or broken receiver does not affect the app', async () => {
  const { company, receiver, webhook, change } = await setUp()
  receiver.delayMs = 3000
  const start = Date.now()
  await change('POST', '/api/contacts', { firstName: 'A', lastName: 'B' })
  assert.ok(Date.now() - start < 2000, 'the response does not wait')
  await waitUntil('the slow delivery has begun', () => receiver.requests.length === 1)

  receiver.delayMs = 0
  receiver.status = 500
  await db.collection('webhooks').updateOne(
    { _id: new ObjectId(webhook.id) }, { $set: { failureCount: 9 } }
  )
  await change('POST', '/api/leads', { name: 'L', source: 'other' })
  await waitUntil('the webhook is switched off', async () =>
    !(await db.collection('webhooks').findOne({ _id: new ObjectId(webhook.id) })).active)
  assert.ok(await db.collection('webhookdeliveries').findOne({
    organizationId: company.organizationId, event: 'lead.created', responseStatus: 500,
  }))
})
