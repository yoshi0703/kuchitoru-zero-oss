import { createHmac, timingSafeEqual } from 'node:crypto'

export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const hexKey = /^[0-9a-fA-F]{64}$/
const replayWindowSeconds = 300

export function destinationKey(masterKey, destinationId) {
  if (typeof masterKey !== 'string' || !hexKey.test(masterKey) || !uuid.test(destinationId)) {
    throw new Error('INVALID_OUTBOX_SIGNING_CONFIGURATION')
  }
  return createHmac('sha256', Buffer.from(masterKey, 'hex'))
    .update('kuchitoru-outbox-destination:v1:' + destinationId)
    .digest()
}

function mac(body, key, timestamp, deliveryId, attempt) {
  return createHmac('sha256', key).update(`v1.${timestamp}.${deliveryId}.${attempt}.`).update(body).digest()
}

export function signDelivery(body, key, deliveryId, attempt, now = Date.now()) {
  const timestamp = Math.floor(now / 1000).toString()
  return {
    'x-kuchitoru-timestamp': timestamp,
    'x-kuchitoru-delivery': deliveryId,
    'x-kuchitoru-attempt': String(attempt),
    'x-kuchitoru-signature': 'v1=' + mac(body, key, timestamp, deliveryId, attempt).toString('hex'),
  }
}

export function verifyDelivery(body, headers, key, now = Date.now()) {
  const timestamp = headers['x-kuchitoru-timestamp']
  const deliveryId = headers['x-kuchitoru-delivery']
  const attempt = headers['x-kuchitoru-attempt']
  const signature = headers['x-kuchitoru-signature']
  if (typeof timestamp !== 'string' || !/^[1-9][0-9]{0,11}$/.test(timestamp) ||
    typeof deliveryId !== 'string' || !uuid.test(deliveryId) ||
    typeof attempt !== 'string' || !/^[1-7]$/.test(attempt) ||
    typeof signature !== 'string' || !/^v1=[0-9a-f]{64}$/.test(signature) ||
    Math.abs(Math.floor(now / 1000) - Number(timestamp)) > replayWindowSeconds) return false

  return timingSafeEqual(
    Buffer.from(signature.slice(3), 'hex'),
    mac(body, key, timestamp, deliveryId, attempt),
  )
}
