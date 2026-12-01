import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir, networkInterfaces } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { api, fixture, ids, locationRecord, page, token } from '../../packages/agent-client/test/fixture.mjs'

test('official Codex discovers the stdio tools and calls the scoped locations and comparison APIs', { timeout: 65_000 }, async (t) => {
  const binary = process.env.KUCHITORU_TEST_CODEX_BIN
  assert.ok(binary, 'Set the pinned test binary on a disposable runner')
  assert.ok(Object.values(networkInterfaces()).flat().every((address) => address.internal), 'Use a loopback-only network namespace')
  for (const file of ['config.toml', 'auth.json']) {
    assert.ok(!existsSync(join(homedir(), '.codex', file)), 'Use a fresh user profile')
  }
  const comparison = { id: ids.location, feedbackCount: 1, ratedCount: 1, averageRating: 4 }
  const { env, requests } = await fixture(t, (request) => page([
    request.url.startsWith(`${api}/store-comparison?`) ? comparison : locationRecord(ids.location),
  ]))
  const command = fileURLToPath(new URL('../../packages/agent-client/bin/kuchitoru-mcp.mjs', import.meta.url))
  const config = [
    'analytics.enabled=false',
    'check_for_update_on_startup=false',
    `mcp_servers.kuchitoru.command=${JSON.stringify(process.execPath)}`,
    `mcp_servers.kuchitoru.args=[${JSON.stringify(command)}]`,
    `mcp_servers.kuchitoru.env.KUCHITORU_CONFIG=${JSON.stringify(env.KUCHITORU_CONFIG)}`,
  ]
  const child = spawn(binary, ['app-server', '--stdio', ...config.flatMap((setting) => ['-c', setting])], {
    cwd: dirname(env.KUCHITORU_CONFIG),
    env: { PATH: process.env.PATH, LANG: 'C.UTF-8' },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const lines = createInterface({ input: child.stdout })
  const pending = new Map()
  child.on('error', (error) => { for (const waiter of pending.values()) waiter.reject(error) })
  child.on('close', (code) => { for (const waiter of pending.values()) waiter.reject(new Error(`Codex exited (${code})`)) })
  t.after(() => { lines.close(); child.stdin.end(); child.kill() })
  lines.on('line', (line) => {
    const message = JSON.parse(line)
    const waiter = pending.get(message.id)
    if (!waiter) return
    pending.delete(message.id)
    if (message.error) waiter.reject(new Error(`Codex ${waiter.method}: ${message.error.message}`))
    else waiter.resolve(message.result)
  })
  let sequence = 0
  function send(method, params) {
    const id = ++sequence
    return new Promise((resolve, reject) => {
      pending.set(id, { method, resolve, reject })
      child.stdin.write(JSON.stringify({ method, params, id }) + '\n')
    })
  }

  await send('initialize', { clientInfo: { name: 'kuchitoru-mcp-test', version: '1.0.0' }, capabilities: { experimentalApi: true } })
  child.stdin.write('{"method":"initialized"}\n')
  const { thread } = await send('thread/start', { ephemeral: true, cwd: dirname(env.KUCHITORU_CONFIG), approvalPolicy: 'never', sandbox: 'read-only' })
  const scope = { threadId: thread.id, serverName: 'kuchitoru' }
  let server
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const inventory = await send('mcpServerStatus/list', scope)
    assert.equal(inventory.data.length, 1)
    server = inventory.data[0]
    if (!['notStarted', 'starting'].includes(server.runtimeStatus)) break
    await delay(200)
  }
  assert.equal(server.name, 'kuchitoru')
  assert.ok(server.toolsError == null)
  assert.equal(server.runtimeStatus, 'connected')
  assert.deepEqual(Object.keys(server.tools).sort(), [
    'create_draft', 'create_proposal', 'create_report', 'get_feedback_analysis', 'get_location', 'get_location_audit',
    'get_proposal', 'list_feedback', 'list_improvements', 'list_location_history', 'list_locations', 'list_rankings',
    'list_store_comparison',
  ])
  const result = await send('mcpServer/tool/call', {
    threadId: thread.id, server: 'kuchitoru', tool: 'list_locations', arguments: { limit: 1 },
  })
  assert.ok(!result.isError)
  assert.deepEqual(JSON.parse(result.content[0].text), { data: [locationRecord(ids.location)], nextCursor: null })
  const compared = await send('mcpServer/tool/call', {
    threadId: thread.id, server: 'kuchitoru', tool: 'list_store_comparison', arguments: { limit: 2 },
  })
  assert.ok(!compared.isError)
  assert.deepEqual(JSON.parse(compared.content[0].text), { data: [comparison], nextCursor: null })
  assert.equal(requests.length, 2)
  assert.equal(requests[0].method, 'GET')
  assert.equal(requests[0].url, `${api}/locations?limit=1`)
  assert.equal(requests[0].token, `Bearer ${token}`)
  assert.equal(requests[1].method, 'GET')
  assert.equal(requests[1].url, `${api}/store-comparison?limit=2`)
  assert.equal(requests[1].token, `Bearer ${token}`)
  t.diagnostic('Codex discovered 13 tools and read scoped location and comparison fixtures. No model turn was started.')
})
