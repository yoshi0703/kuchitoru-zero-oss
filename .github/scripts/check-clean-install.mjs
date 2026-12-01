import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { isIPv4 } from 'node:net'
import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { parseEnv } from 'node:util'

// This smoke test creates a disposable user in the bundle installed by its CI job.
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
const mode = process.argv[2] ?? 'dev'
assert.ok(mode === 'dev' || mode === 'https', 'Invalid clean-install mode')
const tls = mode === 'https'
const project = tls ? 'community-ci-install-https' : 'community-ci-install'
assert.equal(process.env.COMPOSE_PROJECT_NAME, project)
if (tls) {
  assert.equal(process.env.KUCHITORU_HTTPS_HOST, '127.0.0.1')
  assert.equal(process.env.KUCHITORU_HTTPS_PORT, '19443')
  assert.ok(process.env.NODE_EXTRA_CA_CERTS && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0',
    'The HTTPS check requires the disposable CA and certificate verification')
}
const bundle = parseEnv(await readFile('deploy/self-hosted/supabase/.env', 'utf8'))
const expectedCommit = process.env.GITHUB_SHA ?? ''
assert.match(expectedCommit, /^[0-9a-f]{40}$/)
const { version: releaseVersion } = JSON.parse(await readFile('package.json', 'utf8'))
assert.equal(bundle.COMMUNITY_WEB_IMAGE, `ghcr.io/yoshi0703/kuchitoru-zero-oss:v${releaseVersion}`,
  'Bootstrap must pin the web image to the source package version')
const migrations = (await readdir('supabase/migrations')).filter((file) => file.endsWith('.sql'))
assert.ok(migrations.length > 0 && migrations.every((file) => /^[0-9]{14}_[A-Za-z0-9_-]+\.sql$/.test(file)),
  'Expected timestamped SQL migrations in the source distribution')
const latestMigration = migrations.sort().at(-1).slice(0, 14)
const gateway = tls ? 'https://127.0.0.1:19443' : 'http://127.0.0.1:8000'
const web = tls ? gateway : 'http://127.0.0.1:3000'
if (!tls) {
  assert.equal(bundle.SITE_URL, web)
  assert.equal(bundle.SUPABASE_PUBLIC_URL, gateway)
  assert.equal(bundle.API_EXTERNAL_URL, `${gateway}/auth/v1`)
}
const publicKey = bundle.SUPABASE_PUBLISHABLE_KEY
const adminKey = bundle.SERVICE_ROLE_KEY
assert.ok(publicKey && adminKey, 'Expected freshly generated bundle keys')

const bundleCompose = [
  'compose', '--env-file', '.env', '-f', 'docker-compose.yml',
  '-f', '../community.compose.yml', '-f', `../community.${mode}.compose.yml`,
]
const composeOptions = {
  cwd: 'deploy/self-hosted/supabase',
  encoding: 'utf8',
  timeout: 15000,
}
const services = spawnSync('docker', [...bundleCompose, 'ps', '-q', ...(tls ? [] : ['api-gw', 'web', 'supavisor'])], composeOptions)
assert.equal(services.status, 0, 'Could not inspect the local Compose services')
const containers = services.stdout.trim().split(/\s+/)
assert.ok(tls ? containers.length > 3 : containers.length === 3, 'Unexpected number of running Compose services')
const portMaps = spawnSync('docker', ['inspect', '--format', '{{json .NetworkSettings.Ports}}', ...containers], composeOptions)
assert.equal(portMaps.status, 0, 'Could not inspect the published ports')
const bindings = portMaps.stdout.trim().split('\n')
  .flatMap((line) => Object.values(JSON.parse(line)))
  .flatMap((ports) => ports ?? [])
assert.deepEqual(new Set(bindings.map(({ HostIp }) => HostIp)), new Set(['127.0.0.1']))
if (tls) {
  assert.deepEqual(bindings, [{ HostIp: '127.0.0.1', HostPort: '19443' }])
  const plaintext = await fetch('http://127.0.0.1:19443/healthz', { redirect: 'error', signal: AbortSignal.timeout(5000) })
  assert.equal(plaintext.status, 400, 'The published TLS listener must reject plaintext')
  console.log('HTTPS is the only published ingress. Plaintext on the TLS port returned 400.')
} else {
  assert.deepEqual(new Set(bindings.map(({ HostPort }) => HostPort)), new Set(['3000', '8000', '5432', '6543']))
  console.log('Verified the development ingress is published only on IPv4 loopback.')
}

// The bundled DB container already has the disposable password in its environment.
const pooler = spawnSync('docker', [
  ...bundleCompose,
  'exec', '-T', 'db', 'psql', '-XqAt', '-w', '-v', 'ON_ERROR_STOP=1',
  '-h', 'supavisor', '-p', '5432', '-U', `postgres.${bundle.POOLER_TENANT_ID}`,
  '-d', bundle.POSTGRES_DB, '-c', 'SELECT max(version) FROM supabase_migrations.schema_migrations',
], composeOptions)
if (pooler.status !== 0) {
  throw new Error('The bundled Supavisor session endpoint failed the SQL probe')
}
assert.equal(pooler.stdout.trim(), latestMigration, 'The live database must have recorded the newest migration')
console.log('Verified the latest database migration through the Supavisor session endpoint.')

async function request(path, { key, token, body, method, mutationKey, expectedStatus, checkBrowserOrigin } = {}) {
  const response = await fetch(gateway + path, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: {
      Origin: web,
      ...(key && { apikey: key }),
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(mutationKey && { 'Idempotency-Key': mutationKey }),
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(60000),
  })
  if (expectedStatus !== undefined ? response.status !== expectedStatus : !response.ok) {
    throw new Error(`${path.split('?')[0].replace(/[0-9a-f-]{36}/gi, '<id>')} returned HTTP ${response.status}`)
  }
  if (checkBrowserOrigin) {
    assert.ok(response.headers.get('Access-Control-Allow-Origin') === web,
      'Owner API did not allow the clean-install browser origin')
  }
  return response.json()
}

const health = await fetch(web + '/healthz', { redirect: 'error', signal: AbortSignal.timeout(5000) })
assert.equal(health.status, 200)
assert.ok((await health.text()).trim() === 'ok', 'Unexpected web health response')
const metadata = await fetch(web + '/_deployment.json', { redirect: 'error', signal: AbortSignal.timeout(5000) })
assert.equal(metadata.status, 200)
assert.equal((await metadata.json()).buildSha, expectedCommit)

const email = `compose-${randomUUID()}@example.invalid`
const password = randomBytes(32).toString('base64url')
await request('/auth/v1/admin/users', {
  key: adminKey, token: adminKey, body: { email, password, email_confirm: true },
})
const session = await request('/auth/v1/token?grant_type=password', {
  key: publicKey, body: { email, password },
})
assert.ok(typeof session.access_token === 'string' && session.access_token.length > 0)
const auth = { key: publicKey, token: session.access_token }
const capabilities = await request('/functions/v1/owner-api/system-capabilities', { ...auth, checkBrowserOrigin: true })
assert.equal(capabilities.data.edition, 'community')
assert.equal(capabilities.data.aiMode, 'byok')
assert.ok(capabilities.data.providers.every((provider) => provider.available === false))
const version = await request('/functions/v1/owner-api/version', auth)
assert.equal(version.data.gitSha, expectedCommit)
assert.equal(version.data.version, releaseVersion, 'The running API must report the source package version')
assert.equal(version.data.dbSchemaVersion, latestMigration, 'The running API must report the latest migration')
const stores = await request('/functions/v1/owner-api/v2/stores', auth)
assert.ok(Array.isArray(stores.data) && stores.data.length === 0, 'A clean installation must start with no stores')
console.log('Verified the authenticated Community API using the clean-install browser origin.')

const ownerBase = '/functions/v1/owner-api/v2'
const scopedLocations = '/functions/v1/developer-api/v1/locations'
if (tls) {
  const anonymous = await request(scopedLocations, { expectedStatus: 401 })
  assert.ok(anonymous.error?.code === 'UNAUTHORIZED', 'HTTPS requests still require a developer token')
}
const store = await request(`${ownerBase}/stores`, {
  ...auth,
  mutationKey: randomUUID(),
  body: { name: 'Synthetic Compose QA store' },
})
const issued = await request(`${ownerBase}/developer-tokens`, {
  ...auth,
  expectedStatus: 201,
  mutationKey: randomUUID(),
  body: {
    label: 'Compose smoke test',
    locationIds: [store.data.id],
    scopes: ['locations:read'],
  },
})
assert.ok(typeof issued.data.secret === 'string' && /^kz_dev_[A-Za-z0-9_-]{43}$/.test(issued.data.secret),
  'Issuance did not return an opaque developer token')
const developer = { token: issued.data.secret }
const page = await request(scopedLocations, { ...developer, expectedStatus: 200 })
assert.ok(page.data.length === 1 && page.data[0].id === store.data.id, 'Token may only see the issued location')
assert.equal(page.data[0].provenance.source, 'location_registry')
assert.equal(page.nextCursor, null)

if (tls) {
  const secondStore = await request(`${ownerBase}/stores`, {
    ...auth, mutationKey: randomUUID(), body: { name: 'Synthetic out-of-scope QA store' },
  })
  const outsideScope = await request(`${scopedLocations}/${secondStore.data.id}`, { ...developer, expectedStatus: 403 })
  assert.ok(outsideScope.error?.code === 'FORBIDDEN', 'A valid token must still deny an out-of-scope location')
  checkPrivateIngress(developer.token)
  await checkProxyLogs()
}

await request(`${ownerBase}/developer-tokens/${issued.data.token.id}`, {
  ...auth, method: 'DELETE', mutationKey: randomUUID(), expectedStatus: 200,
})
const revoked = await request(scopedLocations, { ...developer, expectedStatus: 401 })
assert.ok(revoked.error?.code === 'UNAUTHORIZED', 'A revoked token must return UNAUTHORIZED')
console.log('Verified developer token issuance, scoped access and revocation through the Compose gateway.')

function dockerOutput(args, includeStderr = false) {
  const result = spawnSync('docker', args, composeOptions)
  assert.equal(result.status, 0, 'Could not inspect the local Compose topology or logs')
  return includeStderr ? result.stdout + result.stderr : result.stdout
}

function composeId(service) {
  const id = dockerOutput([...bundleCompose, 'ps', '-q', service]).trim()
  assert.ok(/^[a-f0-9]{12,64}$/.test(id), `No running Compose container for ${service}`)
  return id
}

function peerRequest(url, headers = {}) {
  // Use the pinned pooler image's curl. Request headers travel on stdin,
  // and the response and diagnostics stay in memory.
  const input = [
    `url = ${JSON.stringify(url)}`,
    ...Object.entries(headers).map(([name, value]) => `header = ${JSON.stringify(`${name}: ${value}`)}`),
  ].join('\n')
  const result = spawnSync('docker', [
    ...bundleCompose, 'exec', '-T', 'supavisor', 'curl', '--config', '-', '--noproxy', '*',
    '--silent', '--show-error', '--connect-timeout', '3', '--max-time', '8',
    '--write-out', '\n%{http_code}|%{remote_ip}|%{time_connect}',
  ], { ...composeOptions, input })
  const stats = /\n(\d{3})\|([^|\r\n]*)\|([\d.]+)$/.exec(result.stdout ?? '')
  assert.ok(stats, 'Could not read the private HTTP probe result')
  return { exit: result.status, status: Number(stats[1]), peer: stats[2], connect: Number(stats[3]), body: result.stdout.slice(0, stats.index) }
}

function checkPrivateIngress(token) {
  const headers = {
    Host: '127.0.0.1:19443',
    'X-Forwarded-Host': '127.0.0.1:19443',
    'X-Forwarded-Proto': 'https',
    Authorization: `Bearer ${token}`,
  }
  const plaintext = peerRequest(`http://api-gw:8000${scopedLocations}`, headers)
  assert.equal(plaintext.exit, 0)
  assert.equal(plaintext.status, 403)
  assert.ok(JSON.parse(plaintext.body).error?.code === 'HTTPS_REQUIRED', 'The regular gateway must ignore forged TLS headers')

  const edgeNetwork = `${project}_community-edge`
  const networks = (service) => JSON.parse(dockerOutput([
    'inspect', '--format', '{{json .NetworkSettings.Networks}}', composeId(service),
  ]))
  const runtime = networks('functions')
  assert.deepEqual(Object.keys(runtime), [edgeNetwork])
  assert.ok(Object.hasOwn(networks('api-gw'), edgeNetwork), 'Envoy must share the private Edge network')
  assert.ok(!Object.hasOwn(networks('supavisor'), edgeNetwork), 'The plaintext peer must be outside the Edge network')
  const address = runtime[edgeNetwork].IPAddress
  assert.ok(isIPv4(address), 'Expected an IPv4 address for Edge inside its private network')
  for (const url of [
    `http://${address}:9000/developer-api/v1/locations`,
    `http://api-gw:8001${scopedLocations}`,
  ]) {
    const attempt = peerRequest(url, headers)
    assert.ok((attempt.exit === 7 || attempt.exit === 28) && attempt.status === 0 &&
      attempt.peer === '' && attempt.connect === 0, 'An untrusted peer connected to a private listener')
  }
  console.log('The regular gateway rejected forged plaintext with 403. A peer could not connect to Edge or trusted Envoy.')
}

async function checkProxyLogs() {
  const nginx = composeId('https')
  const envoy = composeId('api-gw')
  const samples = [
    { id: nginx, name: 'nginx', pattern: /^nginx status=\d{3} duration_s=\d+\.\d+$/gm },
    { id: envoy, name: 'regular Envoy', pattern: /^envoy listener=regular status=\d{3} duration_ms=\d+$/gm },
    { id: envoy, name: 'trusted Envoy', pattern: /^envoy listener=trusted status=\d{3} duration_ms=\d+$/gm },
  ]
  const snapshot = () => new Map([nginx, envoy].map((id) => [id, dockerOutput(['logs', id], true)]))
  const count = (logs, { id, pattern }) => [...logs.get(id).matchAll(pattern)].length
  // Pinned Envoy v1.39.0 flushes every 10 seconds by default. Let earlier
  // requests drain before counting the records from the marker probes.
  const flushMs = 11_000
  await delay(flushMs)
  const baseline = snapshot()
  const markers = []
  for (const origin of [gateway, 'http://api-gw:8000']) {
    const token = `ci-auth-${randomUUID()}`
    const code = `ci-code-${randomUUID()}`
    const state = `ci-state-${randomUUID()}`
    const referrer = `ci-referrer-${randomUUID()}`
    const credential = `ci-credential-${randomUUID()}`
    markers.push(token, code, state, referrer, credential)
    const headers = { Referer: `${web}/?ref=${referrer}`, Authorization: `Bearer ${credential}` }
    for (const path of [
      `/auth/v1/verify?token=${token}&type=signup`,
      `/auth/v1/callback?code=${code}&state=${state}`,
    ]) {
      // These values are deliberately invalid. In particular, never follow a
      // redirect from an auth callback during the log probe.
      let status
      if (origin === gateway) {
        const response = await fetch(origin + path, { headers, redirect: 'manual', signal: AbortSignal.timeout(8000) })
        status = response.status
        await response.arrayBuffer()
      } else {
        const result = peerRequest(origin + path, headers)
        assert.equal(result.exit, 0)
        status = result.status
      }
      assert.ok(status >= 200 && status < 500, 'A synthetic callback did not traverse the proxy normally')
    }
  }
  // Observe the whole flush window even if the record counts arrive early.
  // Scan both streams each time without printing any raw log lines or markers.
  const deadline = performance.now() + flushMs
  let recorded
  for (;;) {
    recorded = snapshot()
    for (const log of recorded.values()) {
      assert.ok(!markers.some((marker) => log.includes(marker)), 'A synthetic auth marker appeared in a proxy log')
    }
    const remaining = deadline - performance.now()
    if (remaining <= 0) break
    await delay(Math.min(1000, remaining))
  }
  for (const sample of samples) {
    const entries = count(recorded, sample) - count(baseline, sample)
    assert.ok(entries >= 2, `${sample.name} emitted ${entries} status and duration entries. Expected at least 2.`)
  }
  console.log('Each proxy listener emitted at least two status and duration records. Auth query, referrer and credential markers were absent.')
}
