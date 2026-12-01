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
vi.mock('../../shared/api/supabase', () => ({ supabase: { rpc } }))
vi.mock('../auth/auth-context', () => ({ useAuth: () => ({ user: { id: identity.id } }) }))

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
