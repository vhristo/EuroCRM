// What each role can see and change.

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { startApp } from './support/app.mjs'
import { login, openBrowser } from './support/browser.mjs'
import { addMember, createCompany } from './support/company.mjs'
import { createDatabase, ObjectId } from './support/db.mjs'
import { startMailServer } from './support/smtp.mjs'

let database, db, app, mail, context
let admin, manager, rep, pipeline
/** The same set of records, once owned by the admin and once by the sales rep. */
let theirs, own

before(async () => {
  database = await createDatabase()
  db = database.db
  app = await startApp({ mongoUri: database.uri })
  mail = await startMailServer()
  context = { app, db }

  admin = await createCompany(context, { mail })
  manager = await addMember(context, admin, 'manager')
  rep = await addMember(context, admin, 'sales_rep')
  pipeline = (await admin.api('GET', '/api/pipeline')).body[0]
  theirs = await createRecords(admin, 'Theirs', 1000)
  own = await createRecords(rep, 'Owned', 500)
})
after(async () => {
  await app?.kill()
  await mail?.close()
  await database?.drop()
})

const dealFields = (title, value) => ({
  title, value, currency: 'EUR', probability: 50,
  stage: pipeline.stages[0].id, pipelineId: pipeline.id,
})

async function createRecords(user, name, value) {
  const contact = await user.create('/api/contacts', {
    firstName: name, lastName: 'Contact', email: `${name.toLowerCase()}@contacts.example`,
  })
  const deal = await user.create('/api/deals', { ...dealFields(name, value), contactId: contact.id })
  const lead = await user.create('/api/leads', { name, source: 'referral' })
  const activity = await user.create('/api/activities', {
    type: 'call', subject: name, dueDate: '2020-01-01T10:00:00.000Z', dealId: deal.id,
  })
  return { contacts: contact.id, deals: deal.id, leads: lead.id, activities: activity.id }
}

const KINDS = {
  contacts: { company: 'Changed' },
  deals: { notes: 'Changed' },
  leads: { company: 'Changed' },
  activities: { description: 'Changed' },
}
const stored = (kind, id) => db.collection(kind).findOne({ _id: new ObjectId(id) })
const idsIn = (response) => response.body.items.map((item) => String(item.id ?? item._id))

async function assertForbidden(user, method, path, body) {
  const response = await user.api(method, path, body)
  assert.equal(response.status, 403, `${method} ${path}: ${JSON.stringify(response.body)}`)
  assert.equal(response.body.code, 'INSUFFICIENT_ROLE')
}

for (const [kind, change] of Object.entries(KINDS)) {
  describe(kind, () => {
    test('a sales rep finds only their own, whatever the request asks for', async () => {
      for (const query of ['', `?ownerId=${admin.userId}`, '?search=e', '?limit=100']) {
        const response = await rep.api('GET', `/api/${kind}${query}`)
        assert.deepEqual(idsIn(response), [own[kind]], query)
        assert.equal(response.body.total, 1, query)
      }
    })

    test('a sales rep can open and change their own', async () => {
      assert.equal((await rep.api('GET', `/api/${kind}/${own[kind]}`)).status, 200)
      assert.equal((await rep.api('PUT', `/api/${kind}/${own[kind]}`, change)).status, 200)
      const [[field, value]] = Object.entries(change)
      assert.equal((await stored(kind, own[kind]))[field], value)
    })

    test("somebody else's look as if they did not exist", async () => {
      const before = await stored(kind, theirs[kind])
      assert.equal((await rep.api('GET', `/api/${kind}/${theirs[kind]}`)).status, 404)
      assert.equal((await rep.api('PUT', `/api/${kind}/${theirs[kind]}`, change)).status, 404)
      assert.deepEqual(await stored(kind, theirs[kind]), before)
    })

    test('a sales rep cannot delete, not even their own', async () => {
      await assertForbidden(rep, 'DELETE', `/api/${kind}/${own[kind]}`)
      await assertForbidden(rep, 'DELETE', `/api/${kind}/${theirs[kind]}`)
      assert.ok(await stored(kind, own[kind]))
      assert.ok(await stored(kind, theirs[kind]))
    })

    test('managers and admins see, change and delete everything', async () => {
      const { [kind]: extra } = await createRecords(rep, 'Extra', 1)
      for (const user of [manager, admin]) {
        const found = idsIn(await user.api('GET', `/api/${kind}?limit=100`))
        for (const id of [own[kind], theirs[kind], extra]) assert.ok(found.includes(id))
        assert.equal((await user.api('PUT', `/api/${kind}/${extra}`, change)).status, 200)
      }
      assert.equal((await manager.api('DELETE', `/api/${kind}/${extra}`)).status, 200)
      // The other extra records would disturb the tests that follow
      const marked = { ownerId: rep.userId }
      await db.collection('contacts').deleteMany({ ...marked, firstName: 'Extra' })
      await db.collection('deals').deleteMany({ ...marked, title: 'Extra' })
      await db.collection('leads').deleteMany({ ...marked, name: 'Extra' })
      await db.collection('activities').deleteMany({ ...marked, subject: 'Extra' })
    })
  })
}

describe('other actions on records', () => {
  test("a sales rep cannot act on somebody else's records", async () => {
    const stage = pipeline.stages[1].id
    const attempts = [
      ['PUT', `/api/deals/${theirs.deals}/stage`, { stage }],
      ['PUT', `/api/activities/${theirs.activities}/done`, {}],
      ['PUT', `/api/contacts/${theirs.contacts}/subscription`, { subscribed: false }],
      ['POST', `/api/leads/${theirs.leads}/convert`, {
        pipelineId: pipeline.id, stage, dealTitle: 'Stolen', dealValue: 1, currency: 'EUR',
      }],
    ]
    for (const [method, path, body] of attempts) {
      assert.equal((await rep.api(method, path, body)).status, 404, path)
    }
    assert.equal((await stored('deals', theirs.deals)).stage, pipeline.stages[0].id)
    assert.equal((await stored('activities', theirs.activities)).done, false)
    assert.notEqual((await stored('leads', theirs.leads)).status, 'converted')
  })

  test('a sales rep can act on their own', async () => {
    const user = await addMember(context, admin, 'sales_rep')
    const mine = await createRecords(user, 'Mine', 1)
    const stage = pipeline.stages[1].id
    for (const [method, path, body] of [
      ['PUT', `/api/deals/${mine.deals}/stage`, { stage }],
      ['PUT', `/api/activities/${mine.activities}/done`, {}],
      ['PUT', `/api/contacts/${mine.contacts}/subscription`, { subscribed: false }],
      ['POST', `/api/leads/${mine.leads}/convert`, {
        pipelineId: pipeline.id, stage, dealTitle: 'Converted', dealValue: 1, currency: 'EUR',
      }],
    ]) {
      const { status, body: answer } = await user.api(method, path, body)
      assert.ok(status < 300, `${path}: ${status} ${JSON.stringify(answer)}`)
    }
    assert.equal((await user.api('GET', '/api/deals')).body.total, 2)
    assert.equal((await user.api('GET', '/api/contacts')).body.total, 2)
  })

  test('the check for rotting deals covers only the deals a sales rep sees', async () => {
    assert.equal((await rep.api('POST', '/api/deals/check-rotting')).body.checked, 1)
    assert.ok((await manager.api('POST', '/api/deals/check-rotting')).body.checked > 1)
  })
})

describe('handing over records', () => {
  test('a manager gives a record to a sales rep, with its activities', async () => {
    const user = await addMember(context, admin, 'sales_rep')
    const given = await createRecords(admin, 'Given', 1)
    const note = await rep.create('/api/activities', { type: 'note', subject: 'Of someone else' })
    await db.collection('activities').updateOne(
      { _id: new ObjectId(note.id) },
      { $set: { dealId: new ObjectId(given.deals) } }
    )
    for (const kind of ['contacts', 'deals', 'leads']) {
      assert.equal((await user.api('GET', `/api/${kind}/${given[kind]}`)).status, 404)
      const body = { ownerId: String(user.userId) }
      assert.equal((await manager.api('PUT', `/api/${kind}/${given[kind]}/owner`, body)).status, 200)
      assert.deepEqual(idsIn(await user.api('GET', `/api/${kind}`)), [given[kind]])
    }
    assert.deepEqual(idsIn(await user.api('GET', '/api/activities')), [given.activities])
    assert.equal(String((await stored('activities', note.id)).ownerId), String(rep.userId))
    await admin.api('DELETE', `/api/activities/${note.id}`)
  })

  test('only managers and admins can do it, and only within the company', async () => {
    const stranger = await createCompany(context)
    for (const kind of ['contacts', 'deals', 'leads']) {
      const path = `/api/${kind}/${own[kind]}/owner`
      await assertForbidden(rep, 'PUT', path, { ownerId: String(admin.userId) })
      for (const ownerId of [String(stranger.userId), 'nonsense', undefined]) {
        assert.equal((await admin.api('PUT', path, { ownerId })).status, 400, `${path} ${ownerId}`)
      }
      const foreign = await stranger.api('PUT', path, { ownerId: String(stranger.userId) })
      assert.equal(foreign.status, 404)
      assert.equal(String((await stored(kind, own[kind])).ownerId), String(rep.userId))
    }
  })

  test('a converted lead stays with its owner', async () => {
    const user = await addMember(context, admin, 'sales_rep')
    const convert = async (id) => {
      const { status, body } = await manager.api('POST', `/api/leads/${id}/convert`, {
        pipelineId: pipeline.id, stage: pipeline.stages[0].id, dealTitle: 'Won over', dealValue: 1,
      })
      assert.equal(status, 201)
      return [body.contact.ownerId, body.deal.ownerId]
    }
    const lead = await user.create('/api/leads', { name: 'Mine', source: 'referral' })
    assert.deepEqual(await convert(lead.id), [String(user.userId), String(user.userId)])

    // As with leads from the public API, or of someone who left before records were handed over
    const orphan = await user.create('/api/leads', { name: 'Orphan', source: 'referral' })
    await db.collection('leads').updateOne(
      { _id: new ObjectId(orphan.id) },
      { $set: { ownerId: admin.organizationId } }
    )
    assert.deepEqual(await convert(orphan.id), [String(manager.userId), String(manager.userId)])
  })
})

describe('links between records', () => {
  test("a sales rep cannot link to somebody else's contact or deal", async () => {
    const activity = { type: 'call', subject: 'Linked' }
    for (const [method, path, body] of [
      ['POST', '/api/deals', { ...dealFields('Linked', 1), contactId: theirs.contacts }],
      ['PUT', `/api/deals/${own.deals}`, { contactId: theirs.contacts }],
      ['POST', '/api/activities', { ...activity, contactId: theirs.contacts }],
      ['POST', '/api/activities', { ...activity, dealId: theirs.deals }],
      ['PUT', `/api/activities/${own.activities}`, { dealId: theirs.deals }],
      ['POST', '/api/email/send', {
        to: 'x@contacts.example', subject: 'Hi', htmlBody: '<p>Hi</p>', contactId: theirs.contacts,
      }],
    ]) {
      const response = await rep.api(method, path, body)
      assert.equal(response.status, 400, `${method} ${path}: ${JSON.stringify(response.body)}`)
    }
    assert.equal(String((await stored('deals', own.deals)).contactId), own.contacts)
    assert.equal(mail.to('x@contacts.example'), undefined, 'the email was not sent')
  })

  test('nobody can link to a contact of another company', async () => {
    const other = await createCompany(context)
    const contact = await other.create('/api/contacts', { firstName: 'Other', lastName: 'Company' })
    for (const contactId of [contact.id, 'not-an-id']) {
      const body = { ...dealFields('Linked', 1), contactId }
      assert.equal((await admin.api('POST', '/api/deals', body)).status, 400)
    }
  })

  test("a deal that already has a colleague's contact can still be edited", async () => {
    const user = await addMember(context, admin, 'sales_rep')
    const deal = await user.create('/api/deals', dealFields('Shared', 1))
    const link = { contactId: theirs.contacts }
    assert.equal((await admin.api('PUT', `/api/deals/${deal.id}`, link)).status, 200)
    const edited = await user.api('PUT', `/api/deals/${deal.id}`, { ...link, notes: 'Edited' })
    assert.equal(edited.status, 200, JSON.stringify(edited.body))
    assert.equal((await user.api('GET', `/api/contacts/${theirs.contacts}`)).status, 404)
  })
})

test('reports count only the deals of a sales rep', async () => {
  const company = await createCompany(context)
  const seller = await addMember(context, company, 'sales_rep')
  const boss = await addMember(context, company, 'manager')
  pipeline = (await company.api('GET', '/api/pipeline')).body[0]
  const soon = new Date().toISOString()
  for (const [user, value] of [[company, 1000], [seller, 500]]) {
    await createRecords(user, 'Record', value)
    await user.create('/api/deals', { ...dealFields('Expected', value), expectedCloseDate: soon })
    const won = await user.create('/api/deals', dealFields('Won', value * 10))
    assert.equal((await user.api('PUT', `/api/deals/${won.id}`, { status: 'won' })).status, 200)
  }

  const figures = async (user) => {
    const report = async (name) => {
      const { status, body } = await user.api('GET', `/api/reports/${name}?ownerId=${company.userId}`)
      assert.equal(status, 200)
      return body
    }
    const [dashboard, summary, forecast, leaderboard] = await Promise.all(
      ['dashboard', 'pipeline-summary', 'revenue-forecast', 'leaderboard'].map(report)
    )
    return {
      dashboard,
      open: summary.totals.totalValue,
      won: forecast.wonByMonth.map((month) => month.revenue),
      expected: forecast.forecast.map((month) => month.totalValue),
      sellers: leaderboard.leaderboard.map((entry) => entry.userId),
    }
  }
  const everything = {
    dashboard: { totalContacts: 2, openDeals: 4, pipelineValue: 3000, activitiesDue: 2 },
    open: 3000, won: [15000], expected: [1500],
    sellers: [String(company.userId), String(seller.userId)],
  }
  assert.deepEqual(await figures(seller), {
    dashboard: { totalContacts: 1, openDeals: 2, pipelineValue: 1000, activitiesDue: 1 },
    open: 1000, won: [5000], expected: [500],
    sellers: [String(seller.userId)],
  })
  assert.deepEqual(await figures(boss), everything)
  assert.deepEqual(await figures(company), everything)
  pipeline = (await admin.api('GET', '/api/pipeline')).body[0]
})

describe('pipelines, campaigns, web forms and webhooks', () => {
  const formFields = {
    name: 'Form',
    fields: [{ id: '1', name: 'name', label: 'Name', type: 'text', required: true, order: 0, mapTo: 'name' }],
  }
  const campaignFields = {
    name: 'News', subject: 'Hello', htmlBody: '<p>Hi</p>', recipientFilter: {},
  }

  test('a sales rep can look but not change', async () => {
    const campaign = await admin.createCampaign()
    const form = await admin.create('/api/web-forms', formFields)
    const c = `/api/campaigns/${campaign.id}`
    const f = `/api/web-forms/${form.id}`
    const p = `/api/pipeline/${pipeline.id}`
    const scheduledAt = new Date(Date.now() + 3_600_000).toISOString()

    for (const path of ['/api/pipeline', p, '/api/campaigns', c, '/api/web-forms', f, `${f}/embed`]) {
      assert.equal((await rep.api('GET', path)).status, 200, path)
    }
    for (const [method, path, body] of [
      ['POST', '/api/pipeline', { name: 'New' }],
      ['PUT', p, { name: 'Renamed' }],
      ['PUT', `${p}/default`],
      ['DELETE', p],
      ['POST', '/api/campaigns', campaignFields],
      ['PUT', c, { name: 'Renamed' }],
      ['DELETE', c],
      ['POST', `${c}/send`],
      ['POST', `${c}/pause`],
      ['POST', `${c}/schedule`, { scheduledAt }],
      ['DELETE', `${c}/schedule`],
      ['POST', `${c}/test`],
      ['POST', `${c}/preview`],
      ['GET', `${c}/recipients`],
      ['POST', '/api/web-forms', formFields],
      ['PUT', f, { name: 'Renamed' }],
      ['DELETE', f],
    ]) {
      await assertForbidden(rep, method, path, body)
    }
    const after = await campaign.stored()
    assert.equal(after.status, 'draft')
    assert.equal(after.name, 'Newsletter')
  })

  test('a manager can change them', async () => {
    const created = await manager.create('/api/pipeline', { name: 'Second' })
    assert.equal((await manager.api('PUT', `/api/pipeline/${created.id}`, { name: 'B' })).status, 200)
    assert.equal((await manager.api('DELETE', `/api/pipeline/${created.id}`)).status, 200)

    const campaign = await manager.create('/api/campaigns', campaignFields)
    const c = `/api/campaigns/${campaign.id}`
    assert.equal((await manager.api('GET', `${c}/recipients`)).status, 200)
    assert.equal((await manager.api('POST', `${c}/preview`)).status, 200)
    assert.equal((await manager.api('POST', `${c}/send`)).status, 200)

    const form = await manager.create('/api/web-forms', formFields)
    assert.equal((await manager.api('DELETE', `/api/web-forms/${form.id}`)).status, 200)
  })

  test('a sales rep cannot see webhooks or what they sent', async () => {
    const webhook = await admin.create('/api/settings/webhooks', {
      url: 'https://hook.example/x', events: ['contact.created'],
    })
    const w = `/api/settings/webhooks/${webhook.id}`
    await assertForbidden(rep, 'GET', '/api/settings/webhooks')
    await assertForbidden(rep, 'GET', w)
    await assertForbidden(rep, 'GET', `${w}/deliveries`)
    await assertForbidden(rep, 'POST', `${w}/test`)
    assert.equal((await manager.api('GET', `${w}/deliveries`)).status, 200)
    await admin.api('DELETE', w)
  })
})

test('a sales rep sees only the emails they sent', async () => {
  const send = (user, subject) =>
    user.create('/api/email/send', { to: 'someone@contacts.example', subject, htmlBody: '<p>Hi</p>' })
  const secret = await send(admin, 'From the admin')
  const mine = await send(rep, 'From the rep')

  assert.deepEqual(idsIn(await rep.api('GET', '/api/email/messages')), [mine.id])
  assert.equal((await rep.api('GET', `/api/email/messages/${mine.id}`)).status, 200)
  assert.equal((await rep.api('GET', `/api/email/messages/${secret.id}`)).status, 404)
  assert.equal((await manager.api('GET', '/api/email/messages')).body.total, 2)
})

test('a role this version does not know is treated like the most limited one', async () => {
  const user = await addMember(context, admin, 'intern')
  assert.equal((await user.api('GET', '/api/contacts')).body.total, 0)
  assert.equal((await user.api('GET', `/api/contacts/${theirs.contacts}`)).status, 404)
  await assertForbidden(user, 'DELETE', `/api/contacts/${theirs.contacts}`)
  await assertForbidden(user, 'GET', '/api/campaigns')
})

test('the pages of a sales rep work and offer only what is allowed', async () => {
  const campaign = await admin.createCampaign({ name: 'Spring news' })
  const form = await admin.create('/api/web-forms', {
    name: 'Contact form',
    fields: [{ id: '1', name: 'name', label: 'Name', type: 'text', required: true, order: 0, mapTo: 'name' }],
  })
  const workflow = await admin.create('/api/workflows', {
    name: 'Tag deals', trigger: 'deal_created', active: false,
    conditions: [{ field: 'ownerId', operator: 'equals', value: String(rep.userId) }],
    actions: [
      { type: 'add_tag', config: { tag: 'x' } },
      { type: 'assign_owner', config: { ownerId: String(rep.userId) } },
    ],
  })
  const FORBIDDEN = ['New Workflow', 'Update Workflow', 'Add Condition', 'Add Action', 'Delete', 'delete contact', 'New Campaign', 'send campaign', 'delete campaign',
    'Send Campaign', 'Schedule', 'Preview with sample data', 'Edit campaign', 'New Form', 'Save Changes', 'Create Form']
  // [path, a text to wait for, buttons only managers and admins have there]
  const pages = [
    ['/dashboard', 'Dashboard', []],
    ['/pipeline', 'Owned', []],
    ['/contacts', 'owned@contacts.example', ['delete contact']],
    [`/contacts/${own.contacts}`, 'Owned Contact', ['Delete']],
    ['/deals', 'Owned', []],
    [`/deals/${own.deals}`, 'Deal Details', ['Delete']],
    ['/leads', 'Owned', ['Delete']],
    ['/activities', 'Owned', []],
    ['/campaigns', 'Spring news', ['New Campaign', 'send campaign', 'delete campaign']],
    [`/campaigns/${campaign.id}`, 'Spring news', ['Send Campaign', 'Schedule', 'Preview with sample data', 'Delete']],
    ['/web-forms', 'Contact form', ['New Form', 'Delete']],
    [`/web-forms/${form.id}`, 'PREVIEW', ['Save Changes']],
    ['/web-forms/new', 'PREVIEW', ['Create Form']],
    ['/workflows', 'Tag deals', ['New Workflow', 'Delete']],
    [`/workflows/${workflow.id}`, 'Tag deals', ['Update Workflow', 'Add Condition', 'Add Action']],
    ['/email', 'Email', []],
    ['/reports', 'Report', []],
  ]
  const visit = async (user, check) => {
    const browser = await openBrowser()
    try {
      const { page } = browser
      await login(page, user)
      for (const [path, text, buttons] of pages) {
        browser.problems.length = 0
        await page.goto(app.url + path)
        await page.locator('main').getByText(text).first().waitFor()
        await page.waitForLoadState('networkidle')
        const button = (name) => page.locator('main').getByRole('button', { name, exact: true })
        await check({ page, path, button, buttons })
        assert.deepEqual(browser.problems, [], path)
        if (user === rep && /campaigns\/|web-forms\/|workflows\/|reports/.test(path)) {
          await browser.screenshot(`rep${path.replaceAll('/', '-').slice(0, 14)}`)
        }
      }
    } finally {
      await browser.close()
    }
  }
  await Promise.all([
    visit(rep, async ({ page, path, button }) => {
      for (const name of FORBIDDEN) assert.equal(await button(name).count(), 0, `${name} on ${path}`)
      assert.equal(await page.locator('main').getByText('Theirs').count(), 0, path)
      assert.equal(await page.getByRole('tab', { name: 'Recipients' }).count(), 0)
      assert.equal(await page.getByLabel('Owner', { exact: true }).count(), 0, path)
      if (path.startsWith('/workflows/')) assert.ok(await page.getByLabel('Workflow Name').isDisabled())
    }),
    // Proves that the names above are right
    visit(manager, async ({ path, button, buttons }) => {
      for (const name of buttons) assert.ok(await button(name).count(), `${name} on ${path}`)
    }),
  ])
})

test('a manager hands over records and finds the pipelines in the settings', async () => {
  const user = await addMember(context, admin, 'sales_rep')
  await db.collection('users').updateOne(
    { _id: user.userId },
    { $set: { firstName: 'Rita', lastName: 'Rep' } }
  )
  const given = await createRecords(admin, 'Handed', 1)
  const ownerOf = async (kind) => String((await stored(kind, given[kind])).ownerId)
  const browser = await openBrowser()
  try {
    const { page } = browser
    await login(page, manager)
    const choose = async () => {
      await page.getByRole('combobox', { name: 'Owner' }).click()
      await page.getByRole('option', { name: 'Rita Rep' }).click()
    }
    for (const kind of ['contacts', 'deals']) {
      await page.goto(`${app.url}/${kind}/${given[kind]}`)
      await choose()
      await page.getByText('The owner was changed.').waitFor()
      assert.equal(await ownerOf(kind), String(user.userId))
      await browser.screenshot(`owner-${kind}`)
    }
    await page.goto(`${app.url}/leads`)
    await page.getByRole('gridcell', { name: 'Handed', exact: true }).click()
    await choose()
    await browser.screenshot('owner-lead')
    await page.getByRole('button', { name: 'Save Changes' }).click()
    await page.getByRole('gridcell', { name: 'Rita Rep' }).waitFor()
    assert.equal(await ownerOf('leads'), String(user.userId))

    await page.goto(`${app.url}/settings`)
    await page.getByRole('tab', { name: 'Pipelines' }).click()
    await page.locator('main').getByText(pipeline.name).first().waitFor()
    assert.deepEqual(browser.problems, [])
  } finally {
    await browser.close()
  }
})
