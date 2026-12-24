// Runs the end-to-end suites against the production build.
//
//   pnpm build && pnpm test:e2e
//   pnpm test:e2e gdpr          only the files whose name contains "gdpr"

import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { connectToMongo } from './support/db.mjs'
import { RESULTS_DIR, ROOT, STANDALONE_DIR } from './support/paths.mjs'

if (!existsSync(path.join(STANDALONE_DIR, 'server.js'))) {
  console.error('No production build found. Run `pnpm build` first.')
  process.exit(1)
}

try {
  const client = await connectToMongo()
  await client.close()
} catch (error) {
  console.error(`Cannot connect to MongoDB: ${error.message}`)
  console.error('Start it, or point TEST_MONGODB_URI at one. See tests/e2e/README.md.')
  process.exit(1)
}

// The standalone server does not include static files; the Dockerfile copies them too.
cpSync(path.join(ROOT, '.next/static'), path.join(STANDALONE_DIR, '.next/static'), {
  recursive: true,
})

rmSync(RESULTS_DIR, { recursive: true, force: true })
mkdirSync(RESULTS_DIR, { recursive: true })

const filter = process.argv[2] ?? ''
const directory = path.join(ROOT, 'tests/e2e')
const files = readdirSync(directory)
  .filter((name) => name.endsWith('.test.mjs') && name.includes(filter))
  .map((name) => path.join(directory, name))

if (files.length === 0) {
  console.error(`No test file matches "${filter}".`)
  process.exit(1)
}

// Every file runs an app server and most run a browser, so not all at once.
const runner = spawn(
  process.execPath,
  ['--test', '--test-concurrency=3', '--test-timeout=180000', '--test-reporter=spec', ...files],
  { stdio: 'inherit' }
)
runner.on('exit', (code) => process.exit(code ?? 1))
