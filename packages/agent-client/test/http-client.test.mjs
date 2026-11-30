import assert from 'node:assert/strict'
import test from 'node:test'
import { loadCredentials, normalizeOrigin } from '../src/config.mjs'
import { callDeveloperApi } from '../src/http-client.mjs'
import { api, evidence, fixture, key, locationRecord, one, page, token } from './fixture.mjs'

test('the HTTP registry routes every read and write to the Developer API', async (t) => {
  const location = { locationId: 'demo' }
  const write = { ...location, idempotencyKey: key }
  const body = { title: 'Synthetic title', summary: 'Synthetic summary', evidence }
  const firstParty = { provenance: 'first_party' }
  const cases = [
    ['locations', {}, '/locations', page([])],
    ['location', location, '/locations/demo', one(locationRecord('demo'))],
    ['feedback', location, '/locations/demo/feedback', page([{ id: 'feedback-1', ...firstParty }])],
    ['feedback_analysis', location, '/locations/demo/feedback/analysis', one(firstParty)],
    ['rankings', location, '/locations/demo/rankings', page([{ keyword: 'café', rank: 4, ...firstParty }])],
    ['audit', location, '/locations/demo/audit', one(firstParty)],
    ['improvements', location, '/locations/demo/improvements', page([{ id: 'item-1', ...firstParty }])],
    ['history', location, '/locations/demo/history', page([{ id: 'event-1' }])],
    ['proposal', { ...location, proposalId: 'proposal-1' }, '/locations/demo/proposals/proposal-1',
      one({ id: 'proposal-1', ...firstParty })],
    ['create_draft', { ...write, type: 'review_reply', evidence }, '/locations/demo/drafts',
      one({ id: 'draft-1', type: 'review_reply', ...firstParty })],
    ['create_draft', { ...write, type: 'post', evidence }, '/locations/demo/drafts',
      one({ id: 'draft-2', type: 'post', ...firstParty })],
    ['create_proposal', { ...write, ...body }, '/locations/demo/proposals', one({ id: 'proposal-1', ...firstParty })],
    ['create_report', { ...write, ...body }, '/locations/demo/reports', one({ id: 'report-1', ...firstParty })],
  ]
  const { env, requests } = await fixture(t, (_, count) => cases[count - 1][3])
  for (const [index, [name, args, path, [, result]]] of cases.entries()) {
    assert.deepEqual(await callDeveloperApi(() => loadCredentials(env), name, args), result)
    const { idempotencyKey, ...fields } = args
    delete fields.locationId
    assert.deepEqual(requests[index], {
      method: idempotencyKey ? 'POST' : 'GET', url: api + path, token: `Bearer ${token}`,
      body: idempotencyKey ? fields : undefined, key: idempotencyKey,
    })
  }
})

test('location projection requires status and structured first-party registry provenance', async (t) => {
  const record = locationRecord('demo')
  const responses = [
    one({ ...record, status: undefined }),
    one({ ...record, provenance: undefined }),
    one({ ...record, provenance: 'first_party' }),
    one({ ...record, provenance: { ...record.provenance, firstParty: false } }),
    one({ ...record, provenance: { ...record.provenance, unknown: true } }),
  ]
  const { env } = await fixture(t, (_, count) => responses[count - 1])
  for (let index = 0; index < responses.length; index++) {
    await assert.rejects(callDeveloperApi(() => loadCredentials(env), 'location', { locationId: 'demo' }), {
      code: 'INVALID_RESPONSE',
    })
  }
})

test('HTTP failures preserve status and Retry-After without disclosing raw messages or retrying', async (t) => {
  const statuses = [401, 403, 404, 409, 422, 429, 429, 405, 501]
  const { env, requests } = await fixture(t, (_, count) => [
    statuses[count - 1],
    { error: { code: 'TEST_API_ERROR', message: `Error contained ${token}` } },
    count === 6 ? { 'retry-after': '30' } :
      count === 7 ? { 'retry-after': 'Wed, 21 Oct 2037 07:28:00 GMT' } : {},
  ])
  for (const [index, status] of statuses.entries()) {
    await assert.rejects(callDeveloperApi(() => loadCredentials(env), 'locations', {}), (error) => {
      assert.equal(error.details.status, status)
      assert.equal(error.code, 'TEST_API_ERROR')
      assert.ok(!error.message.includes(token))
      assert.equal(error.details.retryAfter, index === 5 ? '30' :
        index === 6 ? 'Wed, 21 Oct 2037 07:28:00 GMT' : undefined)
      return true
    })
  }
  assert.equal(requests.length, statuses.length)
  assert.ok(requests.every((request) => request.url === `${api}/locations`))
})

test('HTTP fails closed for unsafe responses, unexpected envelopes, redirects, and unknown operations', async (t) => {
  const destination = await fixture(t, () => page([]))
  const responses = [
    page([{ id: 'fixture', text: 'Missing provenance.' }]),
    page([{ id: 'fixture', provenance: 'gbp', text: 'Third-party text.' }]),
    page([{ id: 'fixture', provenance: 'unknown', text: 'Unknown text.' }]),
    one([{ id: 'fixture', provenance: 'first_party' }]),
    [200, { data: [], nextCursor: 123 }],
    [200, { data: [], nextCursor: null, error: { code: 'BAD_RESPONSE', message: 'Mixed envelope' } }],
    page([{ id: 'fixture', provenance: 'first_party', text: token }]),
    [307, {}, { location: `${destination.origin}/redirected` }],
  ]
  const { env, requests } = await fixture(t, (_, count) => responses[count - 1])
  for (let index = 0; index < responses.length; index++) {
    await assert.rejects(callDeveloperApi(() => loadCredentials(env), 'feedback', { locationId: 'demo' }), {
      code: index === responses.length - 1 ? 'REDIRECT_BLOCKED' : 'INVALID_RESPONSE',
    })
  }
  await assert.rejects(callDeveloperApi(() => loadCredentials(env), 'constructor', {}), { code: 'UNKNOWN_OPERATION' })
  assert.equal(destination.requests.length, 0)
  assert.equal(requests.length, responses.length)
  assert.ok(requests.every((request) => request.url === `${api}/locations/demo/feedback`))
  assert.equal(normalizeOrigin('https://operator.invalid/'), 'https://operator.invalid')
  assert.equal(normalizeOrigin('http://[::1]:8080'), 'http://[::1]:8080')
})
