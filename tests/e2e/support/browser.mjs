import path from 'node:path'
import { chromium } from 'playwright'
import { RESULTS_DIR } from './paths.mjs'

/** Set PLAYWRIGHT_CHANNEL=chrome to use the installed Chrome instead of Playwright's Chromium. */
export async function openBrowser() {
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined })
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } })
  page.setDefaultTimeout(20_000)

  /** Script errors, console errors and failed requests since the last `clear`. */
  const problems = []
  const note = (problem) => {
    // The app has no favicon, which browsers ask for by themselves
    if (!problem.includes('/favicon.ico')) problems.push(problem)
  }
  page.on('pageerror', (error) => note(`script error: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') note(`console: ${message.text()} ${message.location().url}`)
  })
  page.on('response', (response) => {
    if (response.status() >= 400) note(`${response.status()} ${response.url()}`)
  })

  return {
    page,
    problems,
    close: () => browser.close(),
    screenshot: (name) => page.screenshot({ path: path.join(RESULTS_DIR, `${name}.png`) }),
  }
}

export async function login(page, company) {
  await page.goto(`${company.app.url}/login`)
  await page.getByLabel('Email').fill(company.email)
  await page.getByLabel('Password').first().fill(company.password)
  await page.locator('button[type=submit]').click()
  await page.waitForURL('**/dashboard')
}
