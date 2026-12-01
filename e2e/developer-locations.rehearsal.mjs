import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Agent, request } from 'node:http'

export const workload = {
  method: 'GET',
  path: '/functions/v1/developer-api/v1/locations',
  originalRequestsPerTokenPerMinute: 120,
  developerTokens: 1,
  concurrentClients: [1, 4],
  warmupPerPhase: 4,
  measuredPerPhase: 36,
  maxReadinessChecks: 24,
  setupRequests: 4,
  requestTimeoutMs: 15_000,
}

export function createLocalClient(origin, agent, timeoutMs = workload.requestTimeoutMs) {
  const url = new URL(origin)
  assert(url.port && url.origin === origin && url.hostname === '127.0.0.1' && url.protocol === 'http:',
    'The rehearsal requires a dedicated 127.0.0.1 HTTP gateway.')

  return async (path, { method = 'GET', headers = {}, json } = {}) => {
    const start = performance.now()
    const signal = AbortSignal.timeout(timeoutMs)
    let status = null
    try {
      const response = await new Promise((resolve, reject) => {
        const req = request(origin + path, {
          method,
          headers: json === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
          agent,
          signal,
        }, resolve)
        req.on('error', reject)
        req.end(json === undefined ? undefined : JSON.stringify(json))
      })
      status = response.statusCode
      const chunks = []
      for await (const chunk of response) chunks.push(chunk)
      const ended = performance.now()
      return { status, latencyMs: ended - start, body: Buffer.concat(chunks).toString('utf8') }
    } catch {
      const error = signal.aborted ? 'timeout' : status === null ? 'transport' : 'body_read'
      return { status, error }
    }
  }
}

async function setup(call, anonKey, serviceRoleKey) {
  const nonce = randomUUID()
  const email = `locations-rehearsal-${nonce}@example.test`
  const password = `Local!${randomUUID()}aA0`
  const auth = (bearer, apikey = anonKey) => ({ Authorization: `Bearer ${bearer}`, apikey })

  async function post(label, path, expected, headers, json) {
    const result = await call(path, { method: 'POST', headers, json })
    assert(expected.includes(result.status) && !result.error,
      `${label} failed (HTTP ${result.status ?? 'unavailable'}, ${result.error ?? 'unexpected status'}).`)
    try {
      return JSON.parse(result.body)
    } catch {
      throw new Error(`${label} returned invalid JSON.`)
    }
  }

  const user = await post('Create synthetic user', '/auth/v1/admin/users', [200, 201],
    auth(serviceRoleKey, serviceRoleKey), { email, password, email_confirm: true })
  assert(user.email === email && user.email_confirmed_at && user.is_anonymous === false,
    'Local Auth did not return the explicitly confirmed synthetic user.')
  const signedIn = await post('Sign in synthetic user', '/auth/v1/token?grant_type=password',
    [200], { apikey: anonKey }, { email, password })
  assert(signedIn.access_token && signedIn.user?.id === user.id,
    'Sign-in did not return the confirmed synthetic user.')

  const ownerPath = '/functions/v1/owner-api/v2'
  const ownerHeaders = () => ({
    ...auth(signedIn.access_token),
    'Idempotency-Key': randomUUID(),
  })
  const store = await post('Create synthetic location', `${ownerPath}/stores`, [200],
    ownerHeaders(), { name: 'Synthetic rehearsal location' })
  const locationId = store.data?.id
  assert(typeof locationId === 'string', 'Missing synthetic location ID.')
  const issued = await post('Issue read-only developer token', `${ownerPath}/developer-tokens`,
    [201], ownerHeaders(), {
      label: 'Synthetic locations rehearsal',
      locationIds: [locationId],
      scopes: ['locations:read'],
    })
  const token = issued.data?.secret
  assert(typeof token === 'string' && /^kz_dev_[A-Za-z0-9_-]{43}$/.test(token),
    'Missing synthetic developer token.')
  return { locationId, headers: auth(token) }
}

function validLocationResponse(body, locationId) {
  try {
    const { data, nextCursor } = JSON.parse(body)
    return Array.isArray(data) && data.length === 1 && data[0]?.id === locationId &&
      data[0]?.provenance?.source === 'location_registry' && nextCursor === null
  } catch {
    return false
  }
}

function percentiles(times) {
  const sorted = times.toSorted((a, b) => a - b)
  return Object.fromEntries([50, 95, 99].map((p) => [
    `p${p}`, sorted.length ? sorted[Math.ceil(p / 100 * sorted.length) - 1] : null,
  ]))
}

async function phase(call, fixture, concurrency, count, kind) {
  const started = performance.now()
  const attempts = []
  let next = 0
  let active = 0
  let maxInFlight = 0
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < count) {
      const index = next++
      maxInFlight = Math.max(maxInFlight, ++active)
      const { body, ...attempt } = await call(workload.path, { headers: fixture.headers })
      if (attempt.status === 200 && !attempt.error && !validLocationResponse(body, fixture.locationId)) {
        attempt.error = 'unexpected_response'
      }
      attempts[index] = attempt
      active--
    }
  }))
  const durationMs = performance.now() - started
  const statusCounts = { 429: 0 }
  const errorCounts = {}
  for (const { status, error } of attempts) {
    if (status !== null) statusCounts[status] = (statusCounts[status] ?? 0) + 1
    if (error) errorCounts[error] = (errorCounts[error] ?? 0) + 1
  }
  const complete = attempts.filter(({ latencyMs }) => latencyMs !== undefined)
  const successful = complete.filter(({ status, error }) => status === 200 && !error)

  return {
    kind, concurrency, maxInFlight, durationMs,
    plannedAttempts: count,
    sampleSize: attempts.length,
    statusCounts,
    noHttpStatus: attempts.length - Object.values(statusCounts).reduce((a, b) => a + b, 0),
    errorCounts,
    httpLatencySampleSize: complete.length,
    httpLatencyMs: percentiles(complete.map(({ latencyMs }) => latencyMs)),
    successfulLatencySampleSize: successful.length,
    successfulLatencyMs: percentiles(successful.map(({ latencyMs }) => latencyMs)),
    attempts,
  }
}

export async function rehearse({ origin, anonKey, serviceRoleKey, report }) {
  const total = workload.concurrentClients.length * (workload.warmupPerPhase + workload.measuredPerPhase)
  assert(total + workload.maxReadinessChecks + workload.setupRequests <
    workload.originalRequestsPerTokenPerMinute, 'Rehearsal exceeds its rate budget.')
  const agent = new Agent({ keepAlive: true })
  try {
    const call = createLocalClient(origin, agent)
    const fixture = await setup(call, anonKey, serviceRoleKey)
    report.fixture = { confirmedSyntheticUsers: 1, locations: 1, developerTokens: 1 }
    const started = performance.now()
    for (const concurrency of workload.concurrentClients) {
      report.phases.push(await phase(call, fixture, concurrency, workload.warmupPerPhase, 'warmup'))
      report.phases.push(await phase(call, fixture, concurrency, workload.measuredPerPhase, 'measured'))
    }
    report.workloadDurationMs = performance.now() - started
    return report.phases.every(({ plannedAttempts, successfulLatencySampleSize, concurrency, maxInFlight }) =>
      plannedAttempts === successfulLatencySampleSize && concurrency === maxInFlight)
  } finally {
    agent.destroy()
  }
}
