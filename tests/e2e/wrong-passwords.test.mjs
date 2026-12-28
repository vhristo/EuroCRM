// The limits on guessing passwords, and that they do not lock out the owner.

import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import bcrypt from 'bcryptjs'
import { startApp } from './support/app.mjs'
import { openBrowser } from './support/browser.mjs'
import { createCompany as register, request } from './support/company.mjs'
import { createDatabase } from './support/db.mjs'
import { startMailServer } from './support/smtp.mjs'
import { waitUntil } from './support/wait.mjs'

const PER_VISITOR_AND_ACCOUNT = 10
const PER_VISITOR = 50
const PER_ACCOUNT = 50

/** Not written out, so that it does not look like a real one. */
const madeUp = () => `made-up-${Math.random().toString(36).slice(2)}`

let database, app, context, mail, attempts
before(async () => {
  database = await createDatabase()
  mail = await startMailServer()
  app = await startApp({
    mongoUri: database.uri,
    env: { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(mail.port), SMTP_FROM: 'no-reply@crm.example' },
  })
  context = { app, db: database.db }
  attempts = database.db.collection('passwordattempts')
})
beforeEach(() => attempts.deleteMany({}))
after(async () => {
  await app?.kill()
  await database?.drop()
})

/** With a password that is quick to check, because these tests check hundreds. */
async function createCompany() {
  const company = await register(context)
  const passwordHash = await bcrypt.hash(company.password, 4)
  await database.db.collection('users').updateOne({ _id: company.userId }, { $set: { passwordHash } })
  return company
}

const from = (visitor) => ({ 'x-forwarded-for': visitor })
const signIn = (email, password, visitor = '192.0.2.1') =>
  request(app, 'POST', '/api/auth/login', { body: { email, password }, headers: from(visitor) })
const guess = (email, visitor) => signIn(email, madeUp(), visitor)

/** Sends them all at once and returns how many got each status. */
async function countStatuses(requests) {
  const counts = {}
  for (const { status } of await Promise.all(requests)) counts[status] = (counts[status] ?? 0) + 1
  return counts
}
const times = (count, send) => Array.from({ length: count }, (_, i) => send(i))

test('after ten wrong passwords one has to wait, also with the right one', async () => {
  const company = await createCompany()
  // At once, because the limit must not have gaps for simultaneous attempts
  assert.deepEqual(await countStatuses(times(15, () => guess(company.email))), {
    401: PER_VISITOR_AND_ACCOUNT, 429: 5,
  })
  const blocked = await signIn(company.email.toUpperCase(), company.password)
  assert.equal(blocked.status, 429)
  assert.equal(blocked.body.code, 'TOO_MANY_ATTEMPTS')
  assert.match(blocked.body.error, /Try again in 1[45] minutes/)
  const seconds = Number(blocked.headers.get('retry-after'))
  assert.ok(seconds > 800 && seconds <= 900, `${seconds} seconds`)

  assert.equal((await signIn(company.email, company.password, '192.0.2.2')).status, 200, 'the owner elsewhere')

  // MongoDB may not have deleted it yet when the time is over
  await attempts.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1) } })
  assert.equal((await guess(company.email)).status, 401)
  assert.equal((await signIn(company.email, company.password)).status, 200)
})

test('signing in starts over, and right passwords do not count', async () => {
  const company = await createCompany()
  for (let round = 0; round < 2; round++) {
    await Promise.all(times(PER_VISITOR_AND_ACCOUNT - 1, () => guess(company.email)))
    assert.equal((await signIn(company.email, company.password)).status, 200)
  }
  for (let i = 0; i < PER_VISITOR_AND_ACCOUNT + 2; i++) {
    assert.equal((await signIn(company.email, company.password)).status, 200)
  }
})

test('an address without an account is treated the same', async () => {
  const company = await createCompany()
  for (const email of [company.email, 'nobody@person.example']) {
    const first = await guess(email)
    assert.deepEqual([first.status, first.body], [401, { error: 'Invalid credentials' }])
    assert.deepEqual(await countStatuses(times(12, () => guess(email))), { 401: 9, 429: 3 })
  }
})

test('one visitor cannot try many accounts, not even with one of their own', async () => {
  const company = await createCompany()
  const others = await Promise.all(times(5, () => createCompany()))
  const visitor = '192.0.2.10'
  const statuses = await countStatuses(times(PER_VISITOR - 1, (i) => guess(others[i % 5].email, visitor)))
  assert.deepEqual(statuses, { 401: PER_VISITOR - 1 })
  assert.equal((await signIn(company.email, company.password, visitor)).status, 200)
  assert.equal((await guess('b1@person.example', visitor)).status, 401)
  assert.equal((await guess('b2@person.example', visitor)).status, 429)
  assert.equal((await guess('b2@person.example', '192.0.2.11')).status, 401)
})

test('many visitors cannot guess one password, and one alone cannot lock out the owner', async () => {
  const company = await createCompany()
  await Promise.all(times(PER_ACCOUNT + 10, () => guess(company.email, '192.0.2.20')))
  assert.equal((await signIn(company.email, company.password, '192.0.2.21')).status, 200)

  const statuses = await countStatuses(times(PER_ACCOUNT, (i) => guess(company.email, `198.51.100.${i}`)))
  assert.deepEqual(statuses, { 401: PER_ACCOUNT - PER_VISITOR_AND_ACCOUNT, 429: PER_VISITOR_AND_ACCOUNT })
  assert.equal((await signIn(company.email, company.password, '192.0.2.21')).status, 429)
})

test('visitors cannot pretend to be somebody else', async () => {
  const [c, d, e] = await Promise.all(times(3, () => createCompany()))
  const forged = times(12, (i) => guess(c.email, `203.0.113.${i}, 192.0.2.30`))
  assert.deepEqual(await countStatuses(forged), { 401: 10, 429: 2 })
  // Different ways to write addresses in one IPv6 network, then another network
  const network = ['2001:db8:0:7::1', '2001:DB8::7:0:0:0:2', '2001:0db8:0000:0007:aaaa:bbbb:cccc:dddd']
  const sameNetwork = times(12, (i) => guess(d.email, network[i % 3]))
  assert.deepEqual(await countStatuses(sameNetwork), { 401: 10, 429: 2 })
  assert.equal((await guess(d.email, '2001:db8:0:8::1')).status, 401)
  const sameIPv4 = times(12, (i) => guess(e.email, i % 2 ? '192.0.2.31' : '::ffff:192.0.2.31'))
  assert.deepEqual(await countStatuses(sameIPv4), { 401: 10, 429: 2 })
})

test('changing the password and accepting an invitation have the same limit', async () => {
  const [company, other] = [await createCompany(), await createCompany()]
  const change = (currentPassword) =>
    request(app, 'PUT', '/api/settings/profile', {
      token: company.token, headers: from('192.0.2.40'), body: { currentPassword, newPassword: madeUp() },
    })
  const { link } = await other.create('/api/settings/invitations', { email: company.email, role: 'manager' })
  const token = link.split('/').at(-1)
  const accept = (password) =>
    request(app, 'POST', `/api/public/invitations/${token}`, { headers: from('192.0.2.40'), body: { password } })

  assert.deepEqual(await countStatuses(times(5, () => change(madeUp()))), { 400: 5 })
  assert.deepEqual(await countStatuses(times(5, () => accept(madeUp()))), { 401: 5 })
  assert.equal((await change(company.password)).status, 429)
  assert.equal((await accept(company.password)).status, 429)
  assert.equal((await signIn(company.email, company.password, '192.0.2.40')).status, 429)

  await attempts.deleteMany({})
  assert.equal((await accept(company.password)).status, 201)
  assert.equal((await change(company.password)).status, 200)
})

test('no email or IP address is stored, and MongoDB deletes the numbers', async () => {
  await guess('f@person.example', '192.0.2.50')
  const stored = await attempts.find().toArray()
  assert.equal(stored.length, 3)
  for (const document of stored) {
    assert.deepEqual(Object.keys(document).sort(), ['__v', '_id', 'count', 'expiresAt'].filter((key) => key in document))
    assert.match(document._id, /^[0-9a-f]{64}$/)
  }
  const indexes = await attempts.indexes()
  assert.ok(indexes.some(({ key, expireAfterSeconds }) => key.expiresAt && expireAfterSeconds === 0))
})

test('in the browser: the message, and a new password as the way out', async (t) => {
  const company = await createCompany()
  const browser = await openBrowser()
  t.after(browser.close)
  const { page } = browser
  await page.goto(`${app.url}/login`)
  await page.getByLabel('Email').fill(company.email)
  await page.getByLabel('Password').fill(madeUp())
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByText('Invalid credentials').waitFor()
  // The rest from many visitors, so that the whole account is blocked
  await Promise.all(times(PER_ACCOUNT, (i) => guess(company.email, `198.51.100.${i}`)))
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByText(/Too many wrong passwords. Try again in 1[45] minutes./).waitFor()
  await browser.screenshot('too-many-passwords')

  await request(app, 'POST', '/api/auth/forgot-password', { body: { email: company.email } })
  await waitUntil('the email arrives', () => mail.to(company.email))
  const password = madeUp()
  await page.goto(app.url + mail.to(company.email).find('/reset-password/'))
  await page.getByLabel('New password').fill(password)
  await page.getByRole('button', { name: 'Save password' }).click()
  await page.getByRole('link', { name: 'Sign in' }).click()
  await page.getByLabel('Email').fill(company.email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL('**/dashboard')

  // In the settings, with the same browser
  await page.goto(`${app.url}/settings`)
  await page.getByRole('tab', { name: 'Profile' }).click()
  await page.getByLabel('Current Password').fill(madeUp())
  await page.getByLabel('New Password').fill(madeUp())
  await page.getByRole('button', { name: 'Update Password' }).click()
  await page.getByText('Current password is incorrect').waitFor()
})
