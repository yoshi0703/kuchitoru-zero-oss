import { ClientError } from './errors.mjs'
import { array, integer, object, string, validate } from './schema.mjs'

const id = string({ pattern: '^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}(?![\\s\\S])' })
const cursor = string({ minLength: 1, maxLength: 4096 })
const pagination = { cursor, limit: integer({ minimum: 1 }) }
const location = { locationId: id }
const provenance = string({ enum: ['first_party'] })
const draftType = string({ enum: ['review', 'review_reply', 'post'] })
const title = string({ pattern: '\\S', maxLength: 200 })
const text = string({ pattern: '\\S', maxLength: 12000 })
const stamp = string({ maxLength: 40 })
const status = string({ pattern: '^[a-z][a-z0-9_-]{0,63}(?![\\s\\S])' })
const idempotencyKey = string({ pattern: '^[A-Za-z0-9._:-]{1,128}(?![\\s\\S])' })
const evidenceItem = object({ id, source: provenance }, ['id', 'source'])
const evidence = array(evidenceItem, { minItems: 1, maxItems: 50 })
const write = { ...location, idempotencyKey }
const writeRequired = ['locationId', 'idempotencyKey']

const locationRecord = object({ id, name: title, timezone: title }, ['id'])
const feedbackRecord = object({
  id, provenance, text, rating: integer({ minimum: 1, maximum: 5 }), createdAt: stamp,
}, ['id', 'provenance'])
const analysisRecord = object({
  id, provenance, summary: text, themes: array(title), feedbackCount: integer({ minimum: 0 }), evidence,
}, ['provenance'])
const rankingRecord = object({
  id, provenance, keyword: title, rank: { type: ['integer', 'null'], minimum: 1 },
  observedAt: stamp,
}, ['provenance', 'keyword'])
const auditRecord = object({
  id, provenance, summary: text, findings: array(title), updatedAt: stamp, evidence,
}, ['provenance'])
const improvementRecord = object({
  id, provenance, title, summary: text, status, evidence,
}, ['id', 'provenance'])
const historyRecord = object({
  id, kind: status, status, createdAt: stamp,
}, ['id'])
const draftRecord = object({
  id, type: draftType, status, provenance, text, evidence, createdAt: stamp,
}, ['id', 'type', 'provenance'])
const proposalRecord = object({
  id, provenance, status, title, summary: text, evidence, createdAt: stamp,
}, ['id', 'provenance'])
const reportRecord = object({
  id, provenance, title, summary: text, status, evidence, createdAt: stamp,
}, ['id', 'provenance'])

function read(description, path, inputSchema, output, list = false) {
  return { description, method: 'GET', path, inputSchema, output, list }
}

function mutate(description, path, inputSchema, output) {
  return { description, method: 'POST', path: () => path, inputSchema, output }
}

const locationPath = ({ locationId }) => `/locations/${encodeURIComponent(locationId)}`
const section = (name) => (args) => `${locationPath(args)}/${name}`
const locationInput = object(location, ['locationId'])
const locationPage = object({ ...location, ...pagination }, ['locationId'])

export const operations = Object.freeze({
  locations: read('List locations available to the scoped token.', () => '/locations',
    object(pagination), locationRecord, true),
  location: read('Get a location by ID.', locationPath, locationInput, locationRecord),
  feedback: read('List first-party visitor feedback for a location.', section('feedback'),
    locationPage, feedbackRecord, true),
  feedback_analysis: read('Get the first-party feedback analysis for a location.', section('feedback/analysis'),
    locationInput, analysisRecord),
  rankings: read('List stored keyword rank observations for a location.', section('rankings'),
    locationPage, rankingRecord, true),
  audit: read('Get the stored location audit.', section('audit'), locationInput, auditRecord),
  improvements: read('List location improvement items.', section('improvements'),
    locationPage, improvementRecord, true),
  history: read('List location activity metadata.', section('history'), locationPage, historyRecord, true),
  create_draft: mutate(
    'Create an evidence-backed draft. Review drafts require the participating visitor’s exact words. Drafts stay internal.',
    '/drafts',
    object({
      ...write, type: draftType, evidence,
      visitorParticipating: { type: 'boolean', enum: [true] }, visitorText: text,
    }, [...writeRequired, 'type', 'evidence']),
    draftRecord,
  ),
  create_proposal: mutate(
    'Record an evidence-backed proposal for operator review. This records the proposal only.',
    '/proposals',
    object({ ...write, title, summary: text, evidence }, [...writeRequired, 'title', 'summary', 'evidence']),
    proposalRecord,
  ),
  create_report: mutate(
    'Record an internal, evidence-backed location report.',
    '/reports',
    object({ ...write, title, summary: text, evidence }, [...writeRequired, 'title', 'summary', 'evidence']),
    reportRecord,
  ),
  proposal: read('Get a proposal and its recorded status by ID.', ({ proposalId }) =>
    `/proposals/${encodeURIComponent(proposalId)}`, object({ proposalId: id }, ['proposalId']), proposalRecord),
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
  if (name === 'create_draft') {
    const hasVisitorText = Object.hasOwn(args, 'visitorText')
    const hasParticipation = Object.hasOwn(args, 'visitorParticipating')
    if (args.type === 'review' && (!hasVisitorText || !hasParticipation)) {
      throw new ClientError('INVALID_ARGUMENTS',
        'A review draft requires the participating visitor’s exact words and explicit participation.')
    }
    if (args.type !== 'review' && (hasVisitorText || hasParticipation)) {
      throw new ClientError('INVALID_ARGUMENTS', 'Visitor text and participation fields apply only to review drafts.')
    }
  }
  return { operation, args }
}

export function toolDefinitions() {
  return Object.entries(operations).map(([name, operation]) => ({
    name,
    description: operation.description,
    inputSchema: operation.inputSchema,
    annotations: { readOnlyHint: operation.method === 'GET', openWorldHint: false },
  }))
}
