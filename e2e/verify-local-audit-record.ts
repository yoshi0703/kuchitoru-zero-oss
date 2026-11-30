import assert from 'node:assert/strict'

type Call = <T>(path: string, expected: number, options: {
  method?: string; bearer: string; key?: string; payload?: Record<string, unknown>
}) => Promise<T>

type Receipt = { id: string; revision: string; completedAt: string; statuses: Record<string, string>; notificationRequested: boolean }
type Evidence = { data: { editor: { revision: string; settingsVersion: string } } }

export async function verifyLocalAuditRecord(call: Call, bearer: string, storeId: string) {
  const path = `/functions/v1/meo-api/v1/stores/${storeId}/local-audit`
  const storeName = 'Synthetic audit evidence'
  const saved = await call<Evidence>(path, 200, { bearer, method: 'PUT', key: crypto.randomUUID(), payload: {
    expectedRevision: null, nap: { name: storeName }, jsonLd: { name: storeName }, verifySettings: false, attested: true,
  } })
  const { revision, settingsVersion } = saved.data.editor
  const runs = `${path}/runs`
  const initial = await call<{ data: { receipt: Receipt | null } }>(runs, 200, { bearer })
  assert.equal(initial.data.receipt, null)
  const payload = { revision, settingsVersion, confirmed: false, destinationId: null }
  const request = { bearer, method: 'POST', key: crypto.randomUUID(), payload }
  const { data } = await call<{ data: Receipt }>(runs, 200, request)
  assert.equal(data.revision, revision)
  assert.match(data.id, /^[0-9a-f-]{36}$/i)
  assert.equal(data.notificationRequested, false)
  assert.equal(data.statuses.name, 'match')
  assert.equal(data.statuses.ai_visibility, 'unknown')
  assert.equal(Object.keys(data.statuses).length, 9)
  assert.ok(!JSON.stringify(data).includes(storeName))
  const replay = await call<{ data: Receipt }>(runs, 200, request)
  assert.deepEqual(replay.data, data)
  const reopened = await call<{ data: { receipt: Receipt } }>(runs, 200, { bearer })
  assert.deepEqual(reopened.data.receipt, data)
  await call(runs, 409, { ...request, key: crypto.randomUUID() })
  await call(runs, 400, { ...request, payload: { ...payload, statuses: { ai_visibility: 'match' } } })
}
