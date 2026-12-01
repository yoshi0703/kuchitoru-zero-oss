import assert from 'node:assert/strict'
import test from 'node:test'
import { validate } from '../src/schema.mjs'
import { api, artifactRecord, draftRecord, evidence, fixture, ids, key, locationRecord, mcpSession, one, page, token } from './fixture.mjs'

const initialization = (protocolVersion) => ({
  id: 'init', method: 'initialize', params: {
    protocolVersion, capabilities: {}, clientInfo: { name: 'synthetic-mcp-test', version: '1' },
  },
})

test('MCP negotiates and gates the handshake, lists schemas, and executes only valid operations', { timeout: 10_000 }, async (t) => {
  const { env, requests } = await fixture(t, (req) => {
    if (req.url.startsWith(`${api}/locations?`)) return page([locationRecord(ids.location)], 'opaque-fixture-cursor')
    if (req.url.includes('/proposals')) return one({
      ...artifactRecord('proposal'), status: req.method === 'GET' ? 'approved' : 'proposed',
    })
    if (req.url.endsWith('/drafts')) return one(draftRecord('post'))
    return [404, { error: { code: 'ENDPOINT_UNAVAILABLE', message: `Unexpected ${token}` } }]
  })
  const mcp = mcpSession(t, env)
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
    'list_locations', 'get_location', 'list_feedback', 'get_feedback_analysis', 'list_store_comparison', 'list_rankings', 'get_location_audit',
    'list_improvements', 'list_location_history', 'create_draft', 'create_proposal', 'create_report', 'get_proposal',
  ])
  assert.ok(tools.every(({ inputSchema }) => inputSchema.oneOf
    ? inputSchema.oneOf.every((variant) => variant.additionalProperties === false)
    : inputSchema.additionalProperties === false))
  assert.ok(tools.every((tool) => tool.outputSchema.type === 'object' && tool.outputSchema.additionalProperties === false))
  assert.deepEqual(tools.find((tool) => tool.name === 'list_locations').outputSchema.required, ['data', 'nextCursor'])
  assert.deepEqual(tools.find((tool) => tool.name === 'get_proposal').outputSchema.required, ['data'])
  assert.equal(tools.find((tool) => tool.name === 'create_proposal').annotations.readOnlyHint, false)

  for (const [name, args] of [
    ['execute_proposal', { proposalId: ids.proposal }], ['constructor', {}],
    ['get_location', { locationId: ids.location, provider: 'gbp' }], ['list_locations', null],
    ['list_locations', { limit: '3' }], ['get_proposal', { proposalId: ids.proposal }],
    ['locations', {}], ['create_draft', { locationId: ids.location, type: 'review', evidence, idempotencyKey: key }],
  ]) {
    mcp.send({ id: 'bad', method: 'tools/call', params: { name, arguments: args } })
    assert.equal((await mcp.receive()).error.code, -32602)
  }
  assert.equal(requests.length, 0)

  mcp.send({ id: 2, method: 'tools/call', params: { name: 'list_locations', arguments: { limit: 3 } } })
  const list = (await mcp.receive()).result
  assert.deepEqual(list.structuredContent, { data: [locationRecord(ids.location)], nextCursor: 'opaque-fixture-cursor' })
  assert.deepEqual(JSON.parse(list.content[0].text), list.structuredContent)
  assert.deepEqual(validate(tools.find((tool) => tool.name === 'list_locations').outputSchema, list.structuredContent),
    list.structuredContent)
  const proposal = { title: 'Synthetic proposal', summary: 'Review window signage.', evidence }
  mcp.send({
    id: 3, method: 'tools/call', params: {
      name: 'create_proposal', arguments: { ...proposal, locationId: ids.location, idempotencyKey: key },
    },
  })
  assert.deepEqual((await mcp.receive()).result.structuredContent, {
    data: artifactRecord('proposal'),
  })
  assert.deepEqual(requests[1], {
    method: 'POST', url: `${api}/locations/${ids.location}/proposals`, token: `Bearer ${token}`, key, body: proposal,
  })
  mcp.send({ id: 4, method: 'tools/call', params: {
    name: 'get_proposal', arguments: { locationId: ids.location, proposalId: ids.proposal },
  } })
  const status = (await mcp.receive()).result
  assert.deepEqual(status.structuredContent, { data: { ...artifactRecord('proposal'), status: 'approved' } })
  assert.deepEqual(validate(tools.find((tool) => tool.name === 'get_proposal').outputSchema, status.structuredContent),
    status.structuredContent)
  assert.equal(requests[2].url, `${api}/locations/${ids.location}/proposals/${ids.proposal}`)
  mcp.send({ id: 5, method: 'tools/call', params: {
    name: 'create_draft', arguments: { locationId: ids.location, type: 'post', evidence, idempotencyKey: key },
  } })
  assert.deepEqual((await mcp.receive()).result.structuredContent,
    { data: draftRecord('post') })
  assert.deepEqual(requests[3], {
    method: 'POST', url: `${api}/locations/${ids.location}/drafts`, token: `Bearer ${token}`, key, body: { type: 'post', evidence },
  })
  mcp.send({ id: 6, method: 'tools/call', params: { name: 'get_location_audit', arguments: { locationId: ids.location } } })
  const unavailable = (await mcp.receive()).result
  assert.equal(unavailable.isError, true)
  assert.equal(unavailable.structuredContent, undefined)
  assert.equal(JSON.parse(unavailable.content[0].text).error.status, 404)
  assert.deepEqual(requests.slice(4).map(({ url }) => url), [`${api}/locations/${ids.location}/audit`])
  await mcp.close()
})

test('MCP returns safe tool errors on missing endpoints and supports older text results', { timeout: 10_000 }, async (t) => {
  const { env, requests } = await fixture(t, (request) => request.url === `${api}/locations` ? page([]) : [
    404, { error: { code: 'ENDPOINT_UNAVAILABLE', message: `Unexpected ${token}` } },
  ])
  const mcp = mcpSession(t, env)
  mcp.send(initialization('2024-11-05'))
  assert.equal((await mcp.receive()).result.protocolVersion, '2024-11-05')
  mcp.send({ method: 'notifications/initialized' })
  mcp.send({ id: 'tools', method: 'tools/list' })
  assert.ok((await mcp.receive()).result.tools.every((tool) => !Object.hasOwn(tool, 'outputSchema')))
  mcp.send({ id: 'legacy', method: 'tools/call', params: { name: 'list_locations' } })
  const list = (await mcp.receive()).result
  assert.deepEqual(JSON.parse(list.content[0].text), { data: [], nextCursor: null })
  assert.equal(list.structuredContent, undefined)
  mcp.send({ id: 1, method: 'tools/call', params: { name: 'get_location_audit', arguments: { locationId: ids.location } } })
  const reply = await mcp.receive()
  assert.equal(reply.result.isError, true)
  assert.equal(reply.result.structuredContent, undefined)
  assert.equal(JSON.parse(reply.result.content[0].text).error.status, 404)
  assert.ok(!reply.result.content[0].text.includes(token))
  assert.deepEqual(requests.map(({ url }) => url), [`${api}/locations`, `${api}/locations/${ids.location}/audit`])
  await mcp.close()
})
