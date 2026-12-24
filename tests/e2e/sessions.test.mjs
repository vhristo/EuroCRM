// A password change ends every other session, and keeps the one that made it.

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { startApp } from './support/app.mjs'
import { login, openBrowser } from './support/browser.mjs'
import { createCompany, request } from './support/company.mjs'
import { createDatabase } from './support/db.mjs'

const NEW_PASSWORD = 'N3w-passw0rd'

let database, app, context
before(async () => {
  database = await createDatabase()
  app = await startApp({ mongoUri: database.uri })
  context = { app, db: database.db }
})
after(async () => {
  await app?.kill()
  await database?.drop()
})

const cookieOf = ({ headers }) =>
  headers.getSetCookie().find((cookie) => cookie.startsWith('refreshToken='))?.split(';')[0]

async function signIn({ email }, password) {
  const response = await request(app, 'POST', '/api/auth/login', { body: { email, password } })
  return { status: response.status, cookie: cookieOf(response), token: response.body.accessToken }
}
const refresh = (cookie) =>
  request(app, 'POST', '/api/auth/refresh', { headers: { cookie: cookie ?? '' } })
const changePassword = ({ token }, currentPassword) =>
  request(app, 'PUT', '/api/settings/profile', {
    token,
    body: { currentPassword, newPassword: NEW_PASSWORD },
  })

describe('after a password change', () => {
  let company, own, stolen, changed
  before(async () => {
    company = await createCompany(context)
    own = await signIn(company, company.password)
    stolen = await signIn(company, company.password)
    changed = await changePassword(own, company.password)
    assert.equal(changed.status, 200)
  })

  test('other sessions cannot be refreshed', async () => {
    assert.equal((await refresh(stolen.cookie)).status, 401)
    assert.equal((await refresh(own.cookie)).status, 401, 'the replaced cookie')
  })

  test('an old access token cannot start a new session', async () => {
    const switched = await request(app, 'POST', '/api/auth/switch-org', {
      token: stolen.token,
      body: { organizationId: String(company.organizationId) },
    })
    assert.equal(switched.status, 401)
    const created = await request(app, 'POST', '/api/organizations', {
      token: stolen.token,
      body: { name: 'Back door' },
    })
    assert.equal(created.status, 401)
    assert.equal(await context.db.collection('organizations').countDocuments({ name: 'Back door' }), 0)
  })

  test('this session continues, also when switching companies', async () => {
    const refreshed = await refresh(cookieOf(changed))
    assert.equal(refreshed.status, 200)
    assert.equal(refreshed.body.user.organizationId, String(company.organizationId))
    const switched = await request(app, 'POST', '/api/auth/switch-org', {
      token: refreshed.body.accessToken,
      body: { organizationId: String(company.organizationId) },
    })
    assert.equal(switched.status, 200)
  })

  test('only the new password works', async () => {
    assert.equal((await signIn(company, company.password)).status, 401)
    assert.equal((await signIn(company, NEW_PASSWORD)).status, 200)
  })
})

test('a wrong current password changes nothing', async () => {
  const company = await createCompany(context)
  const session = await signIn(company, company.password)
  assert.equal((await changePassword(session, 'wrong')).status, 400)
  assert.equal((await refresh(session.cookie)).status, 200)
})

test('accounts from before this check stay signed in', async () => {
  const company = await createCompany(context)
  const session = await signIn(company, company.password)
  await context.db
    .collection('users')
    .updateOne({ _id: company.userId }, { $unset: { sessionVersion: '' } })
  const refreshed = await refresh(session.cookie)
  assert.equal(refreshed.status, 200)
  assert.equal((await changePassword({ token: refreshed.body.accessToken }, company.password)).status, 200)
  assert.equal((await refresh(cookieOf(refreshed))).status, 401)
})

test('a sign-in or refresh during the change does not survive it', async () => {
  const company = await createCompany(context)
  const own = await signIn(company, company.password)
  let changing = true
  const cookies = []

  const keepRefreshing = async () => {
    let { cookie } = await signIn(company, company.password)
    while (changing && cookie) {
      cookies.push(cookie)
      cookie = cookieOf(await refresh(cookie))
      if (cookie === 'refreshToken=') return
    }
    if (cookie) cookies.push(cookie)
  }
  const keepSigningIn = async () => {
    while (changing) {
      const { cookie } = await signIn(company, company.password)
      if (cookie) cookies.push(cookie)
    }
  }
  const others = [keepRefreshing(), keepRefreshing(), keepSigningIn(), keepSigningIn()]
  const changed = await changePassword(own, company.password)
  changing = false
  await Promise.all(others)

  assert.equal(changed.status, 200)
  assert.ok(cookies.length > 0)
  for (const cookie of cookies) assert.equal((await refresh(cookie)).status, 401)
})

test('in the browser: this one stays signed in, the other is signed out', async (t) => {
  const company = await createCompany(context)
  const [mine, other] = await Promise.all([openBrowser(), openBrowser()])
  t.after(() => Promise.all([mine.close(), other.close()]))
  await Promise.all([login(mine.page, company), login(other.page, company)])

  await mine.page.goto(`${app.url}/settings`)
  await mine.page.getByRole('tab', { name: 'Profile' }).click()
  await mine.page.getByLabel(/current password/i).fill(company.password)
  await mine.page.getByLabel(/new password/i).fill(NEW_PASSWORD)
  await mine.page.getByRole('button', { name: /change password|update password/i }).click()
  await mine.page.getByText('Password changed.').waitFor()

  await mine.page.goto(`${app.url}/contacts`)
  await mine.page.locator('main').waitFor()
  assert.equal(new URL(mine.page.url()).pathname, '/contacts')

  await other.page.goto(`${app.url}/contacts`)
  await other.page.waitForURL('**/login')
  assert.deepEqual(mine.problems, [])
})
