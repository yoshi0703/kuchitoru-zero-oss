import { lookup } from 'node:dns/promises'
import { once } from 'node:events'
import { Agent, request } from 'node:https'
import { BlockList, isIP, SocketAddress } from 'node:net'
import { checkServerIdentity, connect } from 'node:tls'

export class DestinationDenied extends Error {
  constructor() {
    super('OUTBOX_DESTINATION_DENIED')
  }
}

const deniedIPv4 = new BlockList()
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.31.196.0', 24], ['192.52.193.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['192.175.48.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3], ['168.63.129.16', 32],
]) deniedIPv4.addSubnet(address, prefix, 'ipv4')

const globalIPv6 = new BlockList()
globalIPv6.addSubnet('2000::', 3, 'ipv6')

const deniedIPv6 = new BlockList()
for (const [address, prefix] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['2620:4f:8000::', 48], ['3fff::', 20],
]) deniedIPv6.addSubnet(address, prefix, 'ipv6')

const internalSuffix = /\.(alt|arpa|corp|example|home|internal|intranet|invalid|lan|local|localdomain|localhost|onion|svc|test)$/
const dnsName = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

function parseDestination(value) {
  if (typeof value !== 'string' || value.length > 2048 ||
    !/^https:\/\/[a-z0-9.-]+(?::443)?(?:\/|$)/i.test(value) ||
    /[^\x21-\x7e]|[\\?#]/.test(value)) throw new DestinationDenied()
  let url
  try {
    url = new URL(value)
  } catch {
    throw new DestinationDenied()
  }
  if (url.href.length > 2048 || url.hostname.length > 253 ||
    !dnsName.test(url.hostname) || isIP(url.hostname) || internalSuffix.test(url.hostname)) {
    throw new DestinationDenied()
  }
  return url
}

function isPublicAddress({ address, family }) {
  if (typeof address !== 'string' || address.includes('%') || isIP(address) !== family) return false
  if (family === 4) return !deniedIPv4.check(address, 'ipv4')
  return family === 6 && globalIPv6.check(address, 'ipv6') && !deniedIPv6.check(address, 'ipv6')
}

async function resolveBeforeDeadline(hostname, resolve, signal) {
  signal.throwIfAborted()
  let onAbort
  try {
    return await Promise.race([
      new Promise((_, reject) => {
        onAbort = () => reject(signal.reason)
        signal.addEventListener('abort', onAbort, { once: true })
      }),
      resolve(hostname, { all: true, order: 'verbatim' }),
    ])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

export async function resolveDestination(value, signal, resolve = lookup) {
  const url = parseDestination(value)
  // An absolute name prevents resolver search domains from changing the target.
  const answers = await resolveBeforeDeadline(url.hostname + '.', resolve, signal)
  if (!Array.isArray(answers) || answers.length === 0 || !answers.every(isPublicAddress)) {
    throw new DestinationDenied()
  }
  const { address, family } = answers[0]
  return { url, address, family }
}

async function connectPinned(pin, signal, { port = 443, ca } = {}) {
  signal.throwIfAborted()
  const socket = connect({
    host: pin.address,
    port,
    family: pin.family,
    autoSelectFamily: false,
    servername: pin.url.hostname,
    rejectUnauthorized: true,
    checkServerIdentity,
    minVersion: 'TLSv1.2',
    ALPNProtocols: ['http/1.1'],
    ca,
  })
  try {
    await once(socket, 'secureConnect', { signal })
    signal.throwIfAborted()
    const family = pin.family === 4 ? 'ipv4' : 'ipv6'
    const expected = new SocketAddress({ address: pin.address, family }).address
    if (!socket.authorized || socket.remoteAddress !== expected) throw new DestinationDenied()
    return socket
  } catch (error) {
    socket.destroy()
    throw error
  }
}

export async function verifyDestination(value, { signal = AbortSignal.timeout(10_000) } = {}) {
  const pin = await resolveDestination(value, signal)
  const socket = await connectPinned(pin, signal)
  socket.destroy()
  return pin.url.href
}

// Only called with a validated pin in production. The socket is verified before
// an HTTP request exists. A per-request agent cannot reuse a socket or resolve DNS.
export async function postToPinnedDestination(pin, body, headers, signal, tlsOptions) {
  const socket = await connectPinned(pin, signal, tlsOptions)
  // A peer may close while the database checks the lease and recipient.
  socket.on('error', () => {})
  const agent = new Agent({ keepAlive: false, maxCachedSessions: 0 })
  agent.createConnection = () => socket
  try {
    await tlsOptions?.beforeSend?.()
    signal.throwIfAborted()
    if (socket.destroyed) throw new Error('OUTBOX_TLS_CONNECTION_CLOSED')
    return await new Promise((resolve, reject) => {
      const outgoing = request(pin.url, {
        agent,
        method: 'POST',
        signal,
        headers: {
          ...headers,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
        },
      }, (response) => {
        // Never follow Location, read a response body, or keep the connection.
        resolve(response.statusCode)
        response.destroy()
      })
      outgoing.once('error', reject)
      outgoing.end(body)
    })
  } finally {
    agent.destroy()
    socket.destroy()
  }
}
