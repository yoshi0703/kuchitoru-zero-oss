import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { saveCredentials } from '../src/config.mjs'

export const token = 'synthetic-fixture-token-001'
export const api = '/functions/v1/developer-api/v1'
const fixtureId = (suffix) => `00000000-aaaa-4aaa-8aaa-${String(suffix).padStart(12, '0')}`
export const ids = Object.freeze({
  location: fixtureId(1), otherLocation: fixtureId(2), feedback: fixtureId(3), draft: fixtureId(4),
  post: fixtureId(5), proposal: fixtureId(6), report: fixtureId(7), history: fixtureId(8),
})
export const evidence = [{ id: ids.feedback, source: 'first_party' }]
export const key = '11111111-1111-4111-8111-111111111111'
export const timestamp = '2037-10-21T07:28:00Z'
export const firstParty = (source, fields) => ({ provenance: 'first_party', source, timestamp, unknown: false, ...fields })
export const feedbackRecord = (fields = {}) => firstParty('qr_survey', {
  id: ids.feedback, createdAt: timestamp, reviewParticipation: false, ...fields,
})
export const draftRecord = (type, text = 'Synthetic internal draft', id = ids.draft) => firstParty('developer_draft', {
  id, locationId: ids.location, type, status: 'draft', text, evidence, createdAt: timestamp,
})
export const artifactRecord = (kind) => firstParty(`developer_${kind}`, {
  id: ids[kind], locationId: ids.location, status: kind === 'proposal' ? 'proposed' : 'recorded',
  title: 'Synthetic record', summary: 'First-party fixture', evidence, createdAt: timestamp,
})
export const locationRecord = (id) => ({
  id,
  status: 'draft',
  provenance: { firstParty: true, source: 'location_registry', timestamp, unknown: false },
})

export function startBin(name, args, env) {
  const bin = fileURLToPath(new URL(`../bin/${name}.mjs`, import.meta.url))
  return spawn(process.execPath, [bin, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] })
}

export function mcpSession(t, env) {
  const child = startBin('kuchitoru-mcp', [], env)
  const exited = once(child, 'close')
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
  t.after(() => { if (child.exitCode === null) child.kill() })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  return {
    send(message) {
      child.stdin.write(`${typeof message === 'string' ? message : JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
    },
    async receive() {
      const { value, done } = await lines.next()
      assert.ok(!done, 'MCP closed stdout before responding')
      return JSON.parse(value)
    },
    async close() {
      child.stdin.end()
      assert.deepEqual(await exited, [0, null])
      assert.equal(stderr, '')
    },
  }
}

export async function cli(env, args, input) {
  const child = startBin('kuchitoru', args, env)
  const exited = once(child, 'close')
  let out = '', err = ''
  child.stdout.setEncoding('utf8').on('data', (chunk) => { out += chunk })
  child.stderr.setEncoding('utf8').on('data', (chunk) => { err += chunk })
  child.stdin.end(input)
  const [code] = await exited
  return { code, out, err }
}

export async function fixture(t, respond, { saved = true } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'kuchitoru-agent-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const env = { ...process.env, KUCHITORU_CONFIG: join(directory, 'credentials.json') }
  const requests = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const raw = Buffer.concat(chunks).toString('utf8')
    const request = {
      method: req.method,
      url: req.url,
      token: req.headers.authorization,
      key: req.headers['idempotency-key'],
      body: raw ? JSON.parse(raw) : undefined,
    }
    requests.push(request)
    const [status, body, headers] = respond(request, requests.length)
    res.writeHead(status, { 'content-type': 'application/json', ...headers })
    res.end(JSON.stringify(body))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const origin = `http://127.0.0.1:${server.address().port}`
  if (saved) await saveCredentials(origin, token, env)
  return { origin, env, requests }
}

export const one = (data) => [200, { data }]
export const page = (data, nextCursor = null) => [200, { data, nextCursor }]
