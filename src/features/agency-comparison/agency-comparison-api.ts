import { z } from 'zod'
import { supabase } from '../../shared/api/supabase'

const storePageSize = 10

const groupSchema = z.object({
  id: z.uuid(),
  name: z.string(),
})

const pageSchema = z.object({
  groups: z.array(groupSchema).max(51),
  moreGroups: z.boolean(),
  items: z.array(groupSchema.extend({
    feedbackCount: z.int().nonnegative(),
    ratedCount: z.int().nonnegative(),
    averageRating: z.number().min(1).max(5).nullable(),
    proposals: z.array(z.object({
      metric: z.enum(['hours', 'contact', 'accessibility', 'survey_published']),
      evidenceId: z.uuid(),
      observedAt: z.iso.datetime({ offset: true }),
    })).max(4),
  })).max(storePageSize),
  nextCursor: z.uuid().nullable(),
})

export type AgencyComparisonPageData = z.infer<typeof pageSchema>

export async function getAgencyComparison(group: string | null, after: string | null, signal: AbortSignal) {
  if (!supabase) throw new Error('Agency comparison is unavailable')
  const { data, error } = await supabase.rpc('agency_comparison', {
    p_group: group,
    p_after: after,
    p_limit: storePageSize,
  }).abortSignal(signal)
  if (error) throw error
  return pageSchema.parse(data)
}
