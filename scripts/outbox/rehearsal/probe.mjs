import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { postToPinnedDestination } from '../destination.mjs'
import { destinationKey, signDelivery } from '../signature.mjs'
import { deliver } from '../worker.mjs'

const receiver = new URL('http://127.0.0.1:5678/webhook/kuchitoru-outbox')
const cert = readFileSync(new URL('./cert.pem', import.meta.url))
const key = readFileSync(new URL('./tls.key', import.meta.url))
const master = readFileSync(new URL('./master.key', import.meta.url), 'utf8')
const token = readFileSync(new URL('./qr.jwt', import.meta.url), 'utf8')
const phase = process.argv[2]
let stage = 'read claim'

try {
  const claim = JSON.parse(readFileSync(0, 'utf8'))
  const eventType = phase === 'report' ? 'report.generated'
    : phase === 'audit' ? 'audit.completed'
    : phase === 'approval' ? 'action.approval_requested'
    : ['feedback', 'withdrawn', 'changed'].includes(phase) ? 'feedback.received' : 'proposal.created'
  if (claim.attempt !== (phase === 'retry' ? 2 : 1) || claim.event.type !== eventType) throw new Error()
  const url = new URL(claim.url)
  if (url.href !== 'https://receiver.example.com/webhook/kuchitoru-outbox') throw new Error()

  let latestReceiverStatus
  let originalRequest
  const server = createServer({ cert, key }, async (incoming, outgoing) => {
    try {
      const body = Buffer.concat(await Array.fromAsync(incoming))
      const headers = { 'content-type': 'application/json' }
      for (const name of ['timestamp', 'delivery', 'attempt', 'signature']) {
        const header = 'x-kuchitoru-' + name
        if (typeof incoming.headers[header] === 'string') headers[header] = incoming.headers[header]
      }
      originalRequest ??= { body, headers }
      const response = await fetch(receiver, {
        method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(5_000),
      })
      latestReceiverStatus = response.status
      await response.body?.cancel()
      // Simulate a lost acknowledgment after n8n commits its receiver row.
      outgoing.writeHead(phase === 'first' && response.status === 204 ? 503 : response.status).end()
    } catch {
      outgoing.writeHead(502).end()
    }
  })
  stage = 'start loopback TLS'
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const pin = { url, address: '127.0.0.1', family: 4 }
    const post = (target, body, headers, signal, options) => postToPinnedDestination(
      target, body, headers, signal, { port: server.address().port, ca: cert, ...options },
    )
    const authorize = async () => {
      const response = await fetch('http://rehearsal-postgrest:3000/rpc/internal_outbox_authorize_delivery', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + token, 'content-profile': 'api', 'content-type': 'application/json',
        },
        body: JSON.stringify({
          p_delivery_id: claim.deliveryId, p_lease_token: claim.leaseToken, p_expected_url: claim.url,
        }),
        signal: AbortSignal.timeout(5_000),
        redirect: 'error',
      })
      if (!response.ok) throw new Error('Fixture authorization RPC failed')
      return response.json()
    }
    stage = 'deliver signed request'
    const result = await deliver(claim, master, { resolve: () => pin, post, authorize })
    if (['revoked', 'withdrawn', 'changed'].includes(phase)) {
      if (originalRequest || result.outcome !== 'authorization_denied') throw new Error()
    } else {
      if (latestReceiverStatus !== 204 || result.outcome !== 'http' ||
        result.status !== (phase === 'first' ? 503 : 204)) {
        console.error('Rehearsal status', latestReceiverStatus ?? 'none', result.status ?? 'none')
        throw new Error()
      }

      if (phase === 'feedback' || phase === 'approval' || phase === 'audit') {
        stage = 'check notification metadata'
        const event = JSON.parse(originalRequest.body)
        const expectedOrigin = phase === 'audit' ? 'local_first_party_audit'
          : phase === 'approval' ? 'developer_proposal_review' : 'public_interview'
        if (event.origin !== expectedOrigin || event.resourceId !== claim.event.resourceId ||
          Object.keys(event).sort().join(',') !== 'id,occurredAt,origin,resourceId,storeId,type,version') {
          throw new Error()
        }
      }

      if (phase === 'retry') {
        const receiptKey = destinationKey(master, claim.destinationId)
        const { body, headers } = originalRequest
        const { deliveryId, attempt } = claim
        const send = (bytes, headers) => post(pin, bytes, headers, AbortSignal.timeout(8_000))

        stage = 'reject a tampered body'
        const changed = Buffer.concat([body, Buffer.from(' ')])
        if (await send(changed, headers) !== 401) throw new Error()

        stage = 'reject a stale signature'
        const stale = signDelivery(body, receiptKey, deliveryId, attempt, Date.now() - 301_000)
        if (await send(body, stale) !== 401) throw new Error()

        stage = 'acknowledge an exact replay without a second receiver row'
        if (await send(body, headers) !== 204 || await send(body, headers) !== 204) throw new Error()
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
} catch {
  console.error('Rehearsal probe failed during', stage)
  process.exitCode = 1
}
