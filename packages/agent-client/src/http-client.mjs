import { normalizeOrigin, validateToken } from './config.mjs'
import { ClientError } from './errors.mjs'
import { prepareOperation } from './operations.mjs'
import { isObject, validate } from './schema.mjs'

const apiPath = '/functions/v1/developer-api/v1'
const apiErrors = new Map([
  [400, ['BAD_REQUEST', 'The Developer API rejected the request.']],
  [401, ['AUTH_REQUIRED', 'The scoped token is invalid, expired, or revoked.']],
  [403, ['FORBIDDEN', 'The scoped token cannot access this operation or location.']],
  [404, ['NOT_FOUND', 'The requested resource or Developer API endpoint is unavailable.']],
  [405, ['OPERATION_UNAVAILABLE', 'The Developer API endpoint does not support this operation.']],
  [409, ['CONFLICT', 'The request conflicts with stored state or a previous use of this idempotency key.']],
  [422, ['VALIDATION_FAILED', 'The Developer API rejected the submitted fields or evidence.']],
  [429, ['RATE_LIMITED', 'The Developer API rate limit was reached.']],
  [501, ['OPERATION_UNAVAILABLE', 'The Developer API endpoint does not support this operation.']],
])
const allowedErrorCode = /^[A-Z][A-Z0-9_]{1,63}(?![\s\S])/

function retryAfter(value) {
  if (value === null) return undefined
  if (/^\d{1,10}$/.test(value)) return value
  if (!/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)) {
    return undefined
  }
  const time = new Date(value)
  return Number.isNaN(time.getTime()) ? undefined : time.toUTCString()
}

async function responseJson(response) {
  try {
    return await response.json()
  } catch {
    return undefined
  }
}

function responseError(response, payload, token) {
  const [fallback, message] = apiErrors.get(response.status) ??
    ['API_ERROR', 'The Developer API could not complete the operation.']
  const upstream = payload?.error
  const code = isObject(upstream) && typeof upstream.code === 'string' &&
    typeof upstream.message === 'string' && allowedErrorCode.test(upstream.code) &&
    !upstream.code.includes(token) ? upstream.code : fallback
  const delay = retryAfter(response.headers.get('retry-after'))
  const details = { status: response.status }
  if (delay !== undefined && !delay.includes(token)) details.retryAfter = delay
  return new ClientError(code, message, details)
}

function resultEnvelope(operation, payload) {
  if (!isObject(payload) || Object.hasOwn(payload, 'error')) return undefined
  if (Object.hasOwn(payload, 'nextCursor') && !Object.hasOwn(operation.outputSchema.properties, 'nextCursor')) {
    return undefined
  }
  return validate(operation.outputSchema, payload, true)
}

function containsCredential(value, token) {
  if (typeof value === 'string') return value.includes(token)
  if (value !== null && typeof value === 'object') {
    return Object.values(value).some((field) => containsCredential(field, token))
  }
  return false
}

export async function callDeveloperApi(loadCredentials, name, input) {
  const { operation, args } = prepareOperation(name, input)
  const credentials = await loadCredentials()
  const origin = normalizeOrigin(credentials.origin)
  const token = validateToken(credentials.token)
  if (containsCredential(args, token)) {
    throw new ClientError('INVALID_ARGUMENTS', 'Operation arguments must be free of bearer credentials.')
  }
  const url = new URL(apiPath + operation.path(args), origin)
  const headers = { accept: 'application/json', authorization: `Bearer ${token}` }
  const options = {
    method: operation.method,
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(30_000),
  }
  if (operation.method === 'POST') {
    const { idempotencyKey, ...body } = args
    delete body.locationId
    headers['content-type'] = 'application/json'
    headers['idempotency-key'] = idempotencyKey
    options.body = JSON.stringify(body)
  } else {
    for (const key of ['cursor', 'limit', 'groupId']) {
      if (Object.hasOwn(args, key)) url.searchParams.set(key, String(args[key]))
    }
  }

  let response
  try {
    response = await fetch(url, options)
  } catch {
    throw new ClientError('NETWORK_ERROR', 'Could not reach the configured Developer API.')
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel()
    throw new ClientError('REDIRECT_BLOCKED', 'The Developer API responded with a redirect.')
  }
  const payload = await responseJson(response)
  if (!response.ok) throw responseError(response, payload, token)
  const result = resultEnvelope(operation, payload)
  if (!result || containsCredential(result, token)) {
    throw new ClientError('INVALID_RESPONSE', 'The Developer API returned an unexpected or unsafe response.')
  }
  const resultLocation = name === 'location' ? result.data.id : result.data.locationId
  if ((resultLocation && resultLocation.toLowerCase() !== args.locationId.toLowerCase()) ||
      (name === 'proposal' && result.data.id.toLowerCase() !== args.proposalId.toLowerCase())) {
    throw new ClientError('INVALID_RESPONSE', 'The Developer API returned a record outside the requested scope.')
  }
  if (name === 'create_draft' && result.data.type !== args.type) {
    throw new ClientError('INVALID_RESPONSE', 'The Developer API returned a different draft type.')
  }
  if (name === 'create_draft' && args.type === 'review' && result.data.text !== args.visitorText) {
    throw new ClientError('INVALID_RESPONSE', 'A review draft must preserve the participating visitor’s exact words.')
  }
  return result
}
