// Contacts, deals and the other records: partial updates, custom fields,
// workflows, and access without a login.

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { startApp } from './support/app.mjs'
import { createCompany, request } from './support/company.mjs'
import { createDatabase, ObjectId } from './support/db.mjs'
import { waitUntil } from './support/wait.mjs'

let database, db, app, company, stage, pipelineId
before(async () => {
  database = await createDatabase()
  db = database.db
  app = await startApp({ mongoUri: database.uri })
  company = await createCompany({ app, db })
  const pipelines = (await company.api('GET', '/api/pipeline')).body
  const pipeline = (pipelines.items ?? pipelines)[0]
  pipelineId = pipeline.id
  stage = pipeline.stages[0].id
})
after(async () => {
  await app?.kill()
  await database?.drop()
})

const newDeal = (fields) => ({
  title: 'Deal', value: 100, currency: 'EUR', stage, pipelineId, ...fields,
})

describe('a partial update keeps the fields it does not mention', () => {
  const cases = {
    contact: {
      path: '/api/contacts',
      create: { firstName: 'A', lastName: 'B', currency: 'GBP', tags: ['vip'] },
      update: { phone: '123' },
    },
    lead: {
      path: '/api/leads',
      create: { name: 'L', source: 'referral', status: 'qualified' },
      update: { phone: '123' },
    },
    deal: {
      path: '/api/deals',
      create: () => newDeal({ currency: 'GBP' }),
      update: { title: 'Renamed' },
    },
    campaign: {
      path: '/api/campaigns',
      create: { name: 'C', subject: 's', htmlBody: 'x', recipientFilter: { tags: ['vip'] } },
      update: { name: 'Renamed' },
    },
    'web form': {
      path: '/api/web-forms',
      create: {
        name: 'W',
        fields: [{ id: '1', name: 'name', label: 'Name', type: 'text', required: true, order: 0, mapTo: 'name' }],
        styling: { primaryColor: '#ff0000', backgroundColor: '#000000', buttonText: 'Go' },
        successMessage: 'Thanks',
        active: false,
      },
      update: { name: 'Renamed' },
    },
    webhook: {
      path: '/api/settings/webhooks',
      create: { url: 'https://hook.example/a', events: ['contact.created'], active: false },
      update: { url: 'https://hook.example/b' },
      hasNoDetailEndpoint: true,
    },
    workflow: {
      path: '/api/workflows',
      create: {
        name: 'F',
        trigger: 'deal_created',
        conditions: [{ field: 'value', operator: 'greater_than', value: 1 }],
        actions: [{ type: 'add_tag', config: { tag: 'x' } }],
        active: false,
      },
      update: { name: 'Renamed' },
    },
  }

  for (const [name, { path, create, update, hasNoDetailEndpoint }] of Object.entries(cases)) {
    test(name, async () => {
      const fields = typeof create === 'function' ? create() : create
      const { id } = await company.create(path, fields)
      const updated = await company.api('PUT', `${path}/${id}`, update)
      assert.equal(updated.status, 200, JSON.stringify(updated.body))
      const { body } = hasNoDetailEndpoint
        ? updated
        : await company.api('GET', `${path}/${id}`)
      assert.partialDeepStrictEqual(body, { ...fields, ...update })
    })
  }
})

describe('custom fields', () => {
  before(async () => {
    for (const entityType of ['contacts', 'deals']) {
      for (const field of [
        { name: 'tier', label: 'Tier', type: 'select', options: ['gold', 'silver'] },
        { name: 'seats', label: 'Seats', type: 'number' },
      ]) {
        await company.create('/api/settings/custom-fields', { ...field, entityType, required: false })
      }
    }
  })

  test('are validated and merged', async () => {
    const { id, customFields } = await company.create('/api/contacts', {
      firstName: 'A', lastName: 'B', customFields: { tier: 'gold', seats: 5, unknown: { $x: 1 } },
    })
    assert.deepEqual(customFields, { tier: 'gold', seats: 5 })

    await company.api('PUT', `/api/contacts/${id}`, { customFields: { seats: 9 } })
    await company.api('PUT', `/api/contacts/${id}`, { company: 'Acme' })
    const { body } = await company.api('GET', `/api/contacts/${id}`)
    assert.deepEqual(body.customFields, { tier: 'gold', seats: 9 })

    const invalid = await company.api('PUT', `/api/contacts/${id}`, { customFields: { tier: 'tin' } })
    assert.equal(invalid.status, 400)
  })

  test('work the same through the public API', async () => {
    const { key: apiKey } = await company.create('/api/settings/api-keys', {
      name: 'test',
      permissions: ['contacts:read', 'contacts:write', 'deals:read', 'deals:write'],
    })
    for (const [path, fields] of [
      ['/api/v1/contacts', { firstName: 'A', lastName: 'B' }],
      ['/api/v1/deals', newDeal()],
    ]) {
      const created = await request(app, 'POST', path, {
        apiKey, body: { ...fields, customFields: { tier: 'silver' } },
      })
      assert.equal(created.status, 201, JSON.stringify(created.body))
      const updated = await request(app, 'PUT', `${path}/${created.body.id}`, {
        apiKey, body: { customFields: { seats: 1 } },
      })
      assert.deepEqual(updated.body.customFields, { tier: 'silver', seats: 1 })
    }
  })
})

describe('workflows cannot change protected fields', () => {
  const updating = (field, value) => ({
    name: 'w',
    trigger: 'deal_created',
    conditions: [],
    active: true,
    actions: [{ type: 'update_field', config: { field, value } }],
  })

  test('saving one is refused', async () => {
    for (const field of ['organizationId', 'ownerId', '$where', 'customFields.a.b', '__proto__', '']) {
      const { status } = await company.api('POST', '/api/workflows', updating(field, 'x'))
      assert.equal(status, 400, `field "${field}"`)
    }
  })

  test('one saved by an older version fails, and the others still run', async () => {
    await company.create('/api/workflows', updating('notes', 'set by workflow'))
    await db.collection('workflows').insertOne({
      ...updating('organizationId', String(new ObjectId())),
      organizationId: company.organizationId,
      createdBy: company.userId,
      executionCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const { id } = await company.create('/api/deals', newDeal())
    const executions = await waitUntil('both workflows ran', async () => {
      const list = await db.collection('workflowexecutions').find({ entityId: id }).toArray()
      return list.length === 2 && list
    })
    assert.deepEqual(executions.map(({ status }) => status).sort(), ['failure', 'success'])

    const deal = await db.collection('deals').findOne({ _id: new ObjectId(id) })
    assert.deepEqual(deal.organizationId, company.organizationId)
    assert.equal(deal.notes, 'set by workflow')
  })
})

test('a public form creates a lead', async () => {
  const form = await company.create('/api/web-forms', {
    name: 'Contact us',
    fields: [{ id: '1', name: 'name', label: 'Name', type: 'text', required: true, order: 0, mapTo: 'name' }],
    active: true,
  })
  const { status } = await request(app, 'POST', `/api/public/forms/${form.slug}`, {
    body: { name: 'Web Lead' },
  })
  assert.equal(status, 201)
  assert.ok(await db.collection('leads').findOne({ organizationId: company.organizationId, name: 'Web Lead' }))
})

test('the API requires a login or an API key', async () => {
  assert.equal((await request(app, 'GET', '/api/contacts')).status, 401)
  const v1 = await request(app, 'GET', '/api/v1/contacts')
  assert.equal(v1.status, 401)
  assert.equal(v1.body.code, 'API_KEY_REQUIRED')
})
