import { apiRequest } from '../../shared/api/http'

export type GridSpec = {
  keyword: string
  size: number
  spacingM: number
  latitude: number
  longitude: number
  competitorPlaceId?: string
}

export type GridBudget = {
  dailyUsdMicros: number | null
  reservedUsdMicros: number
  reservedPoints: number
  dailyPointLimit: number
  canSet: boolean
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

export type GridScheduleInput = {
  frequency: 'daily' | 'weekly'
  expiresAt: string
  maxRuns: number
  authorized: true
}

export type GridSchedule = {
  id: string
  frequency: GridScheduleInput['frequency']
  expiresAt: string
  nextOccurrenceAt: string | null
  status: 'enabled' | 'stopped' | 'expired' | 'limit_reached' | 'no_more_occurrences'
  stopReason: string | null
  lastResult: string | null
  reservedRuns: number
  maxRuns: number
  keyword: string
  pointsPerRun: number
  taskUsdMicros: number
  tariffReference: string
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
  competitorPosition?: number | null
  previousCompetitorPosition?: number | null
  competitorChange?: number | null
}

export type GridRunDetail = GridRun & { previousRun: GridRun | null; points: GridPoint[] }

type AuditField = 'name' | 'address' | 'phone' | 'website'
type SettingsToConfirm = Record<'name' | 'address' | 'website', string | null>
type AttestedSource = 'owner_entered_nap' | 'owner_attested_store_settings' | 'owner_supplied_jsonld'
type AttestedProvenance<Source = AttestedSource> = { basis: 'owner_attestation'; source: Source; timestamp: string; unknown: false }
type UnknownProvenance = { basis: null; source: null; timestamp: null; unknown: true }

export type FaqEvidence = { sourceUrl: string; question: string; answer: string }
export type FaqComparison =
  | { status: 'match' | 'differs'; provenance: AttestedProvenance<string> }
  | { status: 'unknown'; provenance: UnknownProvenance }

export type AuditInput = {
  nap: Partial<Record<AuditField, string>>
  jsonLd: Record<string, unknown> | null
  faq?: FaqEvidence | null
  verifySettings: boolean
}
export type AuditReceipt = {
  id: string
  completedAt: string
  storeId: string
  evidenceRevision: string
  provenance: { basis: 'owner_attestation'; source: 'owner_attested_audit'; timestamp: string }
  unassessable: Array<AuditField | 'faq' | LocalAudit['externalChecks'][number]['check']>
}

type AuditCompletion = { sourceVersion: string; receipt: AuditReceipt | null }

export type LocalAudit = {
  completion?: AuditCompletion | null
  evaluatedAt: string
  canEdit: boolean
  editor: (AuditInput & {
    revision: string | null
    settingsVersion: string | null
    settingsToConfirm: SettingsToConfirm | null
  }) | null
  snapshot: { recordId: string; schemaType: string | null; provenance: AttestedProvenance } | null
  checks: Array<{
    field: AuditField
    owned: { value: string; provenance: AttestedProvenance } | null
    jsonLdValue: string | null
    status: 'match' | 'differs' | 'missing' | 'invalid' | 'unknown'
  }>
  faqComparison?: FaqComparison
  externalChecks: Array<{
    check: 'live_website_jsonld' | 'search_indexing' | 'external_citations' | 'ai_visibility'
    status: 'unknown'
    provenance: UnknownProvenance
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

export const getGridBudget = (storeId: string, signal: AbortSignal) =>
  apiRequest<GridBudget>(`${meo(storeId)}/rank/grids/budget`, { ownerAuth: true, signal })

export const saveGridBudget = (storeId: string, dailyUsd: string) =>
  apiRequest<GridBudget>(`${meo(storeId)}/rank/grids/budget`, { method: 'PUT', body: { dailyUsd }, ownerAuth: true })

export const getGridSchedule = (storeId: string, signal: AbortSignal) =>
  apiRequest<GridSchedule | null>(`${meo(storeId)}/rank/grids/schedule`, { ownerAuth: true, signal })

export const enableGridSchedule = (storeId: string, spec: GridSpec, quoteId: string, input: GridScheduleInput, idempotencyKey: string) =>
  apiRequest<GridSchedule>(`${meo(storeId)}/rank/grids/schedule`, {
    method: 'POST', body: { ...spec, quoteId, ...input }, idempotencyKey, ownerAuth: true,
  })

export const disableGridSchedule = (storeId: string, scheduleId: string, idempotencyKey: string) =>
  apiRequest<GridSchedule>(`${meo(storeId)}/rank/grids/schedule/${encodeURIComponent(scheduleId)}`, {
    method: 'DELETE', idempotencyKey, ownerAuth: true,
  })

export const getLocalAudit = (storeId: string, signal: AbortSignal) =>
  apiRequest<LocalAudit>(`${meo(storeId)}/local-audit`, { ownerAuth: true, signal })

export const saveLocalAudit = (storeId: string, input: AuditInput & { expectedRevision: string | null; attested: boolean; expectedSettingsVersion: string | null }) =>
  apiRequest<LocalAudit>(`${meo(storeId)}/local-audit`, { method: 'PUT', body: input, ownerAuth: true })

export const completeLocalAudit = (storeId: string, sourceVersion: string) =>
  apiRequest<{ sourceVersion: string; receipt: AuditReceipt }>(`${meo(storeId)}/local-audit/completion`, {
    method: 'POST', body: { sourceVersion, confirmed: true }, ownerAuth: true,
  })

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
    'competitor_place_id', 'competitor_rank', 'previous_competitor_rank', 'competitor_rank_improvement',
  ]
  const rows = run.points.map((point) => [
    run.id, run.createdAt, run.spec.keyword, point.row + 1, point.column + 1, point.latitude, point.longitude,
    run.targetPlaceId, run.spec.source,
    point.observedAt && point.position === null ? 'not_observed' : point.status,
    point.position, point.observedAt, point.providerTaskId, point.organicResults, point.errorCode,
    run.previousRun?.id ?? null, point.previousPosition, point.previousObservedAt, point.previousProviderTaskId,
    point.previousOrganicResults, point.change, run.spec.depth,
    run.spec.competitorPlaceId ?? null, point.competitorPosition ?? null,
    point.previousCompetitorPosition ?? null, point.competitorChange ?? null,
  ])
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
}
