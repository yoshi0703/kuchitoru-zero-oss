import { ClientError } from './errors.mjs'
import { array, integer, object, string, validate } from './schema.mjs'

const id = string({
  format: 'uuid',
  pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}(?![\\s\\S])',
})
const cursor = string({ minLength: 1, maxLength: 224 })
const pagination = { cursor, limit: integer({ minimum: 1, maximum: 100 }) }
const comparisonPagination = { groupId: id, cursor, limit: integer({ minimum: 1, maximum: 10 }) }
const location = { locationId: id }
const provenance = string({ enum: ['first_party'] })
const draftType = string({ enum: ['review', 'review_reply', 'post'] })
const title = string({ minLength: 1, maxLength: 200, pattern: '\\S' })
const text = string({ minLength: 1, maxLength: 12000, pattern: '\\S' })
const stamp = string({
  format: 'date-time',
  pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?(?:Z|[+-]\\d{2}:\\d{2})(?![\\s\\S])',
})
const idempotencyKey = string({ pattern: '^[A-Za-z0-9._:-]{1,128}(?![\\s\\S])' })
const evidenceItem = object({ id, source: provenance }, ['id', 'source'])
const evidence = array(evidenceItem, { minItems: 1, maxItems: 50, uniqueItems: true })
const write = { ...location, idempotencyKey }
const writeRequired = ['locationId', 'idempotencyKey']
const unknown = { type: 'boolean' }
const known = { type: 'boolean', enum: [false] }

const locationProvenance = object({
  firstParty: { type: 'boolean', enum: [true] },
  source: string({ enum: ['location_registry'] }),
  timestamp: stamp,
  unknown: known,
}, ['firstParty', 'source', 'timestamp', 'unknown'])
const locationRecord = object({
  id, status: string({ enum: ['draft', 'published', 'paused'] }), provenance: locationProvenance,
}, ['id', 'status', 'provenance'])

function firstPartyRecord(sources, properties, required, mayBeUnknown = false) {
  return object({
    provenance,
    source: string({ enum: sources }),
    timestamp: stamp,
    unknown: mayBeUnknown ? unknown : known,
    ...properties,
  }, ['provenance', 'source', 'timestamp', 'unknown', ...required])
}

const feedbackRecord = firstPartyRecord(['qr_survey'], {
  id,
  text: string({ maxLength: 2000 }),
  rating: integer({ minimum: 1, maximum: 5 }),
  createdAt: stamp,
  reviewParticipation: { type: 'boolean' },
}, ['id', 'createdAt', 'reviewParticipation'])
const analysisRecord = firstPartyRecord(['qr_survey'], {
  summary: string(),
  themes: array(string()),
  feedbackCount: integer({ minimum: 0 }),
  ratedCount: integer({ minimum: 0 }),
  averageRating: { type: ['number', 'null'], minimum: 1, maximum: 5 },
  lowRatingCount: integer({ minimum: 0 }),
  highRatingCount: integer({ minimum: 0 }),
}, ['summary', 'themes', 'feedbackCount', 'ratedCount', 'averageRating', 'lowRatingCount', 'highRatingCount'], true)
const comparisonRecord = object({
  id,
  feedbackCount: integer({ minimum: 0 }),
  ratedCount: integer({ minimum: 0 }),
  averageRating: { type: ['number', 'null'], minimum: 1, maximum: 5 },
}, ['id', 'feedbackCount', 'ratedCount', 'averageRating'])
const rankingRecord = firstPartyRecord(['manual_first_party'], {
  id,
  keyword: string(),
  rank: { type: ['integer', 'null'], minimum: 1, maximum: 1000 },
  observedAt: stamp,
  sourceUrl: string({ format: 'uri', pattern: '^https://[^\\s]+(?![\\s\\S])' }),
}, ['id', 'keyword', 'rank', 'observedAt', 'sourceUrl'], true)
const checkRecord = object({
  metric: string({ enum: ['hours', 'contact', 'accessibility', 'survey_published'] }),
  state: string({ enum: ['present', 'missing', 'unknown'] }),
  unknown,
  evidenceId: { ...id, type: ['string', 'null'] },
  observedAt: { ...stamp, type: ['string', 'null'] },
}, ['metric', 'state', 'unknown', 'evidenceId', 'observedAt'])
const auditRecord = firstPartyRecord(['first_party_diagnosis'], {
  id, summary: string(), findings: array(string()), updatedAt: stamp, checks: array(checkRecord), evidence,
}, ['id', 'summary', 'findings', 'updatedAt', 'checks'], true)
const improvementRecord = firstPartyRecord(['first_party_diagnosis'], {
  id, title: string(), summary: string(), status: string({ enum: ['suggested'] }), evidence,
}, ['id', 'title', 'summary', 'status', 'evidence'])
const historyKinds = ['qr_survey', 'owned_website', 'owned_profile', 'manual_first_party', 'draft', 'proposal', 'report']
const historyRecord = firstPartyRecord(historyKinds, {
  id, kind: string({ enum: historyKinds }), status: string({ enum: ['recorded'] }), createdAt: stamp,
}, ['id', 'kind', 'status', 'createdAt'])
const draftRecord = firstPartyRecord(['developer_draft'], {
  id, ...location, type: draftType, status: string({ enum: ['draft'] }), text: string(), evidence, createdAt: stamp,
}, ['id', 'locationId', 'type', 'status', 'text', 'evidence', 'createdAt'])

function artifactRecord(source, statuses) {
  return firstPartyRecord([source], {
    id, ...location, status: string({ enum: statuses }), title: string(), summary: string(), evidence, createdAt: stamp,
  }, ['id', 'locationId', 'status', 'title', 'summary', 'evidence', 'createdAt'])
}

const proposalRecord = artifactRecord('developer_proposal', ['proposed', 'approved', 'rejected'])
const reportRecord = artifactRecord('developer_report', ['recorded'])
const legacyProposalRecord = firstPartyRecord(['developer_proposal'], {
  id, ...location, kind: string({ enum: ['verify_location_status'] }), status: string({ enum: ['proposed'] }),
}, ['id', 'locationId', 'kind', 'status'])
const draftInput = {
  type: 'object',
  oneOf: [
    object({
      ...write, type: string({ enum: ['review'] }), evidence,
      visitorParticipating: { type: 'boolean', enum: [true] }, visitorText: text,
    }, [...writeRequired, 'type', 'evidence', 'visitorParticipating', 'visitorText']),
    object({ ...write, type: string({ enum: ['review_reply', 'post'] }), evidence }, [...writeRequired, 'type', 'evidence']),
  ],
}

function read(toolName, description, path, inputSchema, output, list = false) {
  const outputSchema = list
    ? object({ data: array(output), nextCursor: { ...cursor, type: ['string', 'null'] } }, ['data', 'nextCursor'])
    : object({ data: output }, ['data'])
  return { toolName, description, method: 'GET', path, inputSchema, outputSchema }
}

function mutate(toolName, description, path, inputSchema, output) {
  return { toolName, description, method: 'POST', path, inputSchema, outputSchema: object({ data: output }, ['data']) }
}

const locationPath = ({ locationId }) => `/locations/${encodeURIComponent(locationId)}`
const section = (name) => (args) => `${locationPath(args)}/${name}`
const locationInput = object(location, ['locationId'])
const locationPage = object({ ...location, ...pagination }, ['locationId'])

export const operations = Object.freeze({
  locations: read('list_locations', 'List locations available to the scoped token.', () => '/locations',
    object(pagination), locationRecord, true),
  location: read('get_location', 'Get a location by ID.', locationPath, locationInput, locationRecord),
  feedback: read('list_feedback', 'List first-party visitor feedback for a location.', section('feedback'),
    locationPage, feedbackRecord, true),
  feedback_analysis: read('get_feedback_analysis', 'Get the first-party feedback analysis for a location.', section('feedback/analysis'),
    locationInput, analysisRecord),
  store_comparison: read('list_store_comparison', 'List consented QR survey aggregates for the token’s currently authorized stores.',
    () => '/store-comparison', object(comparisonPagination), comparisonRecord, true),
  rankings: read('list_rankings', 'List stored keyword rank observations for a location.', section('rankings'),
    locationPage, rankingRecord, true),
  audit: read('get_location_audit', 'Get the stored location audit.', section('audit'), locationInput, auditRecord),
  improvements: read('list_improvements', 'List location improvement items.', section('improvements'),
    locationPage, improvementRecord, true),
  history: read('list_location_history', 'List location activity metadata.', section('history'), locationPage, historyRecord, true),
  create_draft: mutate(
    'create_draft',
    'Create an evidence-backed draft. Review drafts require the participating visitor’s exact words. Drafts stay internal.',
    section('drafts'),
    draftInput, draftRecord,
  ),
  create_proposal: mutate(
    'create_proposal',
    'Record an evidence-backed proposal for operator review. This records the proposal only.',
    section('proposals'),
    object({ ...write, title, summary: text, evidence }, [...writeRequired, 'title', 'summary', 'evidence']),
    proposalRecord,
  ),
  create_report: mutate(
    'create_report',
    'Record an internal, evidence-backed location report.',
    section('reports'),
    object({ ...write, title, summary: text, evidence }, [...writeRequired, 'title', 'summary', 'evidence']),
    reportRecord,
  ),
  proposal: read('get_proposal', 'Get a proposal and its recorded status for a location.',
    (args) => `${locationPath(args)}/proposals/${encodeURIComponent(args.proposalId)}`,
    object({ ...location, proposalId: id }, ['locationId', 'proposalId']),
    { oneOf: [proposalRecord, legacyProposalRecord] }),
})

export function prepareOperation(name, input) {
  if (!Object.hasOwn(operations, name)) {
    throw new ClientError('UNKNOWN_OPERATION', 'Choose a supported operation from the operation list.')
  }
  const operation = operations[name]
  const args = validate(operation.inputSchema, input)
  if (!args) {
    throw new ClientError('INVALID_ARGUMENTS', 'Arguments do not match the operation schema.')
  }
  if (args.evidence && new Set(args.evidence.map(({ id }) => id.toLowerCase())).size !== args.evidence.length) {
    throw new ClientError('INVALID_ARGUMENTS', 'Each evidence ID must occur only once.')
  }
  return { operation, args }
}

const operationByTool = new Map(Object.entries(operations).map(([key, operation]) => [operation.toolName, key]))

export function operationForTool(name) {
  return operationByTool.get(name)
}

export function toolDefinitions(includeOutputSchema = true) {
  return Object.values(operations).map((operation) => ({
    name: operation.toolName,
    description: operation.description,
    inputSchema: operation.inputSchema,
    ...(includeOutputSchema ? { outputSchema: operation.outputSchema } : {}),
    annotations: { readOnlyHint: operation.method === 'GET', openWorldHint: false },
  }))
}
