import { z } from 'zod'
import { supabase } from '../../shared/api/supabase'
import { createIdempotencyKey } from '../../shared/lib/idempotency'

const chunkSize = 10
const storeId = z.uuid()
const chunkReference = z.object({ chunkId: z.uuid() })
const storePage = z.object({ storeIds: z.array(storeId).max(chunkSize), nextCursor: storeId.nullable() })

const storeResult = z.discriminatedUnion('status', [
  z.object({
    storeId,
    status: z.literal('success'),
    name: z.string(),
    report: z.object({
      checks: z.array(z.object({
        metric: z.enum(['hours', 'contact', 'accessibility', 'survey_published']),
        state: z.enum(['present', 'missing']),
        evidenceId: z.uuid(),
        observedAt: z.iso.datetime({ offset: true }),
      })).max(4).optional(),
      feedback: z.object({
        feedbackCount: z.int().positive(),
        ratedCount: z.int().nonnegative(),
        averageRating: z.number().min(1).max(5).optional(),
      }).optional(),
    }),
  }),
  z.object({ storeId, status: z.literal('denied') }),
  z.object({ storeId, status: z.literal('unknown') }),
])
const reportChunk = chunkReference.extend({ items: z.array(storeResult).max(chunkSize) })
export type BatchStoreResult = z.infer<typeof storeResult>

type Chunk = { chunkId: string; storeIds: string[] }
type BatchRun = { chunks: Chunk[]; failedStoreIds: string[]; incomplete: boolean }

async function request(name: string, parameters: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted()
  if (!supabase) throw new Error('Batch diagnosis is unavailable')
  const { data, error } = await supabase.rpc(name, parameters).abortSignal(signal)
  if (error) throw error
  return data
}

async function generateChunk(storeIds: string[], signal: AbortSignal) {
  const parameters = { p_store_ids: storeIds, p_key: createIdempotencyKey() }
  const generate = async () => chunkReference.parse(await request('batch_diagnosis_generate', parameters, signal))
  try {
    return await generate()
  } catch {
    // A successful write may have lost its response. Retry the same intent.
    return await generate()
  }
}

export async function runBatchDiagnosis(signal: AbortSignal): Promise<BatchRun> {
  const run: BatchRun = { chunks: [], failedStoreIds: [], incomplete: false }
  let after: string | null = null
  do {
    let page
    try {
      page = storePage.parse(await request('batch_diagnosis_stores', { p_after: after }, signal))
      if (page.nextCursor && (!page.storeIds.length || (after && page.nextCursor <= after))) {
        throw new Error('Invalid batch store cursor')
      }
    } catch {
      signal.throwIfAborted()
      run.incomplete = true
      return run
    }
    if (page.storeIds.length) {
      try {
        const { chunkId } = await generateChunk(page.storeIds, signal)
        run.chunks.push({ chunkId, storeIds: page.storeIds })
      } catch {
        signal.throwIfAborted()
        run.failedStoreIds.push(...page.storeIds)
      }
    }
    after = page.nextCursor
  } while (after !== null)
  return run
}

export async function readBatchDiagnosis(run: BatchRun, signal: AbortSignal): Promise<BatchStoreResult[]> {
  const rows: BatchStoreResult[] = run.failedStoreIds.map((storeId) => ({ storeId, status: 'unknown' }))
  for (const chunk of run.chunks) {
    try {
      const report = reportChunk.parse(await request('batch_diagnosis_read', { p_chunk: chunk.chunkId }, signal))
      if (report.chunkId !== chunk.chunkId) throw new Error('Invalid diagnosis chunk')
      const byStore = new Map(report.items.map((item) => [item.storeId, item]))
      rows.push(...chunk.storeIds.map((storeId) => byStore.get(storeId) ?? { storeId, status: 'unknown' as const }))
    } catch (error) {
      signal.throwIfAborted()
      const status = error && typeof error === 'object' && 'code' in error && error.code === '42501'
        ? 'denied' : 'unknown'
      rows.push(...chunk.storeIds.map<BatchStoreResult>((storeId) => ({ storeId, status })))
    }
  }
  return rows
}
