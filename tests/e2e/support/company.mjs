import assert from 'node:assert/strict'
import { ObjectId } from './db.mjs'
import { sleep, waitUntil } from './wait.mjs'

let counter = 0
const PASSWORD = 'Passw0rd!x'

/** Sends a request and returns `{ status, body, headers }`. Never throws on an error status. */
export async function request(app, method, path, { token, apiKey, body, headers } = {}) {
  const response = await fetch(app.url + path, {
    method,
    redirect: 'manual',
    headers: {
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...(token && { authorization: `Bearer ${token}` }),
      ...(apiKey && { 'x-api-key': apiKey }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let parsed = text
  try {
    parsed = JSON.parse(text)
  } catch {
    // Not every endpoint returns JSON
  }
  return { status: response.status, body: parsed, headers: response.headers }
}

/** Registers a company with one admin. Contacts get the addresses `p0@…`, `p1@…` and so on. */
export async function createCompany({ app, db }, { mail, contacts = 0 } = {}) {
  const number = ++counter
  const email = `admin${number}@company${number}.example`
  const registered = await request(app, 'POST', '/api/auth/register', {
    body: {
      email,
      password: PASSWORD,
      firstName: 'Ada',
      lastName: 'Admin',
      organizationName: `Company ${number}`,
    },
  })
  assert.equal(registered.status, 201, JSON.stringify(registered.body))
  const { accessToken: token, user } = registered.body

  const company = {
    app,
    email,
    password: PASSWORD,
    token,
    userId: new ObjectId(user.id),
    organizationId: new ObjectId(user.organizationId),
    address: (i) => `p${i}@company${number}.example`,

    api: (method, path, body) => request(app, method, path, { token, body }),

    /** Like `api`, for setup steps that must work. Returns the response body. */
    async create(path, body) {
      const response = await company.api('POST', path, body)
      assert.ok(response.status < 300, `POST ${path}: ${JSON.stringify(response.body)}`)
      return response.body
    },

    contact: (address) =>
      db.collection('contacts').findOne({
        organizationId: company.organizationId,
        email: address,
      }),

    /** Written straight to the database, because the API creates one at a time. */
    addContacts: (list) =>
      db.collection('contacts').insertMany(
        list.map((fields) => ({
          organizationId: company.organizationId,
          ownerId: company.userId,
          firstName: 'First',
          lastName: 'Last',
          currency: 'EUR',
          tags: [],
          customFields: {},
          createdAt: new Date(),
          updatedAt: new Date(),
          ...fields,
        }))
      ),

    async useMailServer(port) {
      const response = await company.api('PUT', '/api/settings/email-config', {
        host: '127.0.0.1',
        port,
        secure: false,
        username: 'user',
        password: 'password',
        fromName: 'Acme, Inc.',
        fromEmail: 'sales@acme.example',
      })
      assert.ok(response.status < 300, JSON.stringify(response.body))
    },

    async createCampaign(fields = {}) {
      const { id } = await company.create('/api/campaigns', {
        name: 'Newsletter',
        subject: 'Hello {{firstName}}',
        htmlBody: '<p>Hi {{firstName}}</p>',
        recipientFilter: {},
        ...fields,
      })
      return campaignHandle(company, db, id)
    },
  }

  if (mail) await company.useMailServer(mail.port)
  if (contacts > 0) {
    await company.addContacts(
      Array.from({ length: contacts }, (_, i) => ({
        firstName: `P${i}`,
        email: company.address(i),
      }))
    )
  }
  return company
}

/** Adds a new account with the given role. The app has no invitations yet, so through the database. */
export async function addMember(context, company, role) {
  const { app, db } = context
  const own = await createCompany(context)
  const { organizationId } = company
  await db.collection('memberships').updateOne(
    { userId: own.userId },
    { $set: { organizationId, role } }
  )
  const signedIn = await request(app, 'POST', '/api/auth/login', {
    body: { email: own.email, password: PASSWORD },
  })
  assert.equal(signedIn.body.user?.role, role, JSON.stringify(signedIn.body))
  assert.equal(signedIn.body.user.organizationId, String(organizationId))

  const { accessToken: token } = signedIn.body
  const api = (method, path, body) => request(app, method, path, { token, body })
  return {
    app, email: own.email, password: PASSWORD, userId: own.userId, organizationId, token, api,
    async create(path, body) {
      const response = await api('POST', path, body)
      assert.ok(response.status < 300, `POST ${path}: ${JSON.stringify(response.body)}`)
      return response.body
    },
  }
}

function campaignHandle(company, db, id) {
  const _id = new ObjectId(id)
  const campaigns = db.collection('campaigns')
  const recipients = db.collection('campaignrecipients')

  const campaign = {
    id,
    _id,
    send: () => company.api('POST', `/api/campaigns/${id}/send`),
    pause: () => company.api('POST', `/api/campaigns/${id}/pause`),
    schedule: (date) =>
      company.api('POST', `/api/campaigns/${id}/schedule`, { scheduledAt: date.toISOString() }),
    cancelSchedule: () => company.api('DELETE', `/api/campaigns/${id}/schedule`),
    get: async () => (await company.api('GET', `/api/campaigns/${id}`)).body,
    stored: () => campaigns.findOne({ _id }),
    recipients: () => recipients.find({ campaignId: _id }).toArray(),

    /** Starts sending and fails unless the server accepted it. */
    async start() {
      const response = await campaign.send()
      assert.equal(response.status, 200, JSON.stringify(response.body))
      return response.body
    },

    async waitForStatus(status, timeoutMs) {
      let last
      try {
        return await waitUntil(
          `the campaign is ${status}`,
          async () => {
            last = await campaign.get()
            return last.status === status && last
          },
          timeoutMs
        )
      } catch (error) {
        throw new Error(`${error.message}. It is ${last?.status}: ${last?.lastError ?? 'no error'}`)
      }
    },

    async sendAndFinish() {
      await campaign.start()
      return campaign.waitForStatus('sent')
    },

    /** Until the worker has put the campaign aside to try again later. */
    waitForRetry: () =>
      waitUntil('the campaign waits for a retry', async () => {
        const { status, delivery } = await campaign.stored()
        return status === 'sending' && !delivery.leaseOwner && delivery.nextRunAt > new Date()
      }),

    /** Until no worker is busy with the campaign, for example after pausing. */
    waitForIdle: () =>
      waitUntil('no worker holds the campaign', async () => {
        return !(await campaign.stored()).delivery?.leaseOwner
      }),

    /** Skips the minutes between two attempts. */
    async skipRetryDelay() {
      await recipients.updateMany(
        { campaignId: _id, nextAttemptAt: { $ne: null } },
        { $set: { nextAttemptAt: new Date(0) } }
      )
      await campaigns.updateOne({ _id }, { $unset: { 'delivery.nextRunAt': '' } })
    },
  }
  return campaign
}

/** Opens and clicks are recorded after the response, so give them a moment. */
export async function visit(app, path, headers) {
  const response = await request(app, 'GET', path, { headers })
  await sleep(400)
  return response
}

export function assertUnique(values) {
  const repeated = values.filter((value, i) => values.indexOf(value) !== i)
  assert.deepEqual(repeated, [], 'no duplicates')
}
