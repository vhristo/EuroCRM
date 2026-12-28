// Emails to people who get a record from somebody else.

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { startApp } from './support/app.mjs'
import { addMember, createCompany } from './support/company.mjs'
import { createDatabase, ObjectId } from './support/db.mjs'
import { startMailServer } from './support/smtp.mjs'
import { waitUntil } from './support/wait.mjs'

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

async function setUp() {
  const mail = await startMailServer()
  const company = await createCompany(context, { mail })
  const rep = await addMember(context, company, 'sales_rep')
  return {
    mail, company, rep,
    give: async (kind, id, ownerId, by = company) => {
      const { status } = await by.api('PUT', `/api/${kind}/${id}/owner`, { ownerId: String(ownerId) })
      assert.equal(status, 200)
    },
    received: (count) => waitUntil(`${count} emails`, () => mail.messages.length >= count),
  }
}

test('the new owner gets an email with a link', async () => {
  const { mail, company, rep, give, received } = await setUp()
  await db.collection('organizations').updateOne(
    { _id: company.organizationId }, { $set: { name: 'A<b> Co' } }
  )
  const contact = await company.create('/api/contacts', { firstName: 'Zoe', lastName: '<i>Last</i>' })
  await give('contacts', contact.id, rep.userId)
  await received(1)
  const stage = (await company.api('GET', '/api/pipeline')).body[0]
  const deal = await company.create('/api/deals', {
    title: 'Big one', value: 1, currency: 'EUR', pipelineId: stage.id, stage: stage.stages[0].id,
  })
  await give('deals', deal.id, rep.userId)
  await received(2)
  const lead = await company.create('/api/leads', { name: 'Lee', source: 'other' })
  await give('leads', lead.id, rep.userId)
  await received(3)

  assert.deepEqual(mail.recipients(), [rep.email, rep.email, rep.email])
  assert.deepEqual(mail.messages.map(({ subject }) => subject), [
    'New contact: Zoe <i>Last</i>', 'New deal: Big one', 'New lead: Lee',
  ])
  const [first, second, third] = mail.messages
  assert.equal(first.find('/contacts/'), `/contacts/${contact.id}`)
  assert.equal(second.find('/deals/'), `/deals/${deal.id}`)
  assert.equal(third.find('/leads'), '/leads')
  assert.ok(first.content.includes('Ada Admin assigned the contact'))
  assert.ok(first.content.includes('&lt;i&gt;Last&lt;/i&gt;'), 'names are escaped')
  assert.ok(first.content.includes('A&lt;b&gt; Co'))
  assert.ok(!first.content.includes('<img'), 'colleagues are not tracked')
  assert.equal(first.headers['auto-submitted'], 'auto-generated')
  assert.equal(await db.collection('emailmessages').countDocuments({ organizationId: company.organizationId }), 0)
})

test('nobody is told about what they did themselves or already had', async () => {
  const { mail, company, rep, give, received } = await setUp()
  const manager = await addMember(context, company, 'manager')
  const own = await rep.create('/api/contacts', { firstName: 'Own', lastName: 'Contact' })
  await give('contacts', own.id, rep.userId)
  await give('contacts', own.id, manager.userId, manager)
  // The next email is the proof that there was none before
  await give('contacts', own.id, rep.userId, manager)
  await received(1)
  assert.deepEqual(mail.recipients(), [rep.email])
})

test('an automation tells the new owner, but only when the owner changes', async () => {
  const { mail, company, rep, received } = await setUp()
  const workflow = await company.create('/api/workflows', {
    name: 'W', trigger: 'lead_created', conditions: [],
    actions: [{ type: 'assign_owner', config: { ownerId: String(rep.userId) } }],
  })
  const ran = (count) => waitUntil('the automation ran', async () => {
    const runs = await db.collection('workflowexecutions')
      .find({ workflowId: new ObjectId(workflow.id) }).sort({ _id: 1 }).toArray()
    return runs.length >= count && runs
  })
  await rep.create('/api/leads', { name: 'Own', source: 'other' })
  const [run] = await ran(1)
  assert.equal(run.status, 'success')
  assert.match(run.results[0].skipped, /already belongs/)
  await company.create('/api/leads', { name: 'New', source: 'other' })
  await ran(2)
  await received(1)
  assert.deepEqual(mail.messages.map(({ to, subject }) => [to, subject]), [[rep.email, 'New lead: New']])
  assert.ok(mail.messages[0].content.includes('An automation assigned the lead'))
})

test('taking over from a removed member gives one email with the numbers', async () => {
  const { mail, company, rep, received } = await setUp()
  const [leaver, idle] = [
    await addMember(context, company, 'sales_rep'), await addMember(context, company, 'sales_rep'),
  ]
  for (const lastName of ['A', 'B']) await leaver.create('/api/contacts', { firstName: 'C', lastName })
  await leaver.create('/api/leads', { name: 'L', source: 'other' })
  const remove = async (user) => {
    const path = `/api/settings/members/${user.userId}?transferTo=${rep.userId}`
    assert.equal((await company.api('DELETE', path)).status, 200)
  }
  await remove(idle)
  await remove(leaver)
  await received(1)
  assert.deepEqual(mail.recipients(), [rep.email])
  assert.ok(mail.messages[0].content.includes('You take over: 2 contacts, 1 lead.'))
})

test('a mail server that fails or is missing does not get in the way', async () => {
  const { mail, company, rep, give } = await setUp()
  mail.onRecipient = () => 'reject'
  const contact = await company.create('/api/contacts', { firstName: 'A', lastName: 'B' })
  await give('contacts', contact.id, rep.userId)
  await waitUntil('it was tried', () => mail.attempts[rep.email] === 1)

  const without = await createCompany(context)
  const colleague = await addMember(context, without, 'sales_rep')
  const other = await without.create('/api/contacts', { firstName: 'A', lastName: 'B' })
  await give('contacts', other.id, colleague.userId, without)
  assert.equal((await colleague.api('GET', `/api/contacts/${other.id}`)).status, 200)
})

test('at most 30 emails an hour', async () => {
  const { mail, company, rep, give, received } = await setUp()
  const second = await addMember(context, company, 'sales_rep')
  const { id } = await company.create('/api/contacts', { firstName: 'A', lastName: 'B' })
  for (let i = 0; i < 31; i++) {
    await give('contacts', id, rep.userId)
    await give('contacts', id, company.userId)
  }
  await received(30)
  await give('contacts', id, second.userId)
  await received(31)
  assert.equal(mail.recipients().filter((to) => to === rep.email).length, 30)
  assert.equal(mail.recipients().at(-1), second.email)
})
