import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, expect, test, vi } from 'vitest'
import { I18nProvider } from '../../shared/i18n'
import { LOCALE_STORAGE_KEY } from '../../shared/i18n/locale'
import { AgencyComparisonPage } from './AgencyComparisonPage'

const { rpc, request, identity } = vi.hoisted(() => ({
  rpc: vi.fn(),
  request: vi.fn(),
  identity: { id: 'fixture-owner' },
}))
const { downloadTextFile } = vi.hoisted(() => ({ downloadTextFile: vi.fn() }))
vi.mock('../../shared/api/supabase', () => ({ supabase: { rpc } }))
vi.mock('../auth/auth-context', () => ({ useAuth: () => ({ user: { id: identity.id } }) }))
vi.mock('../../shared/lib/download-text-file', () => ({ downloadTextFile }))

const storeId = 'ac000000-0000-4000-8000-000000000011'
const nextStoreId = 'ac000000-0000-4000-8000-000000000012'
const groupId = 'ac000000-0000-4000-8000-000000000091'
const evidenceId = 'ac000000-0000-4000-8300-000000000001'
const store = {
  id: storeId,
  name: 'Synthetic store',
  feedbackCount: 2,
  ratedCount: 1,
  averageRating: 4,
  proposals: [{ metric: 'hours', evidenceId, observedAt: '2026-11-01T00:00:00+00:00' }],
}
const empty = { groups: [], moreGroups: false, items: [], nextCursor: null }

function renderComparison(locale: 'ja' | 'en' = 'en') {
  localStorage.setItem(LOCALE_STORAGE_KEY, locale)
  const client = new QueryClient()
  const view = (
    <MemoryRouter>
      <I18nProvider>
        <QueryClientProvider client={client}>
          <AgencyComparisonPage />
        </QueryClientProvider>
      </I18nProvider>
    </MemoryRouter>
  )
  const result = render(view)
  return { ...result, refreshIdentity: () => result.rerender(
    <MemoryRouter>
      <I18nProvider>
        <QueryClientProvider client={client}>
          <AgencyComparisonPage />
        </QueryClientProvider>
      </I18nProvider>
    </MemoryRouter>,
  ) }
}

beforeEach(() => {
  identity.id = 'fixture-owner'
  rpc.mockReturnValue({ abortSignal: request })
})

test('renders bounded consented results, evidence and store links, then pages and filters', async () => {
  const groups = [{ id: groupId, name: 'Synthetic group' }]
  request
    .mockResolvedValueOnce({ data: { ...empty, groups, items: [store], nextCursor: storeId }, error: null })
    .mockResolvedValueOnce({ data: { ...empty, groups, items: [{ ...store, id: nextStoreId, name: 'Second store' }] }, error: null })
    .mockResolvedValueOnce({ data: { ...empty, groups, items: [store] }, error: null })
  renderComparison()
  const storeLink = await screen.findByRole('link', { name: store.name })
  expect(storeLink).toHaveAttribute('href', `/dashboard/stores/${storeId}`)
  expect(screen.getByRole('link', { name: 'View store evidence' })).toHaveAttribute('href', `/dashboard/stores/${storeId}/developer-evidence`)
  expect(screen.getByText(evidenceId)).toBeVisible()
  expect(screen.getByText('Add opening hours')).toBeVisible()
  expect(rpc).toHaveBeenLastCalledWith('agency_comparison', { p_group: null, p_after: null, p_limit: 10 })

  fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
  expect(await screen.findByRole('link', { name: 'Second store' })).toBeVisible()
  expect(screen.queryByRole('link', { name: store.name })).toBeNull()
  expect(rpc).toHaveBeenLastCalledWith('agency_comparison', { p_group: null, p_after: storeId, p_limit: 10 })

  expect(screen.getByRole('link', { name: 'Diagnose all stores' })).toHaveAttribute('href', '/dashboard/batch-diagnosis')
  fireEvent.change(screen.getByRole('combobox', { name: 'Store group' }), { target: { value: groupId } })
  expect(screen.getByRole('link', { name: 'Diagnose selected group' })).toHaveAttribute('href', '/dashboard/batch-diagnosis?group=' + groupId)
  expect(await screen.findByRole('link', { name: store.name })).toBeVisible()
  expect(rpc).toHaveBeenLastCalledWith('agency_comparison', { p_group: groupId, p_after: null, p_limit: 10 })
})

test('replaces withdrawn ratings and removes a revoked store after revalidation', async () => {
  request
    .mockResolvedValueOnce({ data: { ...empty, items: [store] }, error: null })
    .mockResolvedValueOnce({ data: { ...empty, items: [{ ...store, feedbackCount: 0, ratedCount: 0, averageRating: null, proposals: [] }] }, error: null })
    .mockResolvedValueOnce({ data: empty, error: null })
  renderComparison('ja')
  expect(await screen.findByRole('heading', { name: '店舗比較' })).toBeVisible()
  const firstRow = await screen.findByRole('row', { name: /Synthetic store/ })
  expect(within(firstRow).getByText('4')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '更新' }))
  const noRatings = await screen.findByText('評価なし')
  expect(noRatings).toBeVisible()
  expect(screen.queryByText(evidenceId)).toBeNull()
  expect(screen.queryByText('4')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '更新' }))
  expect(await screen.findByText('比較できる店舗はありません')).toBeVisible()
  expect(screen.queryByRole('link', { name: store.name })).toBeNull()
})

test('never reuses another actor’s comparison and hides rows after denial', async () => {
  request
    .mockResolvedValueOnce({ data: { ...empty, items: [store] }, error: null })
    .mockResolvedValueOnce({ data: null, error: { code: '42501' } })
  const view = renderComparison()
  expect(await screen.findByRole('link', { name: store.name })).toBeVisible()
  identity.id = 'fixture-other-tenant'
  view.refreshIdentity()
  expect(screen.queryByRole('link', { name: store.name })).toBeNull()
  expect(await screen.findByText('You do not have access to this comparison.')).toBeVisible()
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2))
})

test('downloads only freshly authorized metrics for the selected group and page', async () => {
  const groups = [{ id: groupId, name: 'Synthetic group' }]
  request
    .mockResolvedValueOnce({ data: { ...empty, groups, items: [store] }, error: null })
    .mockResolvedValueOnce({ data: { ...empty, groups, items: [store], nextCursor: storeId }, error: null })
    .mockResolvedValueOnce({ data: { ...empty, groups, items: [{ ...store, id: nextStoreId }] }, error: null })
    .mockResolvedValueOnce({
      data: {
        ...empty,
        groups,
        items: [{
          ...store, id: nextStoreId, name: '=1+1, "Second"', feedbackCount: 0, ratedCount: 0, averageRating: null,
        }],
      },
      error: null,
    })
  renderComparison()
  fireEvent.change(await screen.findByRole('combobox', { name: 'Store group' }), { target: { value: groupId } })
  fireEvent.click(await screen.findByRole('button', { name: 'Next page' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Download this page’s metrics as CSV' }))

  await waitFor(() => expect(downloadTextFile).toHaveBeenCalledTimes(1))
  expect(rpc).toHaveBeenLastCalledWith('agency_comparison', { p_group: groupId, p_after: storeId, p_limit: 10 })
  const [csv, filename, type] = downloadTextFile.mock.calls[0] ?? []
  expect(filename).toBe('kuchitoru-store-comparison.csv')
  expect(type).toBe('text/csv;charset=utf-8')
  expect(csv.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/, 'UTC')).toBe(
    '\uFEFFretrieved_at_utc,group_id,store_id,store_name,consented_responses,rated_responses,average_rating_out_of_5\r\n' +
    `UTC,${groupId},${nextStoreId},"'=1+1, ""Second""",0,0,\r\n`,
  )
})

test('does not download a stale page after the export is denied or the scope changes', async () => {
  const groups = [{ id: groupId, name: 'Synthetic group' }]
  const page = { ...empty, groups, items: [store] }
  let completeDownload: (value: { data: typeof page; error: null }) => void = () => {}
  request
    .mockResolvedValueOnce({ data: page, error: null })
    .mockResolvedValueOnce({ data: null, error: { code: '42501' } })
    .mockImplementationOnce(() => new Promise((resolve) => { completeDownload = resolve }))
    .mockResolvedValueOnce({ data: empty, error: null })
  renderComparison()
  const button = await screen.findByRole('button', { name: 'Download this page’s metrics as CSV' })
  fireEvent.click(button)
  expect(await screen.findByText('Could not create the CSV. Check your access and connection.')).toBeVisible()
  expect(downloadTextFile).not.toHaveBeenCalled()

  fireEvent.click(button)
  const signal = request.mock.lastCall?.[0] as AbortSignal
  fireEvent.change(screen.getByRole('combobox', { name: 'Store group' }), { target: { value: groupId } })
  await screen.findByText('No stores available to compare')
  expect(signal.aborted).toBe(true)
  completeDownload({ data: page, error: null })
  expect(downloadTextFile).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Download this page’s metrics as CSV' })).toBeNull()
})
