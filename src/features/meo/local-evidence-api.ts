import { apiRequest } from '../../shared/api/http'

export type GridSpec = {
  keyword: string
  size: number
  spacingM: number
  latitude: number
  longitude: number
}

type GridCost = { usdMicros: number; reference: string; totalUsdMicros: number }

export type GridPreview = {
  plan: GridSpec
  source: string
  depth: number
  targetPlaceId: string | null
  taskCount: number
  tariff: GridCost | null
  quote: { quoteId: string } | null
  blockedReason: string | null
}

export type GridRun = {
  id: string
  spec: GridSpec & { source: string; depth: number }
  targetPlaceId: string
  pointCount: number
  createdAt: string
  expiresAt: string
  pendingCount: number
  observedCount: number
  tariff: GridCost
}

export type GridPoint = {
  row: number
  column: number
  latitude: number
  longitude: number
  status: string
  errorCode: string | null
  position: number | null
  observedAt: string | null
  providerTaskId: string | null
  organicResults: number | null
  previousPosition: number | null
  previousObservedAt: string | null
  previousProviderTaskId: string | null
  previousOrganicResults: number | null
  change: number | null
}

export type GridRunDetail = GridRun & { previousRun: GridRun | null; points: GridPoint[] }

export type LocalAudit = {
  evaluatedAt: string
  snapshot: {
    source: 'saved_jsonld'
    recordId: string
    recordedAt: string | null
    savedStatus: string | null
    schemaType: string | null
    validationIssueCount: number | null
  } | null
  checks: Array<{
    field: 'name' | 'address' | 'phone' | 'website'
    owned: {
      value: string
      source: 'workspace_profile' | 'store_settings'
      recordedAt: string | null
      inputSource: string | null
    } | null
    jsonLdValue: string | null
    status: 'match' | 'differs' | 'missing' | 'invalid' | 'unknown'
  }>
  externalChecks: Array<{
    check: 'live_website_jsonld' | 'search_indexing' | 'external_citations' | 'ai_visibility'
    status: 'unknown'
  }>
}

const meo = (storeId: string) => `/meo-api/v1/stores/${encodeURIComponent(storeId)}`

export const previewGrid = (storeId: string, spec: GridSpec) =>
  apiRequest<GridPreview>(`${meo(storeId)}/rank/grids/preview`, { method: 'POST', body: spec, ownerAuth: true })

export const enqueueGrid = (storeId: string, spec: GridSpec, quoteId: string, idempotencyKey: string) =>
  apiRequest<{ runId: string; replayed: boolean }>(`${meo(storeId)}/rank/grids`, {
    method: 'POST', body: { ...spec, quoteId }, idempotencyKey, ownerAuth: true,
  })

export const listGrids = (storeId: string, signal: AbortSignal) =>
  apiRequest<GridRun[]>(`${meo(storeId)}/rank/grids`, { ownerAuth: true, signal })

export const getGrid = (storeId: string, runId: string, signal: AbortSignal) =>
  apiRequest<GridRunDetail>(`${meo(storeId)}/rank/grids/${encodeURIComponent(runId)}`, { ownerAuth: true, signal })

export const getLocalAudit = (storeId: string, signal: AbortSignal) =>
  apiRequest<LocalAudit>(`${meo(storeId)}/local-audit`, { ownerAuth: true, signal })

function csvCell(value: string | number | null) {
  const raw = String(value ?? '')
  const safe = typeof value === 'string' && /^[\s\u0000-\u001f]*[=+\-@\t\r\n]/u.test(raw) ? `'${raw}` : raw
  return `"${safe.replaceAll('"', '""')}"`
}

export function geoGridCsv(run: GridRunDetail) {
  const header = [
    'run_id', 'requested_at', 'keyword', 'row', 'column', 'latitude', 'longitude', 'target_place_id',
    'source', 'status', 'organic_rank', 'collected_at', 'provider_task_id', 'organic_results', 'error_code',
    'previous_run_id', 'previous_organic_rank', 'previous_collected_at', 'previous_provider_task_id',
    'previous_organic_results', 'rank_improvement', 'depth',
  ]
  const rows = run.points.map((point) => [
    run.id, run.createdAt, run.spec.keyword, point.row + 1, point.column + 1, point.latitude, point.longitude,
    run.targetPlaceId, run.spec.source,
    point.observedAt && point.position === null ? 'not_observed' : point.status,
    point.position, point.observedAt, point.providerTaskId, point.organicResults, point.errorCode,
    run.previousRun?.id ?? null, point.previousPosition, point.previousObservedAt, point.previousProviderTaskId,
    point.previousOrganicResults, point.change, run.spec.depth,
  ])
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
}
