import net from 'node:net'
import { sleep } from './wait.mjs'

/**
 * A mail server that can be told to misbehave.
 *
 * `onRecipient(address, attempt)` decides what happens to an email:
 *   accept           deliver it
 *   defer            refuse for now (451)
 *   reject           refuse for good (550)
 *   drop-at-rcpt     close the connection at that point, before the content
 *   drop-at-data
 *   drop-after-data  close it after receiving the whole email, without an answer
 */
export async function startMailServer(options = {}) {
  const mail = {
    messages: [],
    /** address → how often a delivery was tried */
    attempts: {},
    acceptLogin: true,
    delayMs: 0,
    /** Close this many connections as soon as an email starts */
    dropAtMail: 0,
    onRecipient: () => 'accept',
    ...options,

    recipients: () => mail.messages.map(({ to }) => to),
    to: (address) => mail.messages.find((message) => message.to === address),
    clear() {
      mail.messages.length = 0
    },
    close: () => {
      sockets.forEach((socket) => socket.destroy())
      return new Promise((resolve) => server.close(resolve))
    },
  }

  const sockets = new Set()
  const server = net.createServer((socket) => {
    socket.unref()
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})

    let buffer = ''
    let inData = false
    let to = ''
    let action = 'accept'

    /** Returns false once the connection is gone. */
    async function handleLine(line) {
      const command = line.slice(0, 4).toUpperCase()
      if (command === 'EHLO') socket.write('250-test\r\n250 AUTH PLAIN\r\n')
      else if (command === 'AUTH') {
        socket.write(mail.acceptLogin ? '235 ok\r\n' : '535 bad credentials\r\n')
      } else if (command === 'MAIL' && mail.dropAtMail > 0) {
        mail.dropAtMail--
        socket.destroy()
        return false
      } else if (command === 'RCPT') {
        to = line.match(/<(.*?)>/)[1]
        mail.attempts[to] = (mail.attempts[to] ?? 0) + 1
        action = mail.onRecipient(to, mail.attempts[to])
        if (action === 'drop-at-rcpt') {
          socket.destroy()
          return false
        }
        if (action === 'defer') socket.write('451 try later\r\n')
        else if (action === 'reject') socket.write('550 no such user\r\n')
        else socket.write('250 ok\r\n')
      } else if (command === 'DATA') {
        if (action === 'drop-at-data') {
          socket.destroy()
          return false
        }
        inData = true
        socket.write('354 go ahead\r\n')
      } else if (command === 'QUIT') {
        socket.end('221 bye\r\n')
        return false
      } else socket.write('250 ok\r\n')
      return true
    }

    async function handleContent(raw) {
      inData = false
      if (action === 'drop-after-data') {
        socket.destroy()
        return false
      }
      mail.messages.push(parseMessage(to, raw))
      if (mail.delayMs) await sleep(mail.delayMs)
      socket.write('250 ok\r\n')
      return true
    }

    async function processBuffer() {
      for (;;) {
        const terminator = inData ? '\r\n.\r\n' : '\r\n'
        const end = buffer.indexOf(terminator)
        if (end < 0) return
        const part = buffer.slice(0, end)
        buffer = buffer.slice(end + terminator.length)
        if (!(await (inData ? handleContent(part) : handleLine(part)))) return
      }
    }

    let queue = Promise.resolve()
    socket.on('data', (chunk) => {
      buffer += chunk
      queue = queue.then(processBuffer)
    })
    socket.write('220 test\r\n')
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  // Do not keep the test process alive when a test leaves the server open
  server.unref()
  mail.port = server.address().port
  return mail
}

function parseMessage(to, raw) {
  const [head] = raw.split('\r\n\r\n', 1)
  const headers = {}
  for (const line of head.replace(/\r\n[ \t]+/g, ' ').split('\r\n')) {
    const colon = line.indexOf(':')
    headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim()
  }
  const content = raw
    .slice(head.length)
    .replace(/=\r\n/g, '')
    .replace(/=([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))

  return {
    to,
    subject: headers.subject,
    headers,
    content,
    /** The first link or image whose address contains `path`, without the host. */
    find(path) {
      const urls = [...content.matchAll(/(?:href|src)="([^"]+)"/g)].map(([, url]) =>
        url.replaceAll('&amp;', '&')
      )
      const url = urls.find((candidate) => candidate.includes(path))
      return url && url.slice(new URL(url).origin.length)
    },
  }
}
