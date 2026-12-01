import {
  DestinationDenied,
  postToPinnedDestination,
  resolveDestination,
  verifyDestination,
} from './destination.mjs'
import { destinationKey, signDelivery, uuid } from './signature.mjs'

const eventOrigins = new Map([
  ['feedback.received', 'public_interview'],
  ['report.generated', 'developer_report'],
  ['proposal.created', 'developer_proposal'],
  ['action.approval_requested', 'developer_proposal_review'],
  ['audit.completed', 'local_first_party_audit'],
])

class DeliveryAuthorizationDenied extends Error {}

function eventBody(event) {
  const { version, id, type, origin, storeId, resourceId, occurredAt } = event
  if (version !== 1 || !eventOrigins.has(type) || eventOrigins.get(type) !== origin ||
    ![id, storeId, resourceId].every((value) => typeof value === 'string' && uuid.test(value)) ||
    typeof occurredAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(occurredAt)) {
    throw new Error('INVALID_OUTBOX_EVENT')
  }
  return Buffer.from(JSON.stringify({ version, id, type, origin, storeId, resourceId, occurredAt }))
}

export async function registerDestination(rpc, storeId, url, recipientTokenId) {
  if (!uuid.test(storeId)) throw new Error('INVALID_OUTBOX_STORE_ID')
  if (!uuid.test(recipientTokenId)) throw new Error('INVALID_OUTBOX_RECIPIENT_TOKEN_ID')
  const verifiedUrl = await verifyDestination(url)
  return await rpc('internal_outbox_register_destination', {
    p_store_id: storeId,
    p_url: verifiedUrl,
    p_recipient_token_id: recipientTokenId,
  })
}

export async function deliver(claim, masterKey, {
  resolve = resolveDestination,
  post = postToPinnedDestination,
  authorize,
} = {}) {
  const { attempt, deliveryId, destinationId, leaseUntil, url, event } = claim
  const timeLeft = leaseUntil - Date.now() - 2_000
  if (!uuid.test(deliveryId) || !Number.isInteger(attempt) || attempt < 1 || attempt > 7 ||
    !Number.isSafeInteger(leaseUntil) || timeLeft < 1) {
    return { outcome: 'network_error', status: null }
  }

  try {
    if (typeof authorize !== 'function') throw new DeliveryAuthorizationDenied()
    const body = eventBody(event)
    const key = destinationKey(masterKey, destinationId)
    const signal = AbortSignal.timeout(Math.min(10_000, timeLeft))
    const pin = await resolve(url, signal)
    const headers = signDelivery(body, key, deliveryId, attempt)
    const status = await post(pin, body, headers, signal, {
      beforeSend: async () => {
        if (await authorize() !== true) throw new DeliveryAuthorizationDenied()
      },
    })
    if (!Number.isInteger(status) || status < 100 || status > 599) {
      return { outcome: 'network_error', status: null }
    }
    return { outcome: 'http', status }
  } catch (error) {
    return {
      outcome: error instanceof DeliveryAuthorizationDenied ? 'authorization_denied'
        : error instanceof DestinationDenied ? 'destination_denied' : 'network_error',
      status: null,
    }
  }
}

export async function runBatch(rpc, masterKey, { limit = 20, attemptDelivery = deliver } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('INVALID_OUTBOX_BATCH_LIMIT')
  let settled = 0
  for (let i = 0; i < limit; i++) {
    const claim = await rpc('internal_outbox_claim_v2')
    if (claim === null) break
    if (claim.skipped === true) continue

    const lease = { p_delivery_id: claim.deliveryId, p_lease_token: claim.leaseToken }
    const { outcome, status } = await attemptDelivery(claim, masterKey, {
      authorize: () => rpc('internal_outbox_authorize_delivery', { ...lease, p_expected_url: claim.url }),
    })
    if (outcome === 'authorization_denied') continue
    if (await rpc('internal_outbox_settle', {
      ...lease,
      p_outcome: outcome,
      p_http_status: status,
    })) settled++
  }
  return settled
}
