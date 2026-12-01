import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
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
const publicApi = '/functions/v1/public-interview'
const canonicalOperations = {
  list_locations: ['GET', '/locations'],
  get_location: ['GET', '/locations/{locationId}'],
  list_feedback: ['GET', '/locations/{locationId}/feedback'],
  get_feedback_analysis: ['GET', '/locations/{locationId}/feedback/analysis'],
  list_store_comparison: ['GET', '/store-comparison'],
  list_rankings: ['GET', '/locations/{locationId}/rankings'],
  get_location_audit: ['GET', '/locations/{locationId}/audit'],
  list_improvements: ['GET', '/locations/{locationId}/improvements'],
  list_location_history: ['GET', '/locations/{locationId}/history'],
  create_draft: ['POST', '/locations/{locationId}/drafts'],
  create_proposal: ['POST', '/locations/{locationId}/proposals'],
  create_report: ['POST', '/locations/{locationId}/reports'],
  get_proposal: ['GET', '/locations/{locationId}/proposals/{proposalId}'],
} as const

type Question = { id: string; type: string; role?: string; required: boolean; options?: { value: string }[] }
type Feedback = { id: string; text: string; rating: number; reviewParticipation: boolean }
type ComparisonPage = {
  data: { id: string; feedbackCount: number; ratedCount: number; averageRating: number | null }[]
  nextCursor: string | null
}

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
  test.beforeAll(async () => {
    const openApi = await readFile(openApiPath, 'utf8').catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        throw new Error('Missing required docs/developer-api.openapi.yaml. Run the agent-platform integration suite from a checkout that includes verified Stream C.', { cause: error })
      }
      throw error
    })
    for (const [method, route] of Object.values(canonicalOperations)) {
      expect(openApi, `OpenAPI must document ${method} ${route}`).toContain(
        `\n  ${route}:\n    ${method.toLowerCase()}:`,
      )
    }
  })

  test('confirmed synthetic owners exercise location scope and revocation through HTTP, CLI, and MCP', async () => {
    test.setTimeout(120_000)
    const origin = environment('KUCHITORU_INTEGRATION_API_URL')
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:[1-9]\d*$/)
    const publishable = environment('KUCHITORU_INTEGRATION_PUBLISHABLE_KEY')
    const service = environment('KUCHITORU_INTEGRATION_SECRET_KEY')
    const turnstile = environment('KUCHITORU_INTEGRATION_AGENT_TURNSTILE_TOKENS').split(',')
    expect(turnstile.length).toBe(2)
    const authOptions = { auth: { autoRefreshToken: false, persistSession: false } }
    const admin = createClient(origin, service, authOptions)
    const accounts: string[] = []
    const configDirectory = await mkdtemp(join(tmpdir(), 'kuchitoru-agent-e2e-'))
    const config = join(configDirectory, 'credentials.json')
    const comparisonRoute = `${developerApi}/store-comparison`

    async function request<T>(
      path: string,
      status: number,
      options: { bearer?: string; method?: string; key?: string; payload?: object; owner?: boolean; visitor?: string } = {},
    ) {
      const headers = new Headers({ accept: 'application/json' })
      if (options.owner || path.startsWith(publicApi)) headers.set('apikey', publishable)
      if (path.startsWith(publicApi)) headers.set('origin', 'http://127.0.0.1:4174')
      if (options.visitor) headers.set('x-interview-token', options.visitor)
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
      const websiteUrl = `https://agent-${randomUUID()}.example`
      const { data } = await request<{ data: { id: string; public_slug: string } }>(`${ownerApi}/stores`, 200, {
        bearer: owner, owner: true, method: 'POST', key: randomUUID(),
        payload: {
          name: 'Synthetic integration store', websiteUrl,
          googleReviewUrl: 'https://search.google.com/local/writereview?placeid=SyntheticFixture',
        },
      })
      return { ...data, websiteUrl }
    }

    async function submitSurvey(publicSlug: string, words: string, rating: number, share: boolean) {
      const turnstileToken = turnstile.shift()
      if (!turnstileToken) throw new Error('Missing single-use synthetic agent Turnstile token.')
      const { data: session } = await request<{
        data: { sessionId: string; sessionToken: string; surveyRevision: number; surveyConfig: { questions: Question[] } }
      }>(`${publicApi}/sessions`, 201, {
        method: 'POST', key: randomUUID(), payload: { publicSlug, locale: 'en', turnstileToken },
      })
      const questions = session.surveyConfig.questions
      const written = questions.find(({ type }) => type === 'long_text') ?? questions.find(({ type }) => type === 'short_text')
      if (!written) throw new Error('The synthetic QR survey needs a written answer field.')
      const answers = Object.fromEntries(questions.flatMap((question) => {
        if (!question.required && question.id !== written.id && question.role !== 'rating') return []
        let value: string | number | string[]
        switch (question.type) {
          case 'rating_5': value = rating; break
          case 'short_text':
          case 'long_text': value = question.id === written.id ? words : 'Private unselected answer'; break
          case 'single_choice':
          case 'multi_choice': {
            const choice = question.options?.[0]?.value
            if (!choice) throw new Error('The synthetic survey has a choice question without options.')
            value = question.type === 'single_choice' ? choice : [choice]
            break
          }
          default: throw new Error('The synthetic survey added an unsupported question type.')
        }
        return [[question.id, { type: question.type, value }]]
      }))
      return request<{ data: { withdrawalReceipt?: string } }>(`${publicApi}/sessions/${session.sessionId}/turns`, 200, {
        method: 'POST', visitor: session.sessionToken, key: randomUUID(), payload: {
          kind: 'survey', surveyRevision: session.surveyRevision, answers,
          ...(share ? { developerConsent: { version: 1, allow: true, questionId: written.id, reviewParticipation: true } } : {}),
        },
      })
    }

    try {
      const owner = await createConfirmedOwner()
      const otherOwner = await createConfirmedOwner()
      const store = await createStore(owner)
      const locationId = store.id
      const ownedIds = [locationId, (await createStore(owner)).id, (await createStore(owner)).id].sort()
      const { id: otherStoreId } = await createStore(otherOwner)
      const { data: issued } = await request<{ data: { token: { id: string }; secret: string } }>(
        `${ownerApi}/developer-tokens`, 201, {
          bearer: owner, owner: true, method: 'POST', key: randomUUID(),
          payload: {
            label: 'Synthetic agent platform token', locationIds: [locationId], scopes: [
              'locations:read', 'feedback:read', 'rankings:read', 'audit:read', 'history:read', 'drafts:write',
              'proposals:read', 'proposals:write', 'reports:write',
            ],
          },
        },
      )
      if (!issued.secret) throw new Error('The local owner API did not return the one-time synthetic bearer.')
      const bearer = { bearer: issued.secret }
      async function comparisonToken(locationIds: string[], scopes: string[], status = 201) {
        return request<{ data: { secret: string } }>(`${ownerApi}/developer-tokens`, status, {
          bearer: owner, owner: true, method: 'POST', key: randomUUID(),
          payload: { label: 'Synthetic comparison token', locationIds, scopes },
        })
      }
      await request(comparisonRoute, 401)
      await comparisonToken([locationId, otherStoreId], ['feedback:read'], 403)
      const registryToken = await comparisonToken([locationId], ['locations:read'])
      const multiToken = await comparisonToken(ownedIds, ['feedback:read'])
      const multiBearer = { bearer: multiToken.data.secret }
      await request(comparisonRoute, 403, { bearer: registryToken.data.secret })
      await request(`${comparisonRoute}?groupId=${otherStoreId}`, 403, multiBearer)
      const emptyRow = (id: string) => ({ id, feedbackCount: 0, ratedCount: 0, averageRating: null })
      expect(await request(comparisonRoute, 200, bearer)).toEqual({ data: [emptyRow(locationId)], nextCursor: null })
      const firstComparisonPage = await request<ComparisonPage>(`${comparisonRoute}?limit=2`, 200, multiBearer)
      expect(firstComparisonPage.data).toEqual(ownedIds.slice(0, 2).map(emptyRow))
      expect(firstComparisonPage.nextCursor).toEqual(expect.any(String))
      const comparisonCursor = firstComparisonPage.nextCursor ?? ''
      const tailComparisonPage = { data: ownedIds.slice(2).map(emptyRow), nextCursor: null }
      expect(await request(`${comparisonRoute}?limit=2&cursor=${encodeURIComponent(comparisonCursor)}`, 200,
        multiBearer)).toEqual(tailComparisonPage)

      const multiConfig = join(configDirectory, 'comparison.json')
      await cli(multiConfig, ['auth', 'login', '--origin', origin, '--token-stdin'], 0,
        multiToken.data.secret, multiToken.data.secret)
      expect(await cli(multiConfig, ['store-comparison', '--limit', '2'], 0, multiToken.data.secret))
        .toEqual(firstComparisonPage)
      for (const [args, expected] of [
        [{ limit: 2 }, firstComparisonPage],
        [{ limit: 2, cursor: comparisonCursor }, tailComparisonPage],
      ] as const) {
        const client = mcp(multiConfig, multiToken.data.secret)
        try {
          await client.request('initialize', {
            protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'comparison-restart', version: '1' },
          })
          client.notify('notifications/initialized')
          const result = await client.request('tools/call', { name: 'list_store_comparison', arguments: args })
          expect(result.isError).toBeUndefined()
          expect(JSON.parse(result.content?.[0]?.text ?? '{}')).toEqual(expected)
          await client.close()
        } finally {
          client.dispose()
        }
      }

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
        expect(discovery.tools?.map(({ name }) => name).sort()).toEqual(Object.keys(canonicalOperations).sort())
        expect(discovery.tools?.every(({ outputSchema }) => Boolean(outputSchema?.properties?.data))).toBe(true)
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

        async function call(name: keyof typeof canonicalOperations, args: object) {
          const result = await stdio.request('tools/call', { name, arguments: args })
          expect(result.isError, name).toBeUndefined()
          expect(result.structuredContent, name).toBeDefined()
          expect(JSON.parse(result.content?.[0]?.text ?? '{}')).toEqual(result.structuredContent)
          return result.structuredContent
        }

        expect(await call('list_locations', { limit: 1 })).toMatchObject({
          data: [{ id: locationId, status: 'draft' }], nextCursor: null,
        })

        const published = await request(`${ownerApi}/stores/${locationId}/publish`, 200, {
          bearer: owner, owner: true, method: 'POST', key: randomUUID(), payload: {},
        })
        expect(published).toMatchObject({ data: { status: 'published' } })
        const privateWords = 'Synthetic answer the visitor did not share.'
        const words = 'The signs were easy to read.  The staff explained the next step.'
        const privateSubmission = await submitSurvey(store.public_slug, privateWords, 1, false)
        expect(privateSubmission.data.withdrawalReceipt).toBeUndefined()
        const shared = await submitSurvey(store.public_slug, words, 5, true)
        if (!shared.data.withdrawalReceipt) throw new Error('The consented submission must issue a withdrawal receipt.')

        const feedback = await request<{ data: Feedback[]; nextCursor: string | null }>(`${detailPath}/feedback`, 200, bearer)
        expect(feedback.data).toHaveLength(1)
        const entry = feedback.data[0]
        if (!entry) throw new Error('Consented feedback was not exported.')
        expect(entry).toMatchObject({ text: words, rating: 5, reviewParticipation: true, source: 'qr_survey', unknown: false })
        expect(JSON.stringify(feedback)).not.toContain(privateWords)
        expect(feedback.nextCursor).toBeNull()
        expect(await cli(config, ['feedback', '--location-id', locationId], 0, issued.secret)).toEqual(feedback)
        expect(await call('list_feedback', { locationId })).toEqual(feedback)
        expect(await call('get_feedback_analysis', { locationId })).toMatchObject({
          data: { feedbackCount: 1, ratedCount: 1, averageRating: 5, lowRatingCount: 0, highRatingCount: 1 },
        })
        const comparison = { data: [{ id: locationId, feedbackCount: 1, ratedCount: 1, averageRating: 5 }], nextCursor: null }
        expect(await request(comparisonRoute, 200, bearer)).toEqual(comparison)
        expect(await call('list_store_comparison', {})).toEqual(comparison)

        const recordEvidence = (payload: object) => request<{ data: { id: string } }>(
          `${ownerApi}/stores/${locationId}/developer-evidence`, 201,
          { bearer: owner, owner: true, method: 'POST', key: randomUUID(), payload },
        )
        const observedAt = new Date(Date.now() - 60_000).toISOString()
        const hours = await recordEvidence({
          kind: 'owned_website', firstParty: true, sourceUrl: `${store.websiteUrl}/hours`, observedAt,
          metric: 'hours', state: 'missing',
        })
        await recordEvidence({
          kind: 'manual_first_party', firstParty: true, sourceUrl: `${store.websiteUrl}/observation`, observedAt,
          keyword: 'synthetic shop', rank: null,
        })
        expect(await call('list_rankings', { locationId })).toMatchObject({
          data: [{ keyword: 'synthetic shop', rank: null, unknown: true, source: 'manual_first_party' }], nextCursor: null,
        })
        expect(await call('get_location_audit', { locationId })).toMatchObject({
          data: { unknown: true, checks: expect.arrayContaining([{ metric: 'hours', state: 'missing',
            unknown: false, evidenceId: hours.data.id, observedAt: expect.any(String) }]) },
        })
        expect(await call('list_improvements', { locationId })).toMatchObject({
          data: [{ id: hours.data.id, status: 'suggested' }], nextCursor: null,
        })

        const evidence = [{ id: entry.id, source: 'first_party' }]
        const review = { locationId, type: 'review', visitorParticipating: true, visitorText: words, evidence, idempotencyKey: randomUUID() }
        const draft = await call('create_draft', review)
        expect(draft).toMatchObject({ data: { type: 'review', status: 'draft', text: words, locationId, evidence } })
        expect(await cli(config, ['create-draft', '--input', '-'], 0, issued.secret, JSON.stringify(review))).toEqual(draft)
        expect(await cli(config, ['create-draft', '--input', '-'], 1, issued.secret, JSON.stringify({
          ...review, idempotencyKey: randomUUID(), visitorText: 'An invented testimonial',
        }))).toMatchObject({ error: { status: 422, code: 'INVALID_EVIDENCE' } })

        const record = { locationId, evidence, title: 'Synthetic report input', summary: 'Use the consented response.' }
        const proposed = await call('create_proposal', { ...record, idempotencyKey: randomUUID() })
        const proposalId = (proposed as { data: { id: string } }).data.id
        expect(proposed).toMatchObject({ data: { id: expect.any(String), status: 'proposed', locationId } })
        expect(await call('get_proposal', { locationId, proposalId })).toEqual(proposed)
        expect(await call('create_report', { ...record, idempotencyKey: randomUUID() })).toMatchObject({
          data: { id: expect.any(String), status: 'recorded', locationId, source: 'developer_report' },
        })
        expect(await call('list_location_history', { locationId })).toMatchObject({
          data: expect.arrayContaining([{ id: entry.id, kind: 'qr_survey', status: 'recorded', source: 'qr_survey',
            provenance: 'first_party', unknown: false, timestamp: expect.any(String), createdAt: expect.any(String) }]),
        })

        await request(`${publicApi}/feedback-consent/withdraw`, 200, {
          method: 'POST', payload: { receipt: shared.data.withdrawalReceipt },
        })
        expect(await call('list_feedback', { locationId })).toEqual({ data: [], nextCursor: null })
        expect(await call('get_feedback_analysis', { locationId })).toMatchObject({
          data: { averageRating: null, feedbackCount: 0, unknown: true },
        })
        expect(await call('list_store_comparison', {})).toEqual({ data: [emptyRow(locationId)], nextCursor: null })
        expect(await cli(config, ['create-draft', '--input', '-'], 1, issued.secret, JSON.stringify(review)))
          .toMatchObject({ error: { status: 422, code: 'INVALID_EVIDENCE' } })

        await request(`${ownerApi}/developer-tokens/${issued.token.id}`, 200, {
          bearer: owner, owner: true, method: 'DELETE', key: randomUUID(),
        })
        expect(await request(`${developerApi}/locations`, 401, bearer)).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
        expect(await request(comparisonRoute, 401, bearer)).toMatchObject({ error: { code: 'UNAUTHORIZED' } })
        expect(await cli(config, ['locations'], 1, issued.secret)).toMatchObject({
          error: { code: 'UNAUTHORIZED', status: 401 },
        })
        const revoked = await stdio.request('tools/call', { name: 'list_locations' })
        expect(revoked.isError).toBe(true)
        expect(revoked.structuredContent).toBeUndefined()
        expect(JSON.parse(revoked.content?.[0]?.text ?? '{}')).toMatchObject({ error: { code: 'UNAUTHORIZED', status: 401 } })
        const revokedComparison = await stdio.request('tools/call', { name: 'list_store_comparison' })
        expect(revokedComparison.isError).toBe(true)
        expect(revokedComparison.structuredContent).toBeUndefined()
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
