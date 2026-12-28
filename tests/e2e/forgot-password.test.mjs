// Setting a new password with a link from an email.

import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { startApp } from './support/app.mjs'
import { openBrowser } from './support/browser.mjs'
import { createCompany, request } from './support/company.mjs'
import { createDatabase } from './support/db.mjs'
import { startMailServer } from './support/smtp.mjs'
import { sleep, waitUntil } from './support/wait.mjs'

const PATH = '/reset-password/'
/** Not written out, so that it does not look like a real one. */
const newPassword = () => `new-${Math.random().toString(36).slice(2)}-9`

let database, app, context, mail, resets
before(async () => {
  database = await createDatabase()
  mail = await startMailServer()
  app = await startApp({
    mongoUri: database.uri,
    env: {
      SMTP_HOST: '127.0.0.1', SMTP_PORT: String(mail.port), SMTP_FROM: 'EuroCRM <no-reply@crm.example>',
    },
  })
  context = { app, db: database.db }
  resets = database.db.collection('passwordresets')
})
beforeEach(() => {
  mail.clear()
  mail.onRecipient = () => 'accept'
})
after(async () => {
  await app?.kill()
  await database?.drop()
})

const forgot = (email, server = app) =>
  request(server, 'POST', '/api/auth/forgot-password', { body: { email } })
const reset = (token, password) =>
  request(app, 'POST', '/api/auth/reset-password', { body: { token, password } })
const signIn = (email, password) =>
  request(app, 'POST', '/api/auth/login', { body: { email, password } })
const refresh = (cookie) => request(app, 'POST', '/api/auth/refresh', { headers: { cookie } })

async function getToken({ email }) {
  mail.clear()
  assert.equal((await forgot(email)).status, 200)
  await waitUntil('the email arrives', () => mail.to(email))
  return mail.to(email).find(PATH).slice(PATH.length)
}

test('the link sets a new password once and ends every session', async () => {
  const company = await createCompany(context)
  const session = await signIn(company.email, company.password)
  const cookie = session.headers.getSetCookie()[0].split(';')[0]
  const first = await getToken({ email: company.email })
  const second = await getToken({ email: company.email })
  assert.ok(!JSON.stringify(await resets.find().toArray()).includes(second), 'only a hash is stored')
  assert.equal(mail.messages[0].headers.from, 'EuroCRM <no-reply@crm.example>')

  assert.equal((await reset(second, 'short')).status, 400)
  const password = newPassword()
  const answers = await Promise.all([1, 2, 3].map(() => reset(second, password)))
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 404, 404])
  assert.equal((await reset(first, newPassword())).status, 404, 'the older link ends too')

  assert.equal((await refresh(cookie)).status, 401)
  assert.equal((await signIn(company.email, company.password)).status, 401)
  assert.equal((await signIn(company.email, password)).status, 200)
})

test('the answer does not tell whether there is an account', async () => {
  const company = await createCompany(context)
  const known = await forgot(company.email.toUpperCase())
  const unknown = await forgot('nobody@person.example')
  assert.deepEqual([known.status, known.body], [unknown.status, unknown.body])
  await waitUntil('the email arrives', () => mail.to(company.email))
  assert.deepEqual(mail.recipients(), [company.email])
  assert.equal((await forgot('no address')).status, 400)
})

test('old and made-up links do not work', async () => {
  const company = await createCompany(context)
  const token = await getToken(company)
  await resets.updateMany({ userId: company.userId }, { $set: { expiresAt: new Date(Date.now() - 1000) } })
  for (const wrong of [token, 'made-up', `${token}x`]) {
    assert.equal((await reset(wrong, newPassword())).status, 404)
  }
  assert.equal((await reset({ $ne: null }, newPassword())).status, 400)
  assert.equal((await signIn(company.email, company.password)).status, 200)
})

test('changing the password in the settings makes the link invalid', async () => {
  const company = await createCompany(context)
  const token = await getToken(company)
  const changed = await company.api('PUT', '/api/settings/profile', {
    currentPassword: company.password, newPassword: newPassword(),
  })
  assert.equal(changed.status, 200)
  assert.equal((await reset(token, newPassword())).status, 404)
})

test('at most three links an hour, and the first keeps working', async () => {
  const company = await createCompany(context)
  const token = await getToken(company)
  await Promise.all(Array.from({ length: 8 }, () => forgot(company.email)))
  // Nothing marks the end of requests that are ignored
  await sleep(1000)
  const count = mail.recipients().filter((to) => to === company.email).length
  assert.ok(count <= 3, `${count} emails`)
  assert.equal((await reset(token, newPassword())).status, 200)
})

test('an email that could not be sent does not count', async () => {
  const company = await createCompany(context)
  mail.onRecipient = () => 'reject'
  for (let tries = 1; tries <= 4; tries++) {
    assert.equal((await forgot(company.email)).status, 200)
    await waitUntil('it was tried', () => mail.attempts[company.email] === tries)
  }
  await waitUntil('they are gone', async () => !(await resets.countDocuments({ userId: company.userId })))
  mail.onRecipient = () => 'accept'
  assert.ok(await getToken(company))
})

test('without a mail server for accounts it is not offered', async (t) => {
  const other = await startApp({ mongoUri: database.uri })
  t.after(() => other.kill())
  assert.equal((await forgot('a@person.example', other)).status, 503)
  assert.equal((await request(other, 'GET', '/forgot-password')).status, 404)
  assert.ok(!(await request(other, 'GET', '/login')).body.includes('Forgot password?'))
  assert.ok((await request(app, 'GET', '/login')).body.includes('Forgot password?'))
})

test('in the browser: from the sign-in page to the new password', async (t) => {
  const company = await createCompany(context)
  const browser = await openBrowser()
  t.after(browser.close)
  const { page } = browser
  await page.goto(`${app.url}/login`)
  await browser.screenshot('login')
  await page.getByRole('link', { name: 'Forgot password?' }).click()
  // The sign-in page has an email field too, and stays until the next page is ready
  await page.getByText('Forgot your password?').waitFor()
  await page.getByLabel('Email').fill(company.email)
  await browser.screenshot('forgot-password')
  await page.getByRole('button', { name: 'Send link' }).click()
  await page.getByText(/we have sent a link/).waitFor()
  await browser.screenshot('forgot-password-sent')
  await waitUntil('the email arrives', () => mail.to(company.email))

  const link = mail.to(company.email).find(PATH)
  const password = newPassword()
  await page.goto(app.url + link)
  await page.getByLabel('New password').fill(password)
  await browser.screenshot('reset-password')
  await page.getByRole('button', { name: 'Save password' }).click()
  await page.getByText('Your password was changed').waitFor()
  await page.getByRole('link', { name: 'Sign in' }).click()
  await page.getByLabel('Email').fill(company.email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL('**/dashboard')
  assert.deepEqual(browser.problems, [])

  await page.goto(app.url + link)
  await page.getByLabel('New password').fill(newPassword())
  await page.getByRole('button', { name: 'Save password' }).click()
  await page.getByText(/already used or is too old/).waitFor()
  await page.getByRole('link', { name: 'Get a new link' }).click()
  await page.getByRole('button', { name: 'Send link' }).waitFor()
})
