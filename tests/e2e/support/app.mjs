import { spawn } from 'node:child_process'
import { openSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { RESULTS_DIR, STANDALONE_DIR } from './paths.mjs'
import { waitUntil } from './wait.mjs'

const running = new Set()
process.on('exit', () => running.forEach((child) => child.kill('SIGKILL')))

export function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

/** Starts the production server, the same way the Docker image does. */
export async function startApp({ mongoUri, env = {} }) {
  const port = await getFreePort()
  const app = {
    // Not 127.0.0.1: browsers accept the Secure session cookie over http only for localhost
    url: `http://localhost:${port}`,
    process: null,

    async start() {
      const log = openSync(path.join(RESULTS_DIR, `app-${port}.log`), 'a')
      const child = spawn(process.execPath, ['server.js'], {
        cwd: STANDALONE_DIR,
        stdio: ['ignore', log, log],
        env: {
          PATH: process.env.PATH,
          NODE_ENV: 'production',
          HOSTNAME: '127.0.0.1',
          PORT: String(port),
          MONGODB_URI: mongoUri,
          NEXT_PUBLIC_APP_URL: 'https://crm.example.test',
          JWT_SECRET: 'e2e_jwt_secret_with_at_least_32_characters',
          JWT_REFRESH_SECRET: 'e2e_refresh_secret_with_at_least_32_chars',
          ENCRYPTION_KEY: 'e2e_encryption_key_32_characters',
          ...env,
        },
      })
      running.add(child)
      child.on('exit', () => running.delete(child))
      app.process = child

      await waitUntil('the app answers', () => {
        if (child.exitCode !== null) {
          throw new Error(`The app exited with code ${child.exitCode}. See test-results/app-${port}.log`)
        }
        return fetch(`${app.url}/login`).then((response) => response.ok, () => false)
      })
    },

    /** SIGKILL: no chance to clean up, like a crash or a power cut. */
    kill() {
      const child = app.process
      return new Promise((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) return resolve()
        child.on('exit', resolve)
        child.kill('SIGKILL')
      })
    },
  }

  await app.start()
  return app
}
