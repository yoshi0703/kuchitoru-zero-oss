import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { api, evidence, fixture, key, one, page, startBin, token } from './fixture.mjs'

async function session(t, env) {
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

const initialization = (protocolVersion) => ({
  id: 'init', method: 'initialize', params: {
    protocolVersion, capabilities: {}, clientInfo: { name: 'synthetic-mcp-test', version: '1' },
  },
})

test('MCP negotiates and gates the handshake, lists schemas, and executes only valid operations', { timeout: 10_000 }, async (t) => {
  const { env, requests } = await fixture(t, (req) => {
    if (req.url.includes('/locations')) return page([{ id: 'demo' }], 'opaque-fixture-cursor')
    return one({ id: 'proposal-1', status: 'pending', provenance: 'first_party' })
  })
  const mcp = await session(t, env)
  mcp.send('{"invalid"')
  assert.equal((await mcp.receive()).error.code, -32700)
  mcp.send({ id: 'early', method: 'tools/list' })
  assert.equal((await mcp.receive()).error.code, -32002)
  mcp.send(initialization('2025-06-18'))
  assert.deepEqual((await mcp.receive()).result, {
    protocolVersion: '2025-06-18',
    capabilities: { tools: {} },
    serverInfo: { name: 'kuchitoru-zero-community', version: '0.1.0' },
  })
  mcp.send({ id: 'unready', method: 'tools/list' })
  assert.equal((await mcp.receive()).error.code, -32002)
  mcp.send({ method: 'notifications/initialized' })
  mcp.send({ id: 'ping', method: 'ping' })
  assert.deepEqual(await mcp.receive(), { jsonrpc: '2.0', id: 'ping', result: {} })

  mcp.send({ id: 1, method: 'tools/list' })
  const tools = (await mcp.receive()).result.tools
  assert.deepEqual(tools.map((tool) => tool.name), [
    'locations', 'location', 'feedback', 'feedback_analysis', 'rankings', 'audit',
    'improvements', 'history', 'create_draft', 'create_proposal', 'create_report', 'proposal',
  ])
  assert.ok(tools.every((tool) => tool.inputSchema.additionalProperties === false))
  assert.equal(tools.find((tool) => tool.name === 'create_proposal').annotations.readOnlyHint, false)

  for (const [name, args] of [
    ['execute_proposal', { proposalId: 'proposal-1' }], ['constructor', {}],
    ['location', { locationId: 'demo', provider: 'gbp' }], ['locations', null],
    ['locations', { limit: '3' }], ['create_draft', { locationId: 'demo', type: 'review', evidence, idempotencyKey: key }],
  ]) {
    mcp.send({ id: 'bad', method: 'tools/call', params: { name, arguments: args } })
    assert.equal((await mcp.receive()).error.code, -32602)
  }
  assert.equal(requests.length, 0)

  mcp.send({ id: 2, method: 'tools/call', params: { name: 'locations', arguments: { limit: 3 } } })
  const list = (await mcp.receive()).result
  assert.deepEqual(list.structuredContent, { data: [{ id: 'demo' }], nextCursor: 'opaque-fixture-cursor' })
  assert.deepEqual(JSON.parse(list.content[0].text), list.structuredContent)
  const proposal = { locationId: 'demo', title: 'Synthetic proposal', summary: 'Review window signage.', evidence }
  mcp.send({
    id: 3, method: 'tools/call', params: {
      name: 'create_proposal', arguments: { ...proposal, idempotencyKey: key },
    },
  })
  assert.deepEqual((await mcp.receive()).result.structuredContent, {
    data: { id: 'proposal-1', status: 'pending', provenance: 'first_party' },
  })
  assert.deepEqual(requests[1], {
    method: 'POST', url: `${api}/proposals`, token: `Bearer ${token}`, key, body: proposal,
  })
  await mcp.close()
})

test('MCP returns safe tool errors on missing endpoints and supports older text results', { timeout: 10_000 }, async (t) => {
  const { env, requests } = await fixture(t, () => [
    404, { error: { code: 'ENDPOINT_UNAVAILABLE', message: `Unexpected ${token}` } },
  ])
  const mcp = await session(t, env)
  mcp.send(initialization('2024-11-05'))
  assert.equal((await mcp.receive()).result.protocolVersion, '2024-11-05')
  mcp.send({ method: 'notifications/initialized' })
  mcp.send({ id: 1, method: 'tools/call', params: { name: 'audit', arguments: { locationId: 'demo' } } })
  const reply = await mcp.receive()
  assert.equal(reply.result.isError, true)
  assert.equal(reply.result.structuredContent, undefined)
  assert.equal(JSON.parse(reply.result.content[0].text).error.status, 404)
  assert.ok(!reply.result.content[0].text.includes(token))
  assert.deepEqual(requests.map(({ url }) => url), [`${api}/locations/demo/audit`])
  await mcp.close()
})
