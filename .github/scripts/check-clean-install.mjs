import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { parseEnv } from 'node:util'

// This smoke test creates a disposable user in the bundle installed by its CI job.
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
assert.equal(process.env.COMPOSE_PROJECT_NAME, 'community-ci-install')
const bundle = parseEnv(await readFile('deploy/self-hosted/supabase/.env', 'utf8'))
const gateway = 'http://127.0.0.1:8000'
const web = 'http://127.0.0.1:3000'
const publicKey = bundle.SUPABASE_PUBLISHABLE_KEY
const adminKey = bundle.SERVICE_ROLE_KEY
assert.ok(publicKey && adminKey, 'Expected freshly generated bundle keys')

const bundleCompose = [
  'compose', '--env-file', '.env', '-f', 'docker-compose.yml',
  '-f', '../community.compose.yml', '-f', '../community.dev.compose.yml',
]
const composeOptions = {
  cwd: 'deploy/self-hosted/supabase',
  encoding: 'utf8',
  timeout: 15000,
}
const services = spawnSync('docker', [...bundleCompose, 'ps', '-q', 'api-gw', 'web', 'supavisor'], composeOptions)
assert.equal(services.status, 0, 'Could not inspect the local Compose services')
const containers = services.stdout.trim().split(/\s+/)
assert.equal(containers.length, 3)
const portMaps = spawnSync('docker', ['inspect', '--format', '{{json .NetworkSettings.Ports}}', ...containers], composeOptions)
assert.equal(portMaps.status, 0, 'Could not inspect the published ports')
const bindings = portMaps.stdout.trim().split('\n')
  .flatMap((line) => Object.values(JSON.parse(line)))
  .flatMap((ports) => ports ?? [])
assert.deepEqual(new Set(bindings.map(({ HostIp }) => HostIp)), new Set(['127.0.0.1']))
assert.deepEqual(new Set(bindings.map(({ HostPort }) => HostPort)), new Set(['3000', '8000', '5432', '6543']))
console.log('Verified the development ingress is published only on IPv4 loopback.')

// The bundled DB container already has the disposable password in its environment.
const pooler = spawnSync('docker', [
  ...bundleCompose,
  'exec', '-T', 'db', 'psql', '-XqAt', '-w', '-v', 'ON_ERROR_STOP=1',
  '-h', 'supavisor', '-p', '5432', '-U', `postgres.${bundle.POOLER_TENANT_ID}`,
  '-d', bundle.POSTGRES_DB, '-c', 'SELECT 1',
], composeOptions)
if (pooler.status !== 0 || pooler.stdout?.trim() !== '1') {
  throw new Error('The bundled Supavisor session endpoint failed the SQL probe')
}
console.log('Verified the Supavisor session endpoint with a read-only SQL query.')

async function request(path, { key, token, body, method, mutationKey, expectedStatus } = {}) {
  const response = await fetch(gateway + path, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: {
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
    throw new Error(`${path.split('?')[0]} returned HTTP ${response.status}`)
  }
  return response.json()
}

const health = await fetch(web + '/healthz', { redirect: 'error', signal: AbortSignal.timeout(5000) })
assert.equal(health.status, 200)
assert.equal((await health.text()).trim(), 'ok')
const metadata = await fetch(web + '/_deployment.json', { redirect: 'error', signal: AbortSignal.timeout(5000) })
assert.equal(metadata.status, 200)
assert.equal((await metadata.json()).buildSha, process.env.GITHUB_SHA)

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
const capabilities = await request('/functions/v1/owner-api/system-capabilities', auth)
assert.equal(capabilities.data.edition, 'community')
assert.equal(capabilities.data.aiMode, 'byok')
assert.ok(capabilities.data.providers.every((provider) => provider.available === false))
const version = await request('/functions/v1/owner-api/version', auth)
assert.equal(version.data.gitSha, process.env.GITHUB_SHA)
assert.ok(version.data.dbSchemaVersion)
const stores = await request('/functions/v1/owner-api/v2/stores', auth)
assert.deepEqual(stores.data, [])
console.log('Verified a clean Compose installation with the authenticated Community API.')

const ownerBase = '/functions/v1/owner-api/v2'
const scopedLocations = '/functions/v1/developer-api/v1/locations'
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
assert.ok(typeof issued.data.secret === 'string' && issued.data.secret.length > 0)
const developer = { token: issued.data.secret }
const page = await request(scopedLocations, { ...developer, expectedStatus: 200 })
assert.deepEqual(page.data.map(({ id }) => id), [store.data.id])
assert.equal(page.data[0].provenance.source, 'location_registry')
assert.equal(page.nextCursor, null)

await request(`${ownerBase}/developer-tokens/${issued.data.token.id}`, {
  ...auth, method: 'DELETE', mutationKey: randomUUID(), expectedStatus: 200,
})
const revoked = await request(scopedLocations, { ...developer, expectedStatus: 401 })
assert.equal(revoked.error.code, 'UNAUTHORIZED')
console.log('Verified developer token issuance, scoped access and revocation through the Compose gateway.')
