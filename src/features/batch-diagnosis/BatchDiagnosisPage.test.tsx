import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, expect, test, vi } from 'vitest'
import { I18nProvider } from '../../shared/i18n'
import { LOCALE_STORAGE_KEY } from '../../shared/i18n/locale'
import { BatchDiagnosisPage } from './BatchDiagnosisPage'

const { rpc, request, historyRequest, identity } = vi.hoisted(() => ({
  rpc: vi.fn(),
  request: vi.fn(),
  historyRequest: vi.fn(),
  identity: { id: 'synthetic-owner' },
}))
vi.mock('../../shared/api/supabase', () => ({ supabase: { rpc } }))
vi.mock('../auth/auth-context', () => ({ useAuth: () => ({ user: { id: identity.id } }) }))

const storeId = 'ba700000-0000-4000-8000-000000000011'
const unknownId = 'ba700000-0000-4000-8000-000000000012'
const deniedId = 'ba700000-0000-4000-8000-000000000013'
const nextId = 'ba700000-0000-4000-8000-000000000014'
const chunkId = 'ba700000-0000-4000-8400-000000000001'
const nextChunk = 'ba700000-0000-4000-8400-000000000002'
const success = {
  storeId,
  name: 'Synthetic store',
  status: 'success',
  report: {
    feedback: { feedbackCount: 2, ratedCount: 1, averageRating: 4 },
    checks: [{
      metric: 'hours', state: 'missing', evidenceId: 'ba700000-0000-4000-8300-000000000001',
      observedAt: '2026-11-01T00:00:00+00:00',
    }],
  },
}
const ok = (data: unknown) => ({ data, error: null })

function renderBatch(locale: 'en' | 'ja' = 'en', path = '/dashboard/batch-diagnosis') {
  localStorage.setItem(LOCALE_STORAGE_KEY, locale)
  const client = new QueryClient()
  const view = () => (
    <MemoryRouter initialEntries={[path]}>
      <I18nProvider>
        <QueryClientProvider client={client}><BatchDiagnosisPage /></QueryClientProvider>
      </I18nProvider>
    </MemoryRouter>
  )
  const result = render(view())
  return () => result.rerender(view())
}

beforeEach(() => {
  identity.id = 'synthetic-owner'
  historyRequest.mockResolvedValue(ok({ runId: null, chunks: [], nextCursor: null }))
  rpc.mockImplementation((method: string) => ({ abortSignal: method === 'batch_diagnosis_history' ? historyRequest : request }))
})

test('processes each paged chunk and preserves the key when a write response is lost', async () => {
  request
    .mockResolvedValueOnce(ok({ storeIds: [storeId, unknownId, deniedId], nextCursor: deniedId }))
    .mockRejectedValueOnce(new Error('lost response'))
    .mockResolvedValueOnce(ok({ chunkId }))
    .mockResolvedValueOnce(ok({ storeIds: [nextId], nextCursor: null }))
    .mockResolvedValueOnce(ok({ chunkId: nextChunk }))
    .mockResolvedValueOnce(ok({ chunkId, items: [success,
      { storeId: unknownId, status: 'unknown' }, { storeId: deniedId, status: 'denied' }] }))
    .mockResolvedValueOnce(ok({ chunkId: nextChunk, items: [{ ...success, storeId: nextId, name: 'Next store' }] }))
  renderBatch()
  fireEvent.click(screen.getByRole('button', { name: 'Generate all store reports' }))
  expect(await screen.findByRole('link', { name: 'Synthetic store' })).toHaveAttribute('href', `/dashboard/stores/${storeId}`)
  expect(screen.getByRole('link', { name: 'Next store' })).toBeVisible()
  expect(screen.getByText('Unknown')).toBeVisible()
  expect(screen.getByText('Access denied')).toBeVisible()
  expect(screen.getAllByRole('link', { name: 'View store evidence' })[0]).toHaveAttribute('href', `/dashboard/stores/${storeId}/developer-evidence`)
  const writes = rpc.mock.calls.filter(([method]) => method === 'batch_diagnosis_generate')
  expect(writes[0]).toEqual(writes[1])
  const keys = writes.map(([, params]) => params.p_run)
  expect(keys).toHaveLength(3)
  expect(new Set(keys).size).toBe(1)
  expect(rpc).toHaveBeenCalledWith('batch_diagnosis_stores', { p_after: deniedId, p_group: null })
  expect(rpc).toHaveBeenCalledWith('batch_diagnosis_generate', { p_store_ids: [nextId], p_key: expect.any(String), p_group: null, p_run: expect.any(String) })
})

test('withdrawal and denial remove prior reports on reread, and actor changes clear the run', async () => {
  request
    .mockResolvedValueOnce(ok({ storeIds: [storeId, nextId], nextCursor: null }))
    .mockResolvedValueOnce(ok({ chunkId }))
    .mockResolvedValueOnce(ok({ chunkId, items: [success, { ...success, storeId: nextId, name: 'Removed store' }] }))
    .mockResolvedValueOnce(ok({ chunkId, items: [
      { storeId, status: 'unknown' }, { storeId: nextId, status: 'denied' },
    ] }))
  const refreshIdentity = renderBatch('ja')
  fireEvent.click(screen.getByRole('button', { name: '全店舗のレポートを作成' }))
  expect(await screen.findByRole('link', { name: 'Synthetic store' })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '権限と根拠を再確認' }))
  expect(await screen.findByText('不明')).toBeVisible()
  expect(screen.getByText('閲覧不可')).toBeVisible()
  expect(screen.queryByRole('link', { name: 'Synthetic store' })).toBeNull()
  expect(screen.queryByRole('link', { name: 'Removed store' })).toBeNull()
  expect(screen.queryByText('平均評価（5点満点）')).toBeNull()
  identity.id = 'synthetic-other-tenant'
  refreshIdentity()
  expect(screen.queryByText('閲覧不可')).toBeNull()
  expect(request).toHaveBeenCalledTimes(4)
  expect(historyRequest).toHaveBeenCalledTimes(2)
})

test('continues to a later chunk when both attempts for an earlier chunk fail', async () => {
  request
    .mockResolvedValueOnce(ok({ storeIds: [storeId], nextCursor: storeId }))
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockRejectedValueOnce(new Error('still unavailable'))
    .mockResolvedValueOnce(ok({ storeIds: [nextId], nextCursor: null }))
    .mockResolvedValueOnce(ok({ chunkId: nextChunk }))
    .mockResolvedValueOnce(ok({ chunkId: nextChunk, items: [{ ...success, storeId: nextId, name: 'Next store' }] }))
  renderBatch()
  fireEvent.click(screen.getByRole('button', { name: 'Generate all store reports' }))
  expect(await screen.findByRole('link', { name: 'Next store' })).toBeVisible()
  expect(screen.getByText('Unknown')).toBeVisible()
})


test('generates within the group carried by the comparison link', async () => {
  const group = 'ba700000-0000-4000-8000-000000000091'
  request.mockResolvedValueOnce(ok({ storeIds: [storeId], nextCursor: null }))
    .mockResolvedValueOnce(ok({ chunkId }))
    .mockResolvedValueOnce(ok({ chunkId, items: [success] }))
  renderBatch('en', '/dashboard/batch-diagnosis?group=' + group)
  fireEvent.click(screen.getByRole('button', { name: 'Generate reports for this group' }))
  expect(await screen.findByRole('link', { name: 'Synthetic store' })).toBeVisible()
  expect(rpc).toHaveBeenCalledWith('batch_diagnosis_stores', { p_after: null, p_group: group })
  expect(rpc).toHaveBeenCalledWith('batch_diagnosis_generate', {
    p_store_ids: [storeId], p_key: expect.any(String), p_group: group, p_run: expect.any(String),
  })
})

test('restores completed reports on a fresh page using only current authorized history', async () => {
  const group = 'ba700000-0000-4000-8000-000000000091'
  const runId = 'ba700000-0000-4000-8400-000000000077'
  historyRequest.mockResolvedValueOnce(ok({ runId, chunks: [{ chunkId, storeIds: [storeId] }], nextCursor: chunkId }))
    .mockResolvedValueOnce(ok({ runId, chunks: [{ chunkId: nextChunk, storeIds: [] }], nextCursor: null }))
  request.mockResolvedValueOnce(ok({ chunkId, items: [success] }))
  const switchUser = renderBatch('en', '/dashboard/batch-diagnosis?group=' + group)
  expect(await screen.findByRole('link', { name: 'Synthetic store' })).toBeVisible()
  expect(rpc).toHaveBeenCalledWith('batch_diagnosis_history', { p_group: group, p_run: runId, p_after: chunkId })
  expect(rpc).not.toHaveBeenCalledWith('batch_diagnosis_read', { p_chunk: nextChunk })
  expect(rpc.mock.calls.some(([method]) => method === 'batch_diagnosis_generate')).toBe(false)
  identity.id = 'another-account'
  switchUser()
  expect(screen.queryByRole('link', { name: 'Synthetic store' })).toBeNull()
})
