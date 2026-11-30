import assert from 'node:assert/strict'
import { chmod, readFile, stat, symlink, writeFile } from 'node:fs/promises'
import test from 'node:test'
import { api, cli, evidence, fixture, key, locationRecord, one, page, token } from './fixture.mjs'

test('CLI discovers operations, saves a private origin-bound token, paginates, and logs out', async (t) => {
  const cursor = 'a+/= &'
  const { origin, env, requests } = await fixture(t, (_, count) =>
    count === 1 ? page([{ ...locationRecord('demo'), name: 'Unverified profile field' }], cursor) : page([]), { saved: false })

  const discovery = await cli(env, ['operations'])
  assert.equal(discovery.code, 0)
  const definitions = JSON.parse(discovery.out).data
  assert.equal(definitions.length, 12)
  assert.ok(definitions.every((tool) => tool.outputSchema?.type === 'object'))
  const help = await cli(env, ['feedback-analysis', '--help'])
  assert.equal(JSON.parse(help.out).data.name, 'get_feedback_analysis')
  const unknown = await cli(env, ['locations'])
  assert.equal(JSON.parse(unknown.err).error.code, 'AUTH_REQUIRED')
  assert.equal(requests.length, 0)

  const login = await cli(env, ['auth', 'login', '--origin', origin, '--token-stdin'], `${token}\r\n`)
  assert.deepEqual(JSON.parse(login.out), { data: { origin, saved: true } })
  assert.equal(login.err, '')
  assert.equal((await stat(env.KUCHITORU_CONFIG)).mode & 0o777, 0o600)
  assert.deepEqual(JSON.parse(await readFile(env.KUCHITORU_CONFIG, 'utf8')), { origin, token })

  const first = await cli(env, ['locations', '--limit', '4'])
  assert.deepEqual(JSON.parse(first.out), {
    data: [locationRecord('demo')], nextCursor: cursor,
  })
  const second = await cli(env, ['locations', '--cursor', cursor])
  assert.deepEqual(JSON.parse(second.out), { data: [], nextCursor: null })
  assert.deepEqual(requests.map((request) => [request.url, request.token, request.key]), [
    [`${api}/locations?limit=4`, `Bearer ${token}`, undefined],
    [`${api}/locations?cursor=a%2B%2F%3D+%26`, `Bearer ${token}`, undefined],
  ])
  const logout = await cli(env, ['auth', 'logout'])
  assert.equal(logout.code, 0)
  await assert.rejects(stat(env.KUCHITORU_CONFIG), { code: 'ENOENT' })
})

test('CLI rejects insecure origins, token input, credentials, and operation options', async (t) => {
  const { env, origin, requests } = await fixture(t, () => page([]))
  for (const invalidOrigin of [
    'http://192.0.2.1', 'https://operator.invalid/api', 'https://operator.invalid/%2e',
    'https://operator.invalid?query=1', 'https://operator.invalid#fragment',
    'https://user:password@operator.invalid', 'https://operator.invalid\\path',
  ]) {
    const response = await cli(env, ['auth', 'login', '--origin', invalidOrigin, '--token-stdin'], token)
    assert.equal(JSON.parse(response.err).error.code, 'INVALID_ORIGIN')
    assert.ok(!response.err.includes(invalidOrigin))
  }
  const invalidToken = await cli(env, ['auth', 'login', '--origin', origin, '--token-stdin'], `${token}\n\n`)
  assert.equal(JSON.parse(invalidToken.err).error.code, 'INVALID_TOKEN')
  assert.ok(!invalidToken.err.includes(token))
  for (const args of [
    ['location', '--location-id', '..'], ['location', '--location-id', 'demo\n'],
    ['location', '--location-id', 'a%2fb'], ['locations', '--limit', '1.4'],
    ['locations', '--limit', '0'], ['locations', '--origin', 'https://other.invalid'],
    ['provider-call'], ['publish'], ['locations', '--token', token],
  ]) {
    const result = await cli(env, args)
    assert.equal(result.code, 2)
    assert.ok(!result.err.includes(token))
  }

  await chmod(env.KUCHITORU_CONFIG, 0o644)
  assert.equal(JSON.parse((await cli(env, ['locations'])).err).error.code, 'INSECURE_CONFIG')
  const linked = `${env.KUCHITORU_CONFIG}.link`
  await chmod(env.KUCHITORU_CONFIG, 0o600)
  await symlink(env.KUCHITORU_CONFIG, linked)
  assert.equal((await cli({ ...env, KUCHITORU_CONFIG: linked }, ['locations'])).code, 1)
  assert.equal(requests.length, 0)
})

test('CLI validates draft evidence and participation before mutation, and preserves literal review text', async (t) => {
  const visitorText = '  I liked the window seat.\nSynthetic fixture.  '
  const input = { type: 'review', locationId: 'demo', evidence, visitorParticipating: true, visitorText, idempotencyKey: key }
  const { env, requests } = await fixture(t, (_, count) => one({
    id: 'draft-1', type: 'review', provenance: 'first_party',
    text: count === 1 ? visitorText : 'Rewritten customer quote.',
    rawProviderResponse: { review: 'external' },
  }))
  for (const invalid of [
    { ...input, locationId: undefined },
    { ...input, visitorParticipating: false },
    { ...input, visitorText: undefined },
    { ...input, evidence: [] },
    { ...input, evidence: [{ id: 'feedback-1', source: 'gbp' }] },
    { ...input, evidence: [{ id: 'feedback-1', source: 'unknown' }] },
    { ...input, evidence: [{ id: 'feedback-1' }] },
    { ...input, type: 'post' },
    { ...input, idempotencyKey: undefined },
    { ...input, idempotencyKey: `${key}\n` },
    { ...input, publish: true },
  ]) {
    const response = await cli(env, ['create-draft', '--input', '-'], JSON.stringify(invalid))
    assert.equal(response.code, 2)
  }
  assert.equal(requests.length, 0)
  const result = await cli(env, ['create-draft', '--input', '-'], JSON.stringify(input))
  assert.deepEqual(JSON.parse(result.out), {
    data: { id: 'draft-1', type: 'review', provenance: 'first_party', text: visitorText },
  })
  const body = { type: 'review', evidence, visitorParticipating: true, visitorText }
  assert.deepEqual(requests[0], {
    method: 'POST', url: `${api}/locations/demo/drafts`, token: `Bearer ${token}`, key, body,
  })
  const rejected = await cli(env, ['create-draft', '--input', '-'], JSON.stringify(input))
  assert.equal(JSON.parse(rejected.err).error.code, 'INVALID_RESPONSE')
  assert.ok(!rejected.err.includes('Rewritten'))
})

test('CLI accepts a JSON mutation file and blocks an embedded bearer credential', async (t) => {
  const { env, requests } = await fixture(t, () => one({ id: 'report-1', provenance: 'first_party' }))
  const inputPath = `${env.KUCHITORU_CONFIG}.input`
  const body = { title: 'Synthetic report', summary: 'One recorded observation.', evidence }
  const input = { ...body, locationId: 'demo', idempotencyKey: key }
  await writeFile(inputPath, JSON.stringify({ ...input, summary: token }))
  const rejected = await cli(env, ['create-report', '--input', inputPath])
  assert.equal(JSON.parse(rejected.err).error.code, 'INVALID_ARGUMENTS')
  assert.ok(!rejected.err.includes(token))
  assert.equal(requests.length, 0)

  await writeFile(inputPath, JSON.stringify(input))
  const result = await cli(env, ['create-report', '--input', inputPath])
  assert.deepEqual(JSON.parse(result.out), { data: { id: 'report-1', provenance: 'first_party' } })
  assert.deepEqual(requests[0], {
    method: 'POST', url: `${api}/locations/demo/reports`, token: `Bearer ${token}`, key, body,
  })
})

test('CLI requires a location for proposal lookup and keeps each lookup store-scoped', async (t) => {
  const result = { id: 'proposal-1', provenance: 'first_party' }
  const { env, requests } = await fixture(t, () => one(result))
  assert.equal((await cli(env, ['proposal', '--proposal-id', result.id])).code, 2)
  assert.equal(requests.length, 0)
  for (const locationId of ['demo-a', 'demo-b']) {
    const reply = await cli(env, ['proposal', '--location-id', locationId, '--proposal-id', result.id])
    assert.deepEqual(JSON.parse(reply.out), { data: result })
  }
  assert.deepEqual(requests.map(({ url }) => url), [
    `${api}/locations/demo-a/proposals/proposal-1`,
    `${api}/locations/demo-b/proposals/proposal-1`,
  ])
})
