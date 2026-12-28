// The app in a real browser.

import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { startApp } from './support/app.mjs'
import { login, openBrowser } from './support/browser.mjs'
import { createCompany } from './support/company.mjs'
import { createDatabase } from './support/db.mjs'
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

async function firstPipeline(company) {
  const { body } = await company.api('GET', '/api/pipeline')
  return (body.items ?? body)[0]
}

describe('with some data', () => {
  let company, browser, page
  const paths = {}

  before(async () => {
    company = await createCompany(context)
    const pipeline = await firstPipeline(company)
    const contact = await company.create('/api/contacts', { firstName: 'Anna', lastName: 'Test' })
    const deal = await company.create('/api/deals', {
      title: 'Deal', value: 500, currency: 'EUR', contactId: contact.id,
      stage: pipeline.stages[0].id, pipelineId: pipeline.id,
    })
    await company.api('PUT', `/api/deals/${deal.id}`, { status: 'won' })
    const campaign = await company.createCampaign()
    const form = await company.create('/api/web-forms', {
      name: 'Form',
      fields: [{ id: '1', name: 'name', label: 'Name', type: 'text', required: true, order: 0, mapTo: 'name' }],
    })
    const workflow = await company.create('/api/workflows', {
      name: 'Workflow', trigger: 'deal_created', conditions: [], active: false,
      actions: [{ type: 'add_tag', config: { tag: 'x' } }],
    })
    Object.assign(paths, {
      contact: `/contacts/${contact.id}`,
      deal: `/deals/${deal.id}`,
      campaign: `/campaigns/${campaign.id}`,
      form: `/web-forms/${form.id}`,
      workflow: `/workflows/${workflow.id}`,
    })
    browser = await openBrowser()
    page = browser.page
    await login(page, company)
  })
  after(() => browser?.close())

  for (const name of [
    '/dashboard', '/pipeline', '/contacts', 'contact', '/deals', 'deal', '/leads', '/activities',
    '/campaigns', 'campaign', '/web-forms', 'form', '/web-forms/new', '/workflows', 'workflow',
    '/email', '/reports', '/settings',
  ]) {
    test(`${name} opens without errors`, async () => {
      const path = paths[name] ?? name
      browser.problems.length = 0
      await page.goto(app.url + path)
      await page.waitForLoadState('networkidle')
      assert.equal(new URL(page.url()).pathname, path)
      assert.ok((await page.locator('main').innerText()).length > 20, 'the page has content')
      assert.deepEqual(browser.problems, [])
    })
  }

  test('the reports page draws its chart', async () => {
    await page.goto(`${app.url}/reports`)
    await page.locator('.recharts-bar-rectangle path').first().waitFor()
  })

  test('deals and reports show the name of the stage, not its id', async () => {
    const pipeline = await firstPipeline(company)
    const stage = pipeline.stages[1]
    const deal = await company.create('/api/deals', {
      title: 'Still open', value: 700, currency: 'EUR',
      stage: stage.id, pipelineId: pipeline.id,
    })
    for (const path of ['/deals', `/deals/${deal.id}`, '/reports']) {
      await page.goto(app.url + path)
      const main = page.locator('main')
      await main.getByText(stage.name, { exact: true }).first().waitFor()
      assert.ok(!(await main.innerText()).includes(stage.id), `${path} shows the id`)
    }
  })

  test('the font comes from the app itself', async () => {
    await page.goto(`${app.url}/dashboard`)
    await page.locator('main h1').waitFor()
    const fonts = await page.evaluate(async () => {
      await document.fonts.ready
      return [...document.fonts].filter((font) => font.status === 'loaded').map((font) => font.family)
    })
    assert.ok(fonts.some((family) => family.includes('Inter')), JSON.stringify(fonts))
    const hosts = await page.evaluate(() =>
      performance.getEntriesByType('resource').map((entry) => new URL(entry.name).host)
    )
    assert.deepEqual([...new Set(hosts)], [new URL(app.url).host])
  })

  test('on a phone the menu stays closed until it is opened', async (t) => {
    const size = page.viewportSize()
    t.after(() => page.setViewportSize(size))
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${app.url}/dashboard`)
    await page.locator('main h1').waitFor()
    const link = page.locator('nav').getByRole('link', { name: 'Contacts' })
    assert.equal(await link.isVisible(), false)

    await page.getByRole('button', { name: 'toggle sidebar' }).click()
    await link.click()
    await page.waitForURL('**/contacts')
    await link.waitFor({ state: 'hidden' })
  })

  test('the contact form validates and saves', async () => {
    await page.goto(`${app.url}/contacts`)
    await page.getByRole('button', { name: /(new|add|create) contact/i }).first().click()
    const form = page.locator('form').last()
    await form.locator('button[type=submit]').click()
    await form.locator('.Mui-error').first().waitFor()

    await form.locator('input[name=firstName]').fill('Formy')
    await form.locator('input[name=lastName]').fill('McForm')
    await form.locator('button[type=submit]').click()
    const saved = await waitUntil('the contact is saved', () =>
      db.collection('contacts').findOne({ organizationId: company.organizationId, firstName: 'Formy' })
    )
    assert.equal(saved.currency, 'EUR')
  })
})

test('the server puts all styles in <head>', async () => {
  // Between the elements of the page they cause hydration errors, but only now and then
  const html = await (await fetch(`${app.url}/login`)).text()
  const [head, body] = html.split('<body')
  assert.ok(head.includes('<style data-emotion'))
  assert.ok(!body.includes('<style data-emotion'))
})

test('the pipeline board shows every deal, and a drag is instant and saved', async (t) => {
  const company = await createCompany(context)
  const pipeline = await firstPipeline(company)
  const [from, to] = pipeline.stages
  const { id } = await company.create('/api/deals', {
    title: 'Deal 0', value: 100, currency: 'EUR', stage: from.id, pipelineId: pipeline.id,
  })
  const deals = db.collection('deals')
  // The same creation time for all: the worst case for reading them page by page
  const { _id, ...deal } = await deals.findOne({ title: 'Deal 0', organizationId: company.organizationId })
  assert.equal(String(_id), id)
  await deals.insertMany(Array.from({ length: 230 }, (_, i) => ({ ...deal, title: `Deal ${i + 1}` })))

  const browser = await openBrowser()
  t.after(browser.close)
  const { page } = browser
  await login(page, company)
  await page.goto(`${app.url}/pipeline`)
  const cards = page.locator('[data-rfd-draggable-id]')
  await waitUntil('all cards are shown', async () => (await cards.count()) === 231)

  const column = (n) =>
    page.locator('[data-rfd-droppable-id]').nth(n).locator('[data-rfd-draggable-id]')
  let release
  await page.route('**/api/deals/*/stage', async (route) => {
    await new Promise((resolve) => (release = resolve))
    await route.continue()
  })
  await column(0).first().focus()
  await page.keyboard.press('Space')
  await page.waitForTimeout(500)
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(500)
  await page.keyboard.press('Space')

  await waitUntil('the request was sent', () => release)
  await waitUntil('the card moved', async () => (await column(1).count()) === 1)
  assert.equal(await deals.countDocuments({ organizationId: company.organizationId, stage: to.id }), 0)
  release()
  await waitUntil('the move is saved', () =>
    deals.findOne({ organizationId: company.organizationId, stage: to.id })
  )
  await page.waitForLoadState('networkidle')
  assert.equal(await column(1).count(), 1)
})

test('a lead gets tags and is converted to a deal on the board', async (t) => {
  const company = await createCompany(context)
  const browser = await openBrowser()
  t.after(browser.close)
  const { page } = browser
  await login(page, company)
  await page.goto(`${app.url}/leads`)
  await page.getByRole('button', { name: 'Add Lead' }).click()
  await page.getByLabel('Name', { exact: true }).fill('Lea Lead')
  await page.getByRole('combobox', { name: 'Tags' }).fill('Berlin')
  await page.getByRole('combobox', { name: 'Tags' }).press('Enter')
  await browser.screenshot('lead-form')
  await page.getByRole('button', { name: 'Create Lead' }).click()
  await page.getByRole('gridcell', { name: 'Berlin' }).waitFor()
  await browser.screenshot('leads')

  await page.getByTitle('Convert to Deal').click()
  await page.getByLabel('Deal Value (EUR)').fill('10')
  await page.getByRole('button', { name: 'Convert', exact: true }).click()
  await waitUntil('the lead is converted', () =>
    db.collection('leads').findOne({ organizationId: company.organizationId, status: 'converted' }))
  const contact = await db.collection('contacts').findOne({ organizationId: company.organizationId })
  assert.deepEqual(contact.tags, ['Berlin', 'converted-lead'])

  await page.goto(`${app.url}/pipeline`)
  await page.getByText('Deal - Lea Lead').waitFor()
  assert.deepEqual(browser.problems, [])
})

test('a lead can be edited, without undoing changes made meanwhile', async (t) => {
  const company = await createCompany(context)
  const { id } = await company.create('/api/leads', {
    name: 'Before', email: 'lead@person.example', source: 'referral', tags: ['old'], notes: 'keep',
  })
  const lead = () => db.collection('leads').findOne({ organizationId: company.organizationId })
  const browser = await openBrowser()
  t.after(browser.close)
  const { page } = browser
  const choose = async (label, option) => {
    await page.getByRole('dialog').getByLabel(label).click()
    await page.getByRole('option', { name: option, exact: true }).click()
  }
  const save = async () => {
    await page.getByRole('button', { name: 'Save Changes' }).click()
    await page.getByRole('dialog').waitFor({ state: 'detached' })
  }
  await login(page, company)
  await page.goto(`${app.url}/leads`)

  // Everything can be changed, or emptied
  await page.getByRole('gridcell', { name: 'Before' }).click()
  await page.getByLabel('Name', { exact: true }).fill('')
  await page.getByRole('button', { name: 'Save Changes' }).click()
  await page.getByText('Name is required').waitFor()
  await page.getByLabel('Name', { exact: true }).fill('After')
  await page.getByLabel('Email', { exact: true }).fill('')
  await page.getByRole('combobox', { name: 'Tags' }).press('Backspace')
  await choose('Status', 'Contacted')
  await browser.screenshot('lead-edit')
  await company.api('PUT', `/api/leads/${id}`, { phone: '123' }) // by a colleague
  await save()
  await page.getByRole('gridcell', { name: 'Contacted' }).waitFor()
  assert.partialDeepStrictEqual(await lead(), {
    name: 'After', email: '', tags: [], status: 'contacted', source: 'referral', notes: 'keep', phone: '123',
  })

  // A colleague converts it while it is open
  await page.getByTitle('Edit').click()
  await choose('Status', 'Qualified')
  const pipeline = await firstPipeline(company)
  await company.create(`/api/leads/${id}/convert`, {
    dealTitle: 'D', dealValue: 1, currency: 'EUR', stage: pipeline.stages[0].id, pipelineId: pipeline.id,
  })
  assert.deepEqual(browser.problems, [])
  await page.getByRole('button', { name: 'Save Changes' }).click()
  await page.getByText(/has been converted in the meantime/).waitFor()
  assert.equal((await lead()).status, 'converted')

  // The other details of a converted lead can still be edited
  await page.reload()
  await page.getByTitle('Edit').click()
  await page.getByText('A converted lead keeps its status').waitFor()
  await page.getByLabel('Company', { exact: true }).fill('Acme')
  await save()
  assert.partialDeepStrictEqual(await lead(), { company: 'Acme', status: 'converted' })
})

test('a campaign preview shows contact data as text and runs no scripts', async (t) => {
  const company = await createCompany(context)
  await company.create('/api/contacts', {
    firstName: '<img/src=x/onerror=top.HACKED=1>', lastName: "O'Neil $&",
  })
  const campaign = await company.createCampaign({
    htmlBody: '<h1 id="title">Hi {{firstName}} {{lastName}}</h1><script>top.HACKED=2</script>',
    textBody: '{{lastName}}',
  })
  const { body } = await company.api('POST', `/api/campaigns/${campaign.id}/preview`)
  assert.ok(body.htmlBody.includes('&lt;img/src'))
  assert.ok(body.htmlBody.includes('O&#39;Neil $&amp;'))
  assert.ok(body.textBody.startsWith("O'Neil $&\n"))

  const browser = await openBrowser()
  t.after(browser.close)
  const { page } = browser
  await login(page, company)
  await page.goto(`${app.url}/campaigns/${campaign.id}`)
  await page.getByRole('button', { name: 'Preview' }).click()
  const title = page.frameLocator('iframe[title="Campaign preview"]').locator('#title')
  await title.waitFor()
  await page.waitForTimeout(500)
  assert.ok((await title.innerText()).includes('<img/src=x'))
  assert.equal(await page.evaluate(() => window.HACKED), undefined)
})

test('a campaign page shows why sending paused, and follows the progress', async (t) => {
  const mail = await startMailServer({ acceptLogin: false })
  const company = await createCompany(context, { mail, contacts: 4 })
  const campaign = await company.createCampaign()
  await campaign.start()
  await campaign.waitForStatus('paused')

  const browser = await openBrowser()
  t.after(browser.close)
  const { page } = browser
  await login(page, company)
  await page.goto(`${app.url}/campaigns/${campaign.id}`)
  await page.getByText(/bad credentials/).waitFor()
  await browser.screenshot('campaign-paused')

  mail.acceptLogin = true
  mail.delayMs = 1000
  await page.getByRole('button', { name: /resume/i }).first().click()
  const confirm = page.getByRole('dialog').getByRole('button', { name: /resume|send|confirm/i })
  if (await confirm.count()) await confirm.last().click()
  await page.locator('.MuiChip-label', { hasText: /^sent$/i }).first().waitFor()
  await browser.screenshot('campaign-sent')
  assert.equal(await page.getByText(/bad credentials/).count(), 0)
  assert.equal(await page.getByRole('button', { name: /^pause$/i }).count(), 0)
  assert.deepEqual(browser.problems, [])
})
