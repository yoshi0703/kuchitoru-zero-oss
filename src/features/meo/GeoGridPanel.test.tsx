import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, test, vi } from 'vitest'
import { ApiError } from '../../shared/api/http'
import type * as LocalEvidenceApi from './local-evidence-api'
import { GeoGridPanel } from './GeoGridPanel'
import { disableGridSchedule, enableGridSchedule, getGridSchedule, enqueueGrid, geoGridCsv, getGrid, getGridBudget, listGrids, previewGrid, saveGridBudget, type GridPreview, type GridRunDetail, type GridSchedule } from './local-evidence-api'

vi.mock('../../shared/i18n', () => ({ useI18n: () => ({ locale: 'en', text: ({ en }: { en: string }) => en }) }))
vi.mock('./local-evidence-api', async (importOriginal) => ({
  ...await importOriginal<typeof LocalEvidenceApi>(),
  enqueueGrid: vi.fn(),
  getGridSchedule: vi.fn(),
  enableGridSchedule: vi.fn(),
  disableGridSchedule: vi.fn(),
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
  vi.mocked(getGridSchedule).mockResolvedValue(null)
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

test('recurrence starts off, requires consent on the exact terms, and can be disabled', async () => {
  vi.mocked(previewGrid).mockResolvedValue(preview)
  const future = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000)
  const expiry = new Date(future.getTime() - future.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
  const recorded: GridSchedule = {
    id: 'synthetic-schedule', status: 'enabled', frequency: 'daily', expiresAt: future.toISOString(),
    nextOccurrenceAt: future.toISOString(), maxRuns: 3, reservedRuns: 0, lastResult: null, stopReason: null,
    keyword: spec.keyword, pointsPerRun: 9, taskUsdMicros: tariff.usdMicros, tariffReference: tariff.reference,
  }
  vi.mocked(enableGridSchedule).mockImplementation(async () => {
    vi.mocked(getGridSchedule).mockResolvedValue(recorded)
    return recorded
  })
  vi.mocked(disableGridSchedule).mockImplementation(async () => {
    const stopped = { ...recorded, status: 'stopped', stopReason: 'GRID_SCHEDULE_REVOKED', nextOccurrenceAt: null } as const
    vi.mocked(getGridSchedule).mockResolvedValue(stopped)
    return stopped
  })

  openGrid()
  expect(await screen.findByText('Off')).toBeVisible()
  expect(enableGridSchedule).not.toHaveBeenCalled()
  requestPreview()
  const enable = await screen.findByRole('button', { name: 'Approve and enable recurrence' })
  expect(enable).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Frequency'), { target: { value: 'daily' } })
  fireEvent.change(screen.getByLabelText('Expiry (your local time)'), { target: { value: expiry } })
  fireEvent.change(screen.getByLabelText('Maximum runs'), { target: { value: '2' } })
  const consent = screen.getByRole('checkbox', { name: /I authorize recurring paid measurements/ })
  fireEvent.click(consent)
  fireEvent.change(screen.getByLabelText('Maximum runs'), { target: { value: '3' } })
  expect(enable).toBeDisabled()
  fireEvent.click(consent)
  fireEvent.click(enable)
  await waitFor(() => expect(enableGridSchedule).toHaveBeenCalledWith('synthetic-store', spec, 'synthetic-quote', {
    frequency: 'daily', expiresAt: new Date(expiry).toISOString(), maxRuns: 3, authorized: true,
  }, expect.any(String)))
  const stop = await screen.findByRole('button', { name: 'Disable recurrence' })
  fireEvent.click(stop)
  await waitFor(() => expect(disableGridSchedule).toHaveBeenCalledWith('synthetic-store', recorded.id, expect.any(String)))
  expect(await screen.findByText(/Stopped ·/)).toBeVisible()
  expect(enqueueGrid).not.toHaveBeenCalled()
})
