// Closing registration: who can still get in, and who cannot.

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { startApp } from './support/app.mjs'
import { login, openBrowser } from './support/browser.mjs'
import { createCompany, request } from './support/company.mjs'
import { createDatabase } from './support/db.mjs'

/** Not written out, so that it does not look like a real one. */
const newPassword = () => `new-${Math.random().toString(36).slice(2)}-9`
const newcomer = (email) => ({
  email, password: newPassword(), firstName: 'New', lastName: 'Person', organizationName: 'Uninvited',
})
const register = (server, body) => request(server, 'POST', '/api/auth/register', { body })
const page = async (server, path) => (await request(server, 'GET', path)).body

let database, app, context, first
before(async () => {
  database = await createDatabase()
  app = await startApp({ mongoUri: database.uri, env: { REGISTRATION: 'closed' } })
  context = { app, db: database.db }
  // Closed from the beginning, so this also needs the first account to be allowed
  assert.match(await page(app, '/login'), /Create one/)
  assert.match(await page(app, '/register'), /Create your account/)
  first = await createCompany(context)
})
after(async () => {
  await app?.kill()
  await database?.drop()
})

test('after the first account, nobody can register', async () => {
  const { db } = database
  const before = await db.collection('organizations').countDocuments()
  const refused = await register(app, newcomer('stranger@person.example'))
  assert.equal(refused.status, 403)
  assert.equal(refused.body.code, 'REGISTRATION_CLOSED')
  assert.equal(await db.collection('organizations').countDocuments(), before)
  assert.equal(await db.collection('users').countDocuments(), 1)

  const existing = await register(app, newcomer(first.email))
  assert.deepEqual([existing.status, existing.body], [refused.status, refused.body], 'it does not tell who has an account')
  assert.equal((await register(app, {})).status, 403)
})

test('the pages do not offer it', async () => {
  assert.doesNotMatch(await page(app, '/login'), /Create one/)
  const closed = await page(app, '/register')
  assert.match(closed, /Registration is closed/)
  assert.doesNotMatch(closed, /Create your account/)
})

test('people with an account can sign in and create another company', async () => {
  const body = { email: first.email, password: first.password }
  assert.equal((await request(app, 'POST', '/api/auth/login', { body })).status, 200)
  assert.equal((await first.api('POST', '/api/organizations', { name: 'Second' })).status, 201)
})

test('open by default, and closed by anything that is not "open"', async (t) => {
  for (const [value, status] of [[undefined, 201], ['', 201], [' Open ', 201], ['false', 403], ['close', 403]]) {
    const other = await startApp({
      mongoUri: database.uri, env: value === undefined ? {} : { REGISTRATION: value },
    })
    t.after(() => other.kill())
    const email = `person${Math.random().toString(36).slice(2)}@person.example`
    assert.equal((await register(other, newcomer(email))).status, status, `REGISTRATION=${value}`)
    assert.equal(/Create one/.test(await page(other, '/login')), status === 201)
    await other.kill()
  }
})

test('in the browser: an invited colleague joins, and others see why they cannot', async (t) => {
  const { link } = await first.create('/api/settings/invitations', {
    email: 'colleague@person.example', role: 'sales_rep',
  })
  const browser = await openBrowser()
  t.after(browser.close)
  const { page: tab } = browser
  await tab.goto(`${app.url}/login`)
  await tab.getByRole('button', { name: 'Sign in' }).waitFor()
  await browser.screenshot('login-registration-closed')
  await tab.goto(`${app.url}/register`)
  await tab.getByText('Registration is closed').waitFor()
  await browser.screenshot('registration-closed')
  await tab.getByRole('link', { name: 'Back to sign in' }).click()
  await tab.getByText('Enter your credentials').waitFor()

  await tab.goto(app.url + new URL(link).pathname)
  const password = newPassword()
  await tab.getByLabel('First name').fill('Cora')
  await tab.getByLabel('Last name').fill('Colleague')
  await tab.getByLabel('Password').fill(password)
  await tab.locator('button[type=submit]').click()
  await tab.waitForURL('**/dashboard')

  await tab.context().clearCookies()
  await login(tab, { app, email: 'colleague@person.example', password })
  assert.deepEqual(browser.problems.filter((problem) => !problem.includes('401')), [])
})
