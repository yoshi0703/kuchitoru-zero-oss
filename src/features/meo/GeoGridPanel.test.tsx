import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, test, vi } from 'vitest'
import { ApiError } from '../../shared/api/http'
import type * as LocalEvidenceApi from './local-evidence-api'
import { GeoGridPanel } from './GeoGridPanel'
import { enqueueGrid, geoGridCsv, getGrid, getGridBudget, listGrids, previewGrid, saveGridBudget, type GridPreview, type GridRunDetail } from './local-evidence-api'

vi.mock('../../shared/i18n', () => ({ useI18n: () => ({ locale: 'en' }) }))
vi.mock('./local-evidence-api', async (importOriginal) => ({
  ...await importOriginal<typeof LocalEvidenceApi>(),
  enqueueGrid: vi.fn(),
  getGrid: vi.fn(),
  getGridBudget: vi.fn(),
  saveGridBudget: vi.fn(),
  listGrids: vi.fn(),
  previewGrid: vi.fn(),
}))

const spec = { keyword: '=synthetic "search"', latitude: 10, longitude: -20, size: 3, spacingM: 500 }
const tariff = { usdMicros: 1000, totalUsdMicros: 9000, reference: 'Operator test tariff' }
const preview: GridPreview = {
  plan: spec, source: 'dataforseo_google_maps_organic', depth: 100, targetPlaceId: 'SyntheticPlace',
  taskCount: 9, blockedReason: null,
  tariff, quote: { quoteId: 'synthetic-quote' },
}
const sample = {
  id: 'synthetic-run', spec: { ...spec, source: preview.source, depth: 100 }, targetPlaceId: 'SyntheticPlace',
  pointCount: 9, createdAt: '2026-08-01T01:00:00Z', expiresAt: '2026-08-01T03:00:00Z',
  pendingCount: 0, observedCount: 1, tariff,
}
const detail: GridRunDetail = {
  ...sample, spec: { ...sample.spec, competitorPlaceId: 'SyntheticCompetitor' }, previousRun: null,
  points: [{
    row: 0, column: 0, latitude: 10, longitude: -20, status: 'completed', errorCode: null, position: null,
    observedAt: '2026-08-01T02:00:00Z', providerTaskId: 'synthetic-task', organicResults: 8,
    competitorPosition: 4, previousPosition: null, previousObservedAt: null, previousProviderTaskId: null, previousOrganicResults: null, change: null,
  }],
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(listGrids).mockResolvedValue([])
  vi.mocked(getGridBudget).mockResolvedValue({ dailyUsdMicros: 10000, reservedUsdMicros: 0, reservedPoints: 0, dailyPointLimit: 49, canSet: true })
})

function openGrid() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={queryClient}><GeoGridPanel storeId="synthetic-store" /></QueryClientProvider>)
}

function requestPreview() {
  fireEvent.change(screen.getByLabelText('Search keyword'), { target: { value: spec.keyword } })
  fireEvent.change(screen.getByLabelText('Center latitude'), { target: { value: spec.latitude } })
  fireEvent.change(screen.getByLabelText('Center longitude'), { target: { value: spec.longitude } })
  fireEvent.click(screen.getByRole('button', { name: 'Preview task count and cost' }))
}

test('keeps paid submission disabled if tariff is unknown', async () => {
  vi.mocked(previewGrid).mockResolvedValue({ ...preview, quote: null, tariff: null, blockedReason: 'GRID_TARIFF_UNAVAILABLE' })
  openGrid()
  requestPreview()
  expect(await screen.findByText('9 tasks')).toBeVisible()
  expect(screen.getByText('Modeled cost unknown')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Accept estimate and queue run' })).toBeDisabled()
  expect(enqueueGrid).not.toHaveBeenCalled()
})

test('retries the accepted quote with the same key and shows evidence for an unobserved target', async () => {
  vi.mocked(previewGrid).mockResolvedValue(preview)
  vi.mocked(enqueueGrid).mockRejectedValueOnce(new ApiError({ message: 'test failure' }))
    .mockResolvedValueOnce({ runId: sample.id, replayed: true })
  vi.mocked(getGrid).mockResolvedValue(detail)
  openGrid()
  requestPreview()
  expect(await screen.findByText(/Operator test tariff/)).toBeVisible()
  const accept = screen.getByRole('button', { name: 'Accept estimate and queue run' })
  fireEvent.click(accept)
  await screen.findByText('Could not complete the request.')
  fireEvent.click(accept)
  await waitFor(() => expect(enqueueGrid).toHaveBeenCalledTimes(2))
  expect(vi.mocked(enqueueGrid).mock.calls[0]?.[3]).toBe(vi.mocked(enqueueGrid).mock.calls[1]?.[3])
  expect(await screen.findByRole('button', { name: '1, 1 · Not observed' })).toBeVisible()
  expect(screen.getByText('synthetic-task')).toBeVisible()
  expect(screen.getByText('Competitor rank').nextElementSibling).toHaveTextContent('4')
  expect(geoGridCsv(detail)).toContain('"SyntheticCompetitor","4"')
  expect(geoGridCsv(detail)).toContain('"\'=synthetic ""search"""')
  expect(geoGridCsv(detail)).toContain('"not_observed","","2026-08-01T02:00:00Z","synthetic-task"')
})


test('shows the store cap, saves a distinct budget, and keeps an over-budget quote disabled', async () => {
  vi.mocked(saveGridBudget).mockResolvedValue({ dailyUsdMicros: 8000, reservedUsdMicros: 0, reservedPoints: 0, dailyPointLimit: 49, canSet: true })
  vi.mocked(previewGrid).mockResolvedValue({ ...preview, blockedReason: 'GRID_BUDGET_LIMIT' })
  openGrid()
  const input = await screen.findByLabelText('Daily budget (USD)')
  fireEvent.change(input, { target: { value: '0.008' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save budget' }))
  await waitFor(() => expect(saveGridBudget).toHaveBeenCalledWith('synthetic-store', '0.008'))
  requestPreview()
  expect(await screen.findByText('This run would exceed the store’s daily budget.')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Accept estimate and queue run' })).toBeDisabled()
  expect(enqueueGrid).not.toHaveBeenCalled()
})
