import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'

const openApiPath = fileURLToPath(new URL('../docs/developer-api.openapi.yaml', import.meta.url))
const developerApi = '/functions/v1/developer-api/v1'
const ownerApi = '/functions/v1/owner-api/v2'

type RpcTool = { name: string; outputSchema?: { properties?: Record<string, unknown> } }
type RpcResult = {
  protocolVersion?: string
  tools?: RpcTool[]
  content?: { type: string; text: string }[]
  structuredContent?: unknown
  isError?: boolean
}

function environment(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`The isolated integration harness must provide ${name}.`)
  return value
}

function startClient(name: 'kuchitoru' | 'kuchitoru-mcp', args: string[], config: string) {
  const bin = fileURLToPath(new URL(`../packages/agent-client/bin/${name}.mjs`, import.meta.url))
  return spawn(process.execPath, [bin, ...args], {
    env: { PATH: process.env.PATH, KUCHITORU_CONFIG: config },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
}

async function cli(config: string, args: string[], expectedCode: number, secret: string, stdin?: string) {
  const child = startClient('kuchitoru', args, config)
  const closed = once(child, 'close')
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
  child.stdin.end(stdin)
  const [code] = await closed
  expect(code, `CLI ${args[0]} exit code`).toBe(expectedCode)
  expect(stdout.includes(secret) || stderr.includes(secret), 'CLI exposed the bearer').toBe(false)
  return JSON.parse(expectedCode === 0 ? stdout : stderr) as unknown
}

function mcp(config: string, secret: string) {
  const child = startClient('kuchitoru-mcp', [], config)
  const closed = once(child, 'close')
  const output = createInterface({ input: child.stdout })
  const lines = output[Symbol.asyncIterator]()
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
  let id = 0

  function notify(method: string) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`)
  }

  return {
    notify,
    async request(method: string, params?: object) {
      const requestId = ++id
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params })}\n`)
      const line = await lines.next()
      if (line.done) throw new Error('MCP stdio exited before returning a response.')
      expect(line.value.includes(secret), 'MCP exposed the bearer').toBe(false)
      const reply = JSON.parse(line.value) as { id: number; result?: RpcResult }
      expect(reply.id).toBe(requestId)
      if (!reply.result) throw new Error(`MCP ${method} did not return a result.`)
      return reply.result
    },
    async close() {
      child.stdin.end()
      const [code] = await closed
      expect(code).toBe(0)
      expect(stderr.length, 'MCP wrote to stderr').toBe(0)
    },
    dispose() {
      output.close()
      if (child.exitCode === null) child.kill()
    },
  }
}

test.describe('real local agent platform', () => {
  test.skip(!existsSync(openApiPath), 'Requires Stream C OpenAPI in the isolated integration checkout.')

  test('confirmed synthetic owners exercise location scope and revocation through HTTP, CLI, and MCP', async () => {
    test.setTimeout(90_000)
    const origin = environment('KUCHITORU_INTEGRATION_API_URL')
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:[1-9]\d*$/)
    const publishable = environment('KUCHITORU_INTEGRATION_PUBLISHABLE_KEY')
    const service = environment('KUCHITORU_INTEGRATION_SECRET_KEY')
    const authOptions = { auth: { autoRefreshToken: false, persistSession: false } }
    const admin = createClient(origin, service, authOptions)
    const accounts: string[] = []
    const configDirectory = await mkdtemp(join(tmpdir(), 'kuchitoru-agent-e2e-'))
    const config = join(configDirectory, 'credentials.json')

    async function request<T>(
      path: string,
      status: number,
      options: { bearer?: string; method?: string; key?: string; payload?: object; owner?: boolean } = {},
    ) {
      const headers = new Headers({ accept: 'application/json' })
      if (options.owner) headers.set('apikey', publishable)
      if (options.bearer) headers.set('authorization', `Bearer ${options.bearer}`)
      if (options.key) headers.set('idempotency-key', options.key)
      if (options.payload) headers.set('content-type', 'application/json')
      const response = await fetch(origin + path, {
        method: options.method ?? 'GET',
        headers,
        ...(options.payload ? { body: JSON.stringify(options.payload) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      })
      expect(response.status, `${options.method ?? 'GET'} ${path}`).toBe(status)
      if (path.startsWith(developerApi)) expect(response.headers.get('cache-control')).toContain('no-store')
      return await response.json() as T
    }

    async function createConfirmedOwner() {
      const login = { email: `agent-integration-${randomUUID()}@example.test`, password: `Local-${randomUUID()}-Aa1!` }
      const created = await admin.auth.admin.createUser({ ...login, email_confirm: true })
      if (created.error || !created.data.user) throw new Error('Could not create the confirmed synthetic Auth user.')
      accounts.push(created.data.user.id)
      const client = createClient(origin, publishable, authOptions)
      const signedIn = await client.auth.signInWithPassword(login)
      if (signedIn.error || !signedIn.data.session) throw new Error('Could not sign in the confirmed synthetic Auth user.')
      return signedIn.data.session.access_token
    }

    async function createStore(owner: string) {
      const { data } = await request<{ data: { id: string } }>(`${ownerApi}/stores`, 200, {
        bearer: owner, owner: true, method: 'POST', key: randomUUID(),
        payload: { name: 'Synthetic integration store', publicSlug: `agent-integration-${randomUUID()}` },
      })
      return data.id
    }

    try {
      const openApi = await readFile(openApiPath, 'utf8')
      expect(openApi).toMatch(/^  \/locations:\n    get:/m)
      expect(openApi).toMatch(/^  \/locations\/\{(?:id|locationId)\}:\n    get:/m)

      const owner = await createConfirmedOwner()
      const otherOwner = await createConfirmedOwner()
      const locationId = await createStore(owner)
      const otherStoreId = await createStore(otherOwner)
      const { data: issued } = await request<{ data: { token: { id: string }; secret: string } }>(
        `${ownerApi}/developer-tokens`, 201, {
          bearer: owner, owner: true, method: 'POST', key: randomUUID(),
          payload: { label: 'Synthetic agent platform token', locationIds: [locationId], scopes: ['locations:read'] },
        },
      )
      if (!issued.secret) throw new Error('The local owner API did not return the one-time synthetic bearer.')
      const bearer = { bearer: issued.secret }

      const list = await request<{ data: { id: string }[]; nextCursor: string | null }>(`${developerApi}/locations`, 200, bearer)
      expect(list.data.map(({ id }) => id)).toEqual([locationId])
      expect(list.nextCursor).toBeNull()
      const detailPath = `${developerApi}/locations/${locationId}`
      const detail = await request<{ data: { id: string; status: string; provenance: { timestamp: string } } }>(detailPath, 200, bearer)
      expect(detail.data).toEqual({
        id: locationId,
        status: 'draft',
        provenance: { firstParty: true, source: 'location_registry', timestamp: expect.any(String), unknown: false },
      })
      expect(Number.isFinite(Date.parse(detail.data.provenance.timestamp))).toBe(true)
      const deniedPath = `${developerApi}/locations/${otherStoreId}`
      expect(await request(deniedPath, 403, bearer)).toMatchObject({ error: { code: 'FORBIDDEN' } })

      await cli(config, ['auth', 'login', '--origin', origin, '--token-stdin'], 0, issued.secret, issued.secret)
      expect((await stat(config)).mode & 0o777).toBe(0o600)
      expect(await cli(config, ['location', '--location-id', locationId], 0, issued.secret)).toMatchObject({
        data: { ...detail.data, provenance: { ...detail.data.provenance, timestamp: expect.any(String) } },
      })
      expect(await cli(config, ['location', '--location-id', otherStoreId], 1, issued.secret)).toMatchObject({
        error: { code: 'FORBIDDEN', status: 403 },
      })

      const stdio = mcp(config, issued.secret)
      try {
        const initialize = await stdio.request('initialize', {
          protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agent-platform-integration', version: '1' },
        })
        expect(initialize.protocolVersion).toBe('2025-06-18')
        stdio.notify('notifications/initialized')
        const discovery = await stdio.request('tools/list')
        expect(discovery.tools?.find(({ name }) => name === 'list_locations')?.outputSchema)
          .toHaveProperty('properties.nextCursor')
        expect(discovery.tools?.find(({ name }) => name === 'get_location')?.outputSchema)
          .toHaveProperty('properties.data.required', ['id', 'status', 'provenance'])
        const location = await stdio.request('tools/call', { name: 'get_location', arguments: { locationId } })
        expect(location.structuredContent).toMatchObject({
          data: { ...detail.data, provenance: { ...detail.data.provenance, timestamp: expect.any(String) } },
        })
        expect(location.content?.[0]?.text).toBe(JSON.stringify(location.structuredContent))
        const outside = await stdio.request('tools/call', {
          name: 'get_location', arguments: { locationId: otherStoreId },
        })
        expect(outside.isError).toBe(true)
        expect(outside.structuredContent).toBeUndefined()

        await request(`${ownerApi}/developer-tokens/${issued.token.id}`, 200, {
          bearer: owner, owner: true, method: 'DELETE', key: randomUUID(),
        })
        expect(await request(`${developerApi}/locations`, 401, bearer)).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
        expect(await cli(config, ['locations'], 1, issued.secret)).toMatchObject({
          error: { code: 'UNAUTHORIZED', status: 401 },
        })
        const revoked = await stdio.request('tools/call', { name: 'list_locations' })
        expect(revoked.isError).toBe(true)
        expect(revoked.structuredContent).toBeUndefined()
        expect(JSON.parse(revoked.content?.[0]?.text ?? '{}')).toMatchObject({ error: { code: 'UNAUTHORIZED', status: 401 } })
        await stdio.close()
      } finally {
        stdio.dispose()
      }
    } finally {
      await rm(configDirectory, { recursive: true, force: true })
      for (const id of accounts) await admin.auth.admin.deleteUser(id)
    }
  })
})
