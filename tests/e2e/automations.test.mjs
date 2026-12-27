// Automations: emails they send, and automations started by a web form.

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { startApp } from './support/app.mjs'
import { login, openBrowser } from './support/browser.mjs'
import { addMember, createCompany, request } from './support/company.mjs'
import { createDatabase, ObjectId } from './support/db.mjs'
import { startMailServer } from './support/smtp.mjs'
import { waitUntil } from './support/wait.mjs'

const VISITOR = 'visitor@person.example'
const COLLEAGUE = 'colleague@acme.example'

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

/** A company with a mail server and a web form of its own. */
async function setUp({ withMail = true, ...options } = {}) {
  const mail = withMail ? await startMailServer() : undefined
  const company = await createCompany({ app, db }, { mail, ...options })
  const field = (name, type, mapTo, order) => ({
    id: name, name, label: name, type, required: false, order, ...(mapTo && { mapTo }),
  })
  const createForm = (name) =>
    company.create('/api/web-forms', {
      name,
      fields: [
        field('name', 'text', 'name', 0),
        field('email', 'email', 'email', 1),
        field('budget', 'text', null, 2),
      ],
    })
  const form = await createForm('Contact us')

  return {
    mail,
    company,
    form,
    createForm,
    automate: (trigger, config, fields) =>
      company.create('/api/workflows', {
        name: 'Automation', trigger, conditions: [], ...fields,
        actions: [{ type: 'send_email', config: { subject: 'Hi', body: 'Hello', ...config } }],
      }),
    async submit(answers, { slug } = form) {
      const response = await request(app, 'POST', `/api/public/forms/${slug}`, { body: answers })
      assert.equal(response.status, 201, JSON.stringify(response.body))
    },
    /** Waits until the automation has run `count` times and returns the results, oldest first. */
    results: ({ id }, count = 1) =>
      waitUntil(`the automation ran ${count} times`, async () => {
        const runs = await db
          .collection('workflowexecutions')
          .find({ workflowId: new ObjectId(id) })
          .sort({ _id: 1 })
          .toArray()
        return runs.length >= count && runs.map(({ results, ...run }) => ({ ...run, ...results[0] }))
      }),
  }
}

/** Labels and dialogs move for a moment, which looks wrong in a screenshot. */
const settle = (page) => page.waitForTimeout(400)

const unsubscribe = async (company, address) => {
  const { _id } = await company.contact(address)
  const path = `/api/contacts/${_id}/subscription`
  assert.equal((await company.api('PUT', path, { subscribed: false })).status, 200)
}

describe('a web form', () => {
  test('is answered automatically', async () => {
    const { mail, company, automate, submit, results } = await setUp()
    const workflow = await automate('form_submitted', {
      to: '{{email}}',
      subject: 'Thanks {{name}}',
      body: 'Hi {{name}},\nyour budget: {{answers.budget}} ({{form.name}})',
    })
    await submit({ name: 'Zoë', email: VISITOR, budget: '5000' })

    const [run] = await results(workflow)
    assert.equal(run.status, 'success')
    assert.equal(run.entityType, 'lead')
    const lead = await db.collection('leads').findOne({ organizationId: company.organizationId })
    assert.equal(run.entityId, String(lead._id))

    assert.deepEqual(mail.recipients(), [VISITOR])
    assert.equal(mail.messages[0].headers['auto-submitted'], 'auto-replied')
    const { body } = await company.api('GET', '/api/email/messages')
    assert.equal(body.items.length, 1)
    assert.partialDeepStrictEqual(body.items[0], { to: VISITOR, subject: 'Thanks Zoë', status: 'sent' })
    const stored = await db.collection('emailmessages').findOne({ organizationId: company.organizationId })
    assert.equal(stored.htmlBody, 'Hi Zoë,<br>\nyour budget: 5000 (Contact us)')
  })

  test('starts only the automations meant for it', async () => {
    const { mail, createForm, automate, submit, results } = await setUp()
    const other = await setUp()
    const otherWorkflow = await other.automate('form_submitted', { to: '{{email}}' })
    const conditions = [{ field: 'form.name', operator: 'equals', value: 'Second' }]
    await automate('form_submitted', { to: '{{email}}', subject: 'Off' }, { active: false })
    const workflow = await automate(
      'form_submitted', { to: '{{email}}', subject: 'Second' }, { conditions }
    )
    const second = await createForm('Second')
    await submit({ name: 'A', email: 'first@person.example' })
    await submit({ name: 'B', email: 'second@person.example' }, second)
    await results(workflow)
    assert.deepEqual(mail.recipients(), ['second@person.example'])
    assert.equal(other.mail.messages.length, 0)
    assert.equal(await db.collection('workflowexecutions').countDocuments({ workflowId: new ObjectId(otherWorkflow.id) }), 0)
  })

  test('cannot smuggle markup, headers or links into an email', async () => {
    const { mail, company, automate, submit, results } = await setUp()
    const config = { to: '{{email}}', subject: 'Hi {{name}}', body: 'Hi {{name}}. {{answers.budget}}' }
    const reply = await automate('form_submitted', config)
    const notice = await automate('form_submitted', { ...config, to: COLLEAGUE })
    await submit({ name: 'Eve\r\nBcc: x@evil.example', email: VISITOR, budget: '<b>1</b>' })
    await results(reply)
    await results(notice)
    await submit({ name: 'Win at prize.example', email: 'b@person.example', budget: 'https://prize.example' })
    await results(reply, 2)
    await results(notice, 2)

    for (const { headers } of mail.messages) assert.equal(headers.bcc, undefined)
    const stored = await db
      .collection('emailmessages').find({ organizationId: company.organizationId }).toArray()
    assert.equal(stored.length, 4)
    assert.ok(stored.every(({ htmlBody }) => !htmlBody.includes('<b>')))
    assert.ok(stored.some(({ htmlBody }) => htmlBody.includes('&lt;b&gt;1&lt;/b&gt;')))
    // The colleague sees what was entered, the address given by the visitor does not get it
    const second = stored.filter(({ textBody }) => textBody.includes('prize.example'))
    assert.deepEqual(second.map(({ to }) => to), [COLLEAGUE])
    assert.equal(stored.find(({ to }) => to === 'b@person.example').textBody, 'Hi . ')
  })

  test('answers each address once a day, also when sent many times at once', async () => {
    const { mail, automate, submit, results } = await setUp()
    const reply = await automate('form_submitted', { to: '{{email}}' })
    const notice = await automate('form_submitted', { to: COLLEAGUE })
    await Promise.all(Array.from({ length: 10 }, () => submit({ name: 'A', email: VISITOR })))
    const runs = await results(reply, 10)
    await results(notice, 10)
    assert.equal(runs.filter(({ skipped }) => !skipped).length, 1)
    assert.match(runs.find(({ skipped }) => skipped).skipped, /already got this reply/)
    assert.equal(mail.recipients().filter((to) => to === VISITOR).length, 1)
    assert.equal(mail.recipients().filter((to) => to === COLLEAGUE).length, 10)
  })

  test('sends at most 100 replies an hour', async () => {
    const { mail, company, automate, submit, results } = await setUp()
    await db.collection('emailmessages').insertMany(
      Array.from({ length: 99 }, (_, i) => ({
        organizationId: company.organizationId, trackingId: `limit-${i}`,
        formReplyKey: `limit-${i}`, createdAt: new Date(),
      }))
    )
    const reply = await automate('form_submitted', { to: '{{email}}' })
    await submit({ name: 'A', email: 'a@person.example' })
    await results(reply)
    await submit({ name: 'B', email: 'b@person.example' })
    const [, second] = await results(reply, 2)
    assert.match(second.skipped, /limit/)
    assert.deepEqual(mail.recipients(), ['a@person.example'])
  })

  test('without an address gets no answer, and the lead is still created', async () => {
    const { company, automate, submit, results } = await setUp()
    const workflow = await automate('form_submitted', { to: '{{email}}' })
    await submit({ name: 'No Mail' })
    const [run] = await results(workflow)
    assert.equal(run.status, 'failure')
    assert.match(run.error, /no valid email address/)
    assert.ok(await db.collection('leads').findOne({ organizationId: company.organizationId, name: 'No Mail' }))
  })
})

describe('someone who has unsubscribed', () => {
  test('gets no automatic emails, except the answer to their own form', async () => {
    const { mail, company, automate, submit, results } = await setUp({ contacts: 1 })
    const address = company.address(0)
    await unsubscribe(company, address)
    const onLead = await automate('lead_created', { to: '{{email}}', subject: 'Lead' })
    const onForm = await automate('form_submitted', { to: '{{email}}', subject: 'Form' })

    await company.create('/api/leads', { name: 'A', email: address.toUpperCase(), source: 'other' })
    const [run] = await results(onLead)
    assert.equal(run.status, 'success')
    assert.match(run.skipped, /unsubscribed/)
    assert.equal(mail.messages.length, 0)

    await submit({ name: 'A', email: address })
    await results(onForm)
    assert.deepEqual(mail.messages.map(({ subject }) => subject), ['Form'])
  })
})

describe('the unsubscribe link', () => {
  const PATH = '/api/public/unsubscribe/'

  test('is in emails to contacts and leads, and stops all later ones', async () => {
    const { mail, company, automate, results } = await setUp({ contacts: 2 })
    await db
      .collection('organizations')
      .updateOne({ _id: company.organizationId }, { $set: { name: 'A<b>$& Co' } })
    const address = company.address(0)
    const onLead = await automate('lead_created', { to: '{{email}}', body: 'Hello {{name}}' })
    const onActivity = await automate('activity_completed', { to: '{{contact.email}}' })
    await company.create('/api/leads', { name: 'Ann', email: address, source: 'other' })
    await results(onLead)

    const [message] = mail.messages
    const link = message.find(PATH)
    assert.ok(link, 'the link is there and does not go through the click tracker')
    assert.ok(message.headers['list-unsubscribe'].endsWith(`${link}>`))
    assert.equal(message.headers['list-unsubscribe-post'], 'List-Unsubscribe=One-Click')
    assert.ok(message.content.includes('from A&lt;b&gt;$&amp; Co. '), 'the company name is escaped')
    assert.match(message.content, /Unsubscribe: https?:\/\//, 'also in the text version')

    const listed = await company.api('GET', '/api/email/messages')
    assert.ok(!JSON.stringify(listed.body).includes(PATH), 'colleagues do not see it')
    const stored = await db
      .collection('emailmessages').findOne({ organizationId: company.organizationId })
    assert.deepEqual([stored.htmlBody, stored.textBody], ['Hello Ann', 'Hello Ann'])

    assert.match((await request(app, 'GET', link)).body, /<form method="post">/)
    const used = await request(app, 'POST', link)
    assert.equal(used.status, 200)
    assert.match(used.body, /You are unsubscribed/)
    mail.clear()

    await company.create('/api/leads', { name: 'Ann', email: address, source: 'other' })
    assert.match((await results(onLead, 2))[1].skipped, /unsubscribed/)
    const contactId = String((await company.contact(address))._id)
    const activity = await company.create('/api/activities', { type: 'call', subject: 'C', contactId })
    await company.api('PUT', `/api/activities/${activity.id ?? activity._id}/done`)
    assert.match((await results(onActivity))[0].skipped, /unsubscribed/)
    const campaign = await company.createCampaign()
    await campaign.sendAndFinish()
    assert.deepEqual(mail.recipients(), [company.address(1)], 'campaigns skip the address too')
    assert.equal((await campaign.get()).stats.unsubscribed, 0)
  })

  test('is not in replies to a form or emails to a fixed address', async () => {
    const { mail, company, automate, submit, results } = await setUp()
    const reply = await automate('form_submitted', { to: '{{email}}' })
    const notice = await automate('form_submitted', { to: COLLEAGUE })
    const onLead = await automate('lead_created', { to: COLLEAGUE })
    await submit({ name: 'A', email: VISITOR })
    await results(reply)
    await results(notice)
    await company.create('/api/leads', { name: 'B', email: 'b@person.example', source: 'other' })
    await results(onLead)

    assert.ok(mail.messages.length >= 3)
    for (const { headers, content } of mail.messages) {
      assert.equal(headers['list-unsubscribe'], undefined)
      assert.ok(!/unsubscribe/i.test(content))
    }
  })
})

describe('emails about deals and activities', () => {
  test('reach the contact, with the amount as money', async () => {
    const { mail, company, automate, results } = await setUp({ contacts: 1 })
    const contact = await company.contact(company.address(0))
    const contactId = String(contact._id)
    const pipelines = (await company.api('GET', '/api/pipeline')).body
    const pipeline = (pipelines.items ?? pipelines)[0]
    const onDeal = await automate('deal_created', {
      to: '{{contact.email}}', subject: 'Your offer', body: '{{contact.firstName}}: {{value}}',
    })
    const onActivity = await automate('activity_completed', { to: '{{contact.email}}', subject: 'Done' })

    const deal = await company.create('/api/deals', {
      title: 'D', value: 123456, currency: 'GBP', stage: pipeline.stages[0].id,
      pipelineId: pipeline.id, contactId,
    })
    await results(onDeal)
    const activity = await company.create('/api/activities', { type: 'call', subject: 'C', contactId })
    const done = await company.api('PUT', `/api/activities/${activity.id ?? activity._id}/done`)
    assert.equal(done.status, 200, JSON.stringify(done.body))
    await results(onActivity)

    assert.deepEqual(mail.recipients(), [company.address(0), company.address(0)])
    assert.equal(mail.messages[0].headers['auto-submitted'], 'auto-generated')
    const stored = await db.collection('emailmessages').findOne({ dealId: new ObjectId(deal.id) })
    assert.equal(stored.textBody, 'P0: £1,234.56')
    assert.deepEqual(stored.contactId, contact._id)
  })

  test('never use a contact of another company', async () => {
    const other = await setUp({ contacts: 1 })
    const { mail, company, automate, results } = await setUp()
    const workflow = await automate('activity_completed', { to: '{{contact.email}}' })
    const { insertedId } = await db.collection('activities').insertOne({
      organizationId: company.organizationId, ownerId: company.userId, type: 'call', subject: 'C',
      done: false, contactId: (await other.company.contact(other.company.address(0)))._id,
    })
    await company.api('PUT', `/api/activities/${insertedId}/done`)
    const [run] = await results(workflow)
    assert.equal(run.status, 'failure')
    assert.equal(mail.messages.length, 0)
  })
})

describe('an email that cannot be sent is reported', () => {
  test('without an email configuration', async () => {
    const { automate, submit, results } = await setUp({ withMail: false })
    const workflow = await automate('form_submitted', { to: '{{email}}' })
    await submit({ name: 'A', email: VISITOR })
    const [run] = await results(workflow)
    assert.equal(run.status, 'failure')
    assert.match(run.error, /No email configuration/)
  })

  test('when the mail server refuses it, and the next submission tries again', async () => {
    const { mail, company, automate, submit, results } = await setUp()
    mail.onRecipient = () => 'reject'
    const workflow = await automate('form_submitted', { to: '{{email}}' })
    await submit({ name: 'A', email: VISITOR })
    const [run] = await results(workflow)
    assert.equal(run.status, 'failure')
    assert.ok(!JSON.stringify(run).includes(VISITOR), 'the log holds no address')
    const { body } = await company.api('GET', '/api/email/messages')
    assert.equal(body.items[0].status, 'failed')

    mail.onRecipient = () => 'accept'
    await submit({ name: 'A', email: VISITOR })
    assert.equal((await results(workflow, 2))[1].status, 'success')
    assert.deepEqual(mail.recipients(), [VISITOR])
  })
})

test('an incomplete email action cannot be saved', async () => {
  const { company } = await setUp({ withMail: false })
  const valid = { to: '{{email}}', subject: 'S', body: 'B' }
  const save = (config) =>
    company.api('POST', '/api/workflows', {
      name: 'W', trigger: 'form_submitted', actions: [{ type: 'send_email', config }],
    })
  assert.equal((await save(valid)).status, 201)
  assert.equal((await save({ ...valid, to: COLLEAGUE })).status, 201)
  for (const wrong of [
    { to: '' }, { to: 'nobody' }, { to: 'a@b.example, c@d.example' }, { subject: ' ' }, { body: undefined },
  ]) {
    assert.equal((await save({ ...valid, ...wrong })).status, 400, JSON.stringify(wrong))
  }
})

test('in the browser: create an automatic reply and see its log', async (t) => {
  const { mail, company, submit, results } = await setUp({ contacts: 1 })
  await unsubscribe(company, company.address(0))
  const browser = await openBrowser()
  t.after(browser.close)
  const { page } = browser
  await login(page, company)
  await page.goto(`${app.url}/workflows`)
  await page.getByRole('button', { name: /New Workflow/ }).first().click()
  await page.getByLabel('Workflow Name').fill('Reply')
  await page.getByLabel('Trigger Event').click()
  await page.getByRole('option', { name: 'Form Submitted' }).click()
  await page.getByRole('button', { name: 'Add Action' }).click()
  await page.getByRole('combobox').filter({ hasText: 'Create Activity' }).click()
  await page.getByRole('option', { name: 'Send Email' }).click()
  await page.getByText(/Recipient is required/).waitFor()
  await page.getByLabel(/^To/).fill('{{email}}')
  await page.getByLabel(/^Subject/).fill('Thanks {{name}}')
  await page.getByLabel(/^Body/).fill('We will call you.')
  await page.getByText(/is required/).waitFor({ state: 'detached' })
  await settle(page)
  await browser.screenshot('automation-email')
  await page.getByRole('button', { name: 'Create Workflow' }).click()

  const workflow = await waitUntil('it is saved', () =>
    db.collection('workflows').findOne({ organizationId: company.organizationId }))
  const saved = { id: String(workflow._id) }
  await submit({ name: 'Vera', email: VISITOR })
  await results(saved)
  assert.equal(mail.messages[0].subject, 'Thanks Vera')
  await submit({ name: 'Vera', email: VISITOR })
  await results(saved, 2)

  await page.goto(`${app.url}/workflows/${saved.id}`)
  await page.getByRole('tab', { name: 'Execution Log' }).click()
  await page.getByRole('button', { name: 'View results' }).first().click()
  await page.getByText(/Skipped: This address already got this reply today/).waitFor()
  await browser.screenshot('automation-log')
  assert.deepEqual(browser.problems, [])
})

describe('assigning an owner', () => {
  const assign = (ownerId) => ({
    name: 'Assign', trigger: 'lead_created', conditions: [],
    actions: [{ type: 'assign_owner', config: { ownerId } }],
  })

  test('works for members of the company only', async () => {
    const { company, results } = await setUp({ withMail: false })
    const stranger = await createCompany({ app, db })
    const colleague = await addMember({ app, db }, company, 'sales_rep')
    const colleagueId = String(colleague.userId)
    for (const ownerId of [undefined, '', 'nobody', String(stranger.userId)]) {
      const { status } = await company.api('POST', '/api/workflows', assign(ownerId))
      assert.equal(status, 400, String(ownerId))
    }
    const workflow = await company.create('/api/workflows', assign(colleagueId))
    const { actions } = assign(String(stranger.userId))
    const path = `/api/workflows/${workflow.id}`
    assert.equal((await company.api('PUT', path, { actions })).status, 400)
    assert.equal((await company.api('PUT', path, { name: 'Renamed' })).status, 200)

    const ownerOfNewLead = async (count) => {
      const { id } = await company.create('/api/leads', { name: 'L', source: 'other' })
      const run = (await results(workflow, count))[count - 1]
      const lead = await db.collection('leads').findOne({ _id: new ObjectId(id) })
      return [run.status, run.error, String(lead.ownerId)]
    }
    assert.deepEqual(await ownerOfNewLead(1), ['success', undefined, colleagueId])

    await db.collection('memberships').deleteOne({
      userId: colleague.userId, organizationId: company.organizationId,
    })
    assert.deepEqual(await ownerOfNewLead(2), [
      'failure', 'The new owner is not in this company', String(company.userId),
    ])
  })

  test('in the browser: choose a colleague from the list', async (t) => {
    const { company } = await setUp({ withMail: false })
    const colleague = await addMember({ app, db }, company, 'sales_rep')
    await db.collection('users').updateOne(
      { _id: colleague.userId }, { $set: { firstName: 'Rita', lastName: 'Rep' } }
    )
    const browser = await openBrowser()
    t.after(browser.close)
    const { page } = browser
    await login(page, company)
    await page.goto(`${app.url}/workflows`)
    await page.getByRole('button', { name: /New Workflow/ }).first().click()
    await page.getByLabel('Workflow Name').fill('Assign')
    await page.getByRole('button', { name: 'Add Condition' }).click()
    await page.getByRole('combobox').filter({ hasText: 'Equals' }).click()
    await page.getByRole('option', { name: 'Is Set', exact: true }).click()
    await page.getByRole('button', { name: 'Remove condition' }).click()
    await page.getByRole('button', { name: 'Add Action' }).click()
    await page.getByRole('combobox').filter({ hasText: 'Create Activity' }).click()
    await page.getByRole('option', { name: 'Assign Owner' }).click()
    await page.getByText('Choose the new owner').waitFor()
    await page.getByRole('combobox', { name: 'Owner' }).click()
    await page.getByRole('option', { name: 'Rita Rep' }).click()
    await page.getByText('Choose the new owner').waitFor({ state: 'detached' })

    // Tailwind classes do nothing in a dialog, which once left the fields without space
    const boxes = await Promise.all(
      ['Workflow Name', 'Description (optional)'].map((label) => page.getByLabel(label).boundingBox())
    )
    assert.ok(boxes[1].y - (boxes[0].y + boxes[0].height) >= 16, 'there is space between fields')
    await settle(page)
    await browser.screenshot('automation-owner')

    await page.getByRole('button', { name: 'Create Workflow' }).click()
    await page.getByRole('link', { name: 'Assign' }).click()
    await page.getByRole('combobox', { name: 'Owner' }).filter({ hasText: 'Rita Rep' }).waitFor()
    await settle(page)
    await browser.screenshot('automation-owner-page')
    const saved = await db.collection('workflows').findOne({ organizationId: company.organizationId })
    assert.equal(saved.actions[0].config.ownerId, String(colleague.userId))
    assert.deepEqual(browser.problems, [])
  })
})

test('in the browser: a condition on the owner', async (t) => {
  const { company, results } = await setUp({ withMail: false })
  const colleague = await addMember({ app, db }, company, 'sales_rep')
  await db.collection('users').updateOne(
    { _id: colleague.userId }, { $set: { firstName: 'Rita', lastName: 'Rep' } }
  )
  const wrong = await company.api('POST', '/api/workflows', {
    name: 'W', trigger: 'lead_created', actions: [{ type: 'add_tag', config: { tag: 'x' } }],
    conditions: [{ field: 'ownerId', operator: 'equals', value: 'Rita' }],
  })
  assert.equal(wrong.status, 400)

  const browser = await openBrowser()
  t.after(browser.close)
  const { page } = browser
  await login(page, company)
  const choose = async (name, option) => {
    await page.getByRole('combobox', { name, exact: true }).click()
    await page.getByRole('option', { name: option, exact: true }).click()
  }
  await page.goto(`${app.url}/workflows`)
  await page.getByRole('button', { name: /New Workflow/ }).first().click()
  await page.getByLabel('Workflow Name').fill('For Rita')
  await page.getByLabel('Trigger Event').click()
  await page.getByRole('option', { name: 'Lead Created' }).click()
  await page.getByRole('button', { name: 'Add Condition' }).click()
  await page.getByText('Field is required').waitFor()
  await choose('Field', 'Stage')
  await choose('Operator', 'Contains')
  await page.getByLabel('Value', { exact: true }).fill('left over')
  await choose('Field', 'Owner')
  await page.getByText('Choose the owner to compare with').waitFor()
  await page.getByRole('combobox', { name: 'Operator' }).click()
  assert.deepEqual(await page.getByRole('option').allTextContents(), ['Equals', 'Not Equals'])
  await page.getByRole('option', { name: 'Equals', exact: true }).click()
  await choose('Owner', 'Rita Rep')
  await page.getByText('Choose the owner to compare with').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Add Action' }).click()
  await page.getByRole('combobox').filter({ hasText: 'Create Activity' }).click()
  await page.getByRole('option', { name: 'Add Tag' }).click()
  await page.getByLabel('Tag', { exact: true }).fill('rita')
  await settle(page)
  await browser.screenshot('automation-condition')
  await page.getByRole('button', { name: 'Create Workflow' }).click()
  await page.getByRole('link', { name: 'For Rita' }).click()
  await page.getByRole('combobox', { name: 'Owner' }).filter({ hasText: 'Rita Rep' }).waitFor()
  assert.deepEqual(browser.problems, [])

  const [saved] = await db
    .collection('workflows').find({ organizationId: company.organizationId }).toArray()
  assert.partialDeepStrictEqual(saved.conditions, [
    { field: 'ownerId', operator: 'equals', value: String(colleague.userId) },
  ])
  const opposite = await company.create('/api/workflows', {
    name: 'Others', trigger: 'lead_created', actions: [{ type: 'add_tag', config: { tag: 'other' } }],
    conditions: [{ field: 'ownerId', operator: 'not_equals', value: String(colleague.userId) }],
  })
  const lead = { name: 'L', source: 'other' }
  const byAdmin = await company.create('/api/leads', lead)
  const byColleague = await colleague.create('/api/leads', lead)
  const [forRita] = await results({ id: String(saved._id) })
  const [forOthers] = await results(opposite)
  assert.deepEqual([forRita.entityId, forOthers.entityId], [byColleague.id, byAdmin.id])
})
