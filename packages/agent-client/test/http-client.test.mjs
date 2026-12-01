import assert from 'node:assert/strict'
import test from 'node:test'
import { loadCredentials, normalizeOrigin } from '../src/config.mjs'
import { callDeveloperApi } from '../src/http-client.mjs'
import {
  api, artifactRecord, draftRecord, evidence, feedbackRecord, firstParty, fixture, ids, key,
  locationRecord, one, page, timestamp, token,
} from './fixture.mjs'

test('the HTTP registry routes every read and write to the Developer API', async (t) => {
  const location = { locationId: ids.location }
  const write = { ...location, idempotencyKey: key }
  const body = { title: 'Synthetic title', summary: 'Synthetic summary', evidence }
  const path = `/locations/${ids.location}`
  const cases = [
    ['locations', {}, '/locations', page([])],
    ['location', location, path, one(locationRecord(ids.location))],
    ['feedback', location, `${path}/feedback`, page([feedbackRecord()])],
    ['feedback_analysis', location, `${path}/feedback/analysis`, one(firstParty('qr_survey', {
      feedbackCount: 2, ratedCount: 2, averageRating: 4.5, lowRatingCount: 0, highRatingCount: 2,
      summary: 'Two shared responses', themes: [],
    }))],
    ['store_comparison', { groupId: ids.otherLocation, cursor: 'next=', limit: 2 },
      `/store-comparison?cursor=next%3D&limit=2&groupId=${ids.otherLocation}`,
      page([{ id: ids.location, feedbackCount: 0, ratedCount: 0, averageRating: null }])],
    ['rankings', location, `${path}/rankings`, page([firstParty('manual_first_party', {
      id: ids.feedback, keyword: 'café', rank: null, unknown: true, observedAt: timestamp,
      sourceUrl: 'https://owned.example/observation',
    })])],
    ['audit', location, `${path}/audit`, one(firstParty('first_party_diagnosis', {
      id: ids.location, summary: 'Coverage is incomplete', findings: [], updatedAt: timestamp, unknown: true,
      checks: [{ metric: 'hours', state: 'unknown', unknown: true, evidenceId: null, observedAt: null }],
    }))],
    ['improvements', location, `${path}/improvements`, page([firstParty('first_party_diagnosis', {
      id: ids.feedback, title: 'Review hours', summary: 'First-party observation', status: 'suggested', evidence,
    })])],
    ['history', location, `${path}/history`, page([firstParty('qr_survey', {
      id: ids.history, kind: 'qr_survey', status: 'recorded', createdAt: timestamp,
    })])],
    ['proposal', { ...location, proposalId: ids.proposal }, `${path}/proposals/${ids.proposal}`,
      one(artifactRecord('proposal'))],
    ['proposal', { ...location, proposalId: ids.proposal }, `${path}/proposals/${ids.proposal}`,
      one(firstParty('developer_proposal', {
        id: ids.proposal, ...location, kind: 'verify_location_status', status: 'proposed',
      }))],
    ['create_draft', { ...write, type: 'review_reply', evidence }, `${path}/drafts`, one(draftRecord('review_reply'))],
    ['create_draft', { ...write, type: 'post', evidence }, `${path}/drafts`,
      one(draftRecord('post', 'Synthetic business post', ids.post))],
    ['create_proposal', { ...write, ...body }, `${path}/proposals`, one(artifactRecord('proposal'))],
    ['create_report', { ...write, ...body }, `${path}/reports`, one(artifactRecord('report'))],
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
  const record = locationRecord(ids.location)
  const responses = [
    one({ ...record, status: undefined }),
    one({ ...record, provenance: undefined }),
    one({ ...record, provenance: 'first_party' }),
    one({ ...record, provenance: { ...record.provenance, firstParty: false } }),
    one({ ...record, provenance: { ...record.provenance, unknown: true } }),
    one(locationRecord(ids.otherLocation)),
  ]
  const { env } = await fixture(t, (_, count) => responses[count - 1])
  for (let index = 0; index < responses.length; index++) {
    await assert.rejects(callDeveloperApi(() => loadCredentials(env), 'location', { locationId: ids.location }), {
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
    page([feedbackRecord({ provenance: undefined, text: 'Missing provenance.' })]),
    page([feedbackRecord({ provenance: 'gbp', text: 'Third-party text.' })]),
    page([feedbackRecord({ provenance: 'unknown', text: 'Unknown text.' })]),
    page([feedbackRecord({ source: 'gbp', text: 'Mislabeled third-party text.' })]),
    page([feedbackRecord({ unknown: true, text: 'Unknown source text.' })]),
    one([feedbackRecord()]),
    [200, { data: [], nextCursor: 123 }],
    [200, { data: [], nextCursor: null, error: { code: 'BAD_RESPONSE', message: 'Mixed envelope' } }],
    page([feedbackRecord({ text: token })]),
    [307, {}, { location: `${destination.origin}/redirected` }],
  ]
  const { env, requests } = await fixture(t, (_, count) => responses[count - 1])
  for (let index = 0; index < responses.length; index++) {
    await assert.rejects(callDeveloperApi(() => loadCredentials(env), 'feedback', { locationId: ids.location }), {
      code: index === responses.length - 1 ? 'REDIRECT_BLOCKED' : 'INVALID_RESPONSE',
    })
  }
  await assert.rejects(callDeveloperApi(() => loadCredentials(env), 'constructor', {}), { code: 'UNKNOWN_OPERATION' })
  assert.equal(destination.requests.length, 0)
  assert.equal(requests.length, responses.length)
  assert.ok(requests.every((request) => request.url === `${api}/locations/${ids.location}/feedback`))
  assert.equal(normalizeOrigin('https://operator.invalid/'), 'https://operator.invalid')
  assert.equal(normalizeOrigin('http://[::1]:8080'), 'http://[::1]:8080')
})
