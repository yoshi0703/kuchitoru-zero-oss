import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { saveCredentials } from '../src/config.mjs'

export const token = 'synthetic-fixture-token-001'
export const api = '/functions/v1/developer-api/v1'
export const evidence = [{ id: 'feedback-1', source: 'first_party' }]
export const key = '11111111-1111-4111-8111-111111111111'

export function startBin(name, args, env) {
  const bin = fileURLToPath(new URL(`../bin/${name}.mjs`, import.meta.url))
  return spawn(process.execPath, [bin, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] })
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
