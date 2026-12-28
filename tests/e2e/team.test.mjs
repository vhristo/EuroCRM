// Inviting colleagues, changing roles and removing people.

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { startApp } from './support/app.mjs'
import { login, openBrowser } from './support/browser.mjs'
import { addMember, createCompany, request } from './support/company.mjs'
import { createDatabase, ObjectId } from './support/db.mjs'
import { startMailServer } from './support/smtp.mjs'

let database, db, app, mail, context
before(async () => {
  database = await createDatabase()
  db = database.db
  app = await startApp({ mongoUri: database.uri })
  mail = await startMailServer()
  context = { app, db }
})
after(async () => {
  await app?.kill()
  await mail?.close()
  await database?.drop()
})

let people = 0
const newAddress = () => `person${++people}@team.example`
const tokenIn = (link) => link.split('/invite/')[1]
const open = (token) => request(app, 'GET', `/api/public/invitations/${token}`)
const accept = (token, body) => request(app, 'POST', `/api/public/invitations/${token}`, { body })
const account = (company) => ({ firstName: 'Nora', lastName: 'New', password: company.password })

async function invite(company, email, role = 'sales_rep') {
  const created = await company.create('/api/settings/invitations', { email, role })
  return { ...created, token: tokenIn(created.link) }
}
const membersOf = async (company) => (await company.api('GET', '/api/settings/members')).body.items
const invitationsOf = async (company) => (await company.api('GET', '/api/settings/invitations')).body.items
const as = (token) => (method, path, body) => request(app, method, path, { token, body })

describe('joining', () => {
  test('somebody new gets an account in the company, and only there', async () => {
    const company = await createCompany(context, { mail })
    const email = newAddress()
    const { token, emailed, invitation } = await invite(company, email.toUpperCase())
    assert.equal(emailed, true)
    assert.equal(invitation.email, email)

    const message = mail.to(email)
    assert.equal(message.find('/invite/'), `/invite/${token}`, 'the untouched link is in the email')
    assert.ok(!message.content.includes('/api/email/track'), 'the email is not tracked')
    assert.equal(await db.collection('invitations').countDocuments({ tokenHash: token }), 0)

    const preview = await open(token)
    assert.equal(preview.status, 200)
    assert.deepEqual(
      { role: preview.body.role, email: preview.body.email, hasAccount: preview.body.hasAccount },
      { role: 'sales_rep', email, hasAccount: false }
    )

    const joined = await accept(token, account(company))
    assert.equal(joined.status, 201, JSON.stringify(joined.body))
    assert.equal(joined.body.user.role, 'sales_rep')
    assert.deepEqual(joined.body.organizations.map(({ id }) => id), [String(company.organizationId)])
    assert.ok(joined.headers.getSetCookie().some((cookie) => cookie.startsWith('refreshToken=')))

    const signedIn = await request(app, 'POST', '/api/auth/login', {
      body: { email, password: company.password },
    })
    assert.equal(signedIn.body.user.organizationId, String(company.organizationId))
    assert.deepEqual((await membersOf(company)).map(({ role }) => role), ['admin', 'sales_rep'])
    assert.deepEqual(await invitationsOf(company), [])
  })

  test('somebody with an account needs its password and keeps their own company', async () => {
    const company = await createCompany(context)
    const other = await createCompany(context)
    const { token, emailed } = await invite(company, other.email, 'manager')
    assert.equal(emailed, false, 'there is no mail server')
    assert.equal((await open(token)).body.hasAccount, true)

    assert.equal((await accept(token, { password: 'wrong' })).status, 401)
    assert.equal((await accept(token, {})).status, 400)
    const joined = await accept(token, { password: other.password })
    assert.equal(joined.status, 201, JSON.stringify(joined.body))
    assert.equal(joined.body.user.role, 'manager')
    assert.deepEqual(
      joined.body.organizations.map(({ id, role }) => [id, role]),
      [[String(other.organizationId), 'admin'], [String(company.organizationId), 'manager']]
    )
  })

  test('an account from before memberships keeps its own company too', async () => {
    const company = await createCompany(context)
    const other = await createCompany(context)
    await db.collection('memberships').deleteMany({ userId: other.userId })
    await db.collection('users').updateOne(
      { _id: other.userId },
      { $unset: { membershipsBackfilledAt: '', lastOrganizationId: '' } }
    )
    const { token } = await invite(company, other.email)
    const joined = await accept(token, { password: other.password })
    assert.equal(joined.body.organizations?.length, 2, JSON.stringify(joined.body))
  })

  test('a link works once, even when it is used twice at the same time', async () => {
    const company = await createCompany(context)
    const { token } = await invite(company, newAddress())
    const answers = await Promise.all([1, 2, 3].map(() => accept(token, account(company))))
    assert.deepEqual(answers.map(({ status }) => status).filter((status) => status === 201).length, 1)
    assert.ok(answers.every(({ status }) => [201, 401, 404].includes(status)), JSON.stringify(answers))
    assert.equal((await accept(token, account(company))).status, 404)
    assert.equal((await membersOf(company)).length, 2)
  })

  test('replaced, withdrawn, expired and made-up links do not work', async () => {
    const company = await createCompany(context)
    const email = newAddress()
    const first = await invite(company, email)
    const second = await invite(company, email, 'manager')
    assert.equal((await invitationsOf(company)).length, 1)
    assert.equal((await open(first.token)).status, 404, 'replaced')
    assert.equal((await open(second.token)).body.role, 'manager')

    await company.api('DELETE', `/api/settings/invitations/${second.invitation.id}`)
    assert.equal((await accept(second.token, account(company))).status, 404, 'withdrawn')

    const third = await invite(company, email)
    await db.collection('invitations').updateOne(
      { _id: new ObjectId(third.invitation.id) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } }
    )
    assert.equal((await open(third.token)).status, 404, 'expired')
    assert.equal((await accept(third.token, account(company))).status, 404, 'expired')
    assert.equal((await open('made-up')).status, 404)
    assert.equal((await membersOf(company)).length, 1)
  })

  test('a mail server that refuses the email does not lose the invitation', async () => {
    const company = await createCompany(context, { mail })
    const email = newAddress()
    const accepts = mail.onRecipient
    mail.onRecipient = (to) => (to === email ? 'reject' : 'accept')
    try {
      const { emailed, token } = await invite(company, email)
      assert.equal(emailed, false)
      assert.equal((await open(token)).status, 200)
    } finally {
      mail.onRecipient = accepts
    }
  })

  test('bad input is refused', async () => {
    const company = await createCompany(context)
    const send = (body) => company.api('POST', '/api/settings/invitations', body)
    assert.equal((await send({ email: 'nope', role: 'manager' })).status, 400)
    assert.equal((await send({ email: newAddress(), role: 'owner' })).status, 400)
    assert.equal((await send({ email: company.email, role: 'manager' })).status, 409)
    const { token } = await invite(company, newAddress())
    assert.equal((await accept(token, { ...account(company), password: 'short' })).status, 400)
    assert.equal((await accept(token, { password: company.password })).status, 400)
    assert.equal((await open(token)).status, 200, 'a failed attempt does not use up the link')
  })
})

describe('managing the team', () => {
  test('only admins can change it, and sales reps cannot see it', async () => {
    const company = await createCompany(context)
    const manager = await addMember(context, company, 'manager')
    const rep = await addMember(context, company, 'sales_rep')
    const { invitation } = await invite(company, newAddress())

    assert.equal((await membersOf(manager)).length, 3)
    assert.equal((await invitationsOf(manager)).length, 1)
    for (const path of ['/api/settings/members', '/api/settings/invitations']) {
      assert.equal((await rep.api('GET', path)).status, 403)
    }
    for (const user of [manager, rep]) {
      for (const [method, path, body] of [
        ['POST', '/api/settings/invitations', { email: newAddress(), role: 'admin' }],
        ['DELETE', `/api/settings/invitations/${invitation.id}`],
        ['PUT', `/api/settings/members/${user.userId}`, { role: 'admin' }],
        ['DELETE', `/api/settings/members/${company.userId}?transferTo=${user.userId}`],
      ]) {
        assert.equal((await user.api(method, path, body)).status, 403, `${method} ${path}`)
      }
    }
    assert.deepEqual((await membersOf(company)).map(({ role }) => role).sort(), ['admin', 'manager', 'sales_rep'])
  })

  test('an admin cannot touch another company or themselves', async () => {
    const company = await createCompany(context)
    const other = await createCompany(context)
    const { invitation } = await invite(other, newAddress())
    const { userId } = other
    const paths = [
      ['PUT', `/api/settings/members/${userId}`, { role: 'sales_rep' }, 404],
      ['DELETE', `/api/settings/members/${userId}?transferTo=${company.userId}`, undefined, 404],
      ['DELETE', `/api/settings/invitations/${invitation.id}`, undefined, 404],
      ['PUT', '/api/settings/members/nonsense', { role: 'manager' }, 404],
      ['PUT', `/api/settings/members/${company.userId}`, { role: 'sales_rep' }, 400],
      ['DELETE', `/api/settings/members/${company.userId}?transferTo=${userId}`, undefined, 400],
    ]
    for (const [method, path, body, status] of paths) {
      assert.equal((await company.api(method, path, body)).status, status, `${method} ${path}`)
    }
    assert.deepEqual((await membersOf(other)).map(({ role }) => role), ['admin'])
    assert.equal((await invitationsOf(other)).length, 1)
  })

  test('a new role applies from the next sign-in', async () => {
    const company = await createCompany(context)
    const user = await addMember(context, company, 'sales_rep')
    const changed = await company.api('PUT', `/api/settings/members/${user.userId}`, { role: 'manager' })
    assert.equal(changed.status, 200)
    const { body } = await request(app, 'POST', '/api/auth/login', { body: user })
    assert.equal(body.user.role, 'manager')
    assert.equal((await as(body.accessToken)('GET', '/api/settings/members')).status, 200)
  })

  test('removing somebody hands over their records and ends their access', async () => {
    const company = await createCompany(context)
    const leaver = await addMember(context, company, 'sales_rep')
    const heir = await addMember(context, company, 'sales_rep')
    const contact = await leaver.create('/api/contacts', { firstName: 'Kept', lastName: 'Contact' })
    await leaver.create('/api/leads', { name: 'Kept', source: 'referral' })
    await leaver.create('/api/activities', { type: 'call', subject: 'Kept', contactId: contact.id })
    const stage = (await leaver.api('GET', '/api/pipeline')).body[0]
    await leaver.create('/api/deals', {
      title: 'Kept', value: 1, currency: 'EUR', pipelineId: stage.id, stage: stage.stages[0].id,
    })
    const path = `/api/settings/members/${leaver.userId}`

    const stranger = await createCompany(context)
    for (const query of ['', `?transferTo=${stranger.userId}`, `?transferTo=${leaver.userId}`]) {
      assert.equal((await company.api('DELETE', path + query)).status, 400, query)
    }
    assert.equal((await company.api('DELETE', `${path}?transferTo=${heir.userId}`)).status, 200)

    for (const kind of ['contacts', 'deals', 'leads', 'activities']) {
      assert.equal((await heir.api('GET', `/api/${kind}`)).body.total, 1, kind)
    }
    assert.equal((await request(app, 'POST', '/api/auth/login', { body: leaver })).status, 403)
    assert.equal((await membersOf(company)).length, 2)
  })

  test('whoever takes over the records takes the place in automations too', async () => {
    const company = await createCompany(context)
    const leaver = await addMember(context, company, 'sales_rep')
    const heir = await addMember(context, company, 'sales_rep')
    const [admin, from, to] = [company, leaver, heir].map(({ userId }) => String(userId))
    const workflow = (first, second) => ({
      name: 'W', trigger: 'lead_created', active: true,
      conditions: [
        { field: 'ownerId', operator: 'equals', value: first },
        { field: 'ownerId', operator: 'not_equals', value: second },
        { field: 'name', operator: 'not_equals', value: from },
      ],
      actions: [
        { type: 'add_tag', config: { tag: from } },
        { type: 'assign_owner', config: { ownerId: first } },
        { type: 'create_activity', config: { type: 'call', subject: 'S', ownerId: first } },
        { type: 'assign_owner', config: { ownerId: second } },
      ],
    })
    const { id } = await company.create('/api/workflows', workflow(from, admin))
    const untouched = await company.create('/api/workflows', workflow(admin, admin))

    // The same person can be in two companies
    const other = await createCompany(context)
    await context.db.collection('memberships').insertOne({
      userId: leaver.userId, organizationId: other.organizationId, role: 'sales_rep',
    })
    const elsewhere = await other.create('/api/workflows', workflow(from, String(other.userId)))

    const removed = await company.api(
      'DELETE', `/api/settings/members/${from}?transferTo=${to}`
    )
    assert.equal(removed.status, 200)
    const load = async ({ api }, workflowId) => {
      const { conditions, actions } = (await api('GET', `/api/workflows/${workflowId}`)).body
      return { conditions, actions }
    }
    const expected = ({ conditions, actions }) => ({ conditions, actions })
    assert.deepEqual(await load(company, id), expected(workflow(to, admin)))
    assert.deepEqual(await load(company, untouched.id), expected(workflow(admin, admin)))
    assert.deepEqual(
      await load(other, elsewhere.id), expected(workflow(from, String(other.userId)))
    )
  })

  test('an admin who was removed cannot use their old token to come back', async () => {
    const company = await createCompany(context)
    const second = await addMember(context, company, 'admin')
    const path = `/api/settings/members/${second.userId}?transferTo=${company.userId}`
    assert.equal((await company.api('DELETE', path)).status, 200)
    const attempt = await second.api('POST', '/api/settings/invitations', {
      email: second.email, role: 'admin',
    })
    assert.equal(attempt.status, 403)
    const revenge = await second.api('PUT', `/api/settings/members/${company.userId}`, { role: 'sales_rep' })
    assert.equal(revenge.status, 403)
  })
})

test('inviting, joining and removing in the browser', async () => {
  const company = await createCompany(context)
  const email = newAddress()
  const [admin, guest] = await Promise.all([openBrowser(), openBrowser()])
  try {
    const { page } = admin
    await login(page, company)
    await page.goto(`${app.url}/settings`)
    await page.getByRole('tab', { name: 'Team' }).click()
    await page.getByRole('button', { name: 'Invite', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Email').fill(email)
    await dialog.getByRole('button', { name: 'Invite', exact: true }).click()
    await dialog.getByText('No email was sent').waitFor()
    const link = await dialog.getByLabel('Invitation link').inputValue()
    await page.waitForTimeout(300) // the dialog fades in
    await admin.screenshot('team-invited')
    await dialog.getByRole('button', { name: 'Done' }).click()
    await page.getByText(email).waitFor()

    // The app does not know the port of the test server
    await guest.page.goto(`${app.url}/invite/${tokenIn(link)}`)
    await guest.page.getByLabel('First name').fill('Nora')
    await guest.page.getByLabel('Last name').fill('New')
    await guest.page.getByLabel('Password').fill(company.password)
    await guest.screenshot('team-join')
    await guest.page.getByRole('button', { name: /^Join/ }).click()
    await guest.page.waitForURL('**/dashboard')
    await guest.page.goto(`${app.url}/settings`)
    await guest.page.getByText('You are a sales rep').waitFor()
    assert.equal(await guest.page.getByRole('tab', { name: 'Team' }).count(), 0)
    assert.deepEqual(guest.problems, [])

    await guest.page.goto(`${app.url}/invite/${tokenIn(link)}`)
    await guest.page.getByText('no longer valid').waitFor()

    await page.reload()
    await page.getByRole('tab', { name: 'Team' }).click()
    await page.getByText('Nora New').waitFor()
    await page.getByRole('combobox', { name: 'Role of Nora New' }).click()
    await page.getByRole('option', { name: 'Manager' }).click()
    await page.getByText('Nora New has a new role.').waitFor()
    await admin.screenshot('team')
    await page.getByRole('button', { name: 'Remove Nora New' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click()
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    await page.getByText('Nora New', { exact: true }).waitFor({ state: 'detached' })
    assert.deepEqual(admin.problems, [])
  } finally {
    await Promise.all([admin.close(), guest.close()])
  }
})
