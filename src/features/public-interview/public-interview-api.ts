import { z } from 'zod'
import { apiRequest } from '../../shared/api/http'
import { SURVEY_CONFIG_SCHEMA, type SurveyQuestionType } from '../../shared/survey-config'
import type { Locale } from '../../shared/i18n'

const MAX_REWRITE_LIMIT = 20

const publicStoreSchema = z.object({
  publicSlug: z.string(),
  name: z.string(),
  industry: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  welcomeMessage: z.string().nullable().optional(),
  closingMessage: z.string().nullable().optional(),
  googleMapsUrl: z.string().url().nullable().optional(),
  surveyConfig: SURVEY_CONFIG_SCHEMA,
  surveyRevision: z.number().int().positive(),
})

const feedbackWebhookDisclosureSchema = z.object({
  id: z.string().uuid(),
  storeName: z.string().min(1),
  recipientLabel: z.string().min(1),
  recipientHost: z.string().min(1),
  purpose: z.literal('survey_submission_notice'),
  version: z.literal(1),
})

const sessionSchema = z.object({
  sessionId: z.string().uuid(),
  feedbackWebhookDisclosure: feedbackWebhookDisclosureSchema.optional(),
  sessionToken: z.string().min(16),
  expiresAt: z.string(),
  surveyConfig: SURVEY_CONFIG_SCHEMA,
  surveyRevision: z.number().int().positive(),
})

const turnSchema = z.object({
  withdrawalReceipt: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  webhookWithdrawalReceipt: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  reviewWithdrawalReceipt: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  complaintWithdrawalReceipt: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  answerSaved: z.literal(true),
  turnCount: z.number().int().min(0).max(8),
  maxTurns: z.literal(8),
  next: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('question'),
      message: z.object({ sequence: z.number().int().positive(), content: z.string() }),
    }),
    z.object({ kind: z.literal('ready_for_review') }),
  ]),
})

const reviewSchema = z.object({
  review: z.string().max(800),
  remainingRewrites: z.number().int().min(0).max(MAX_REWRITE_LIMIT),
  generationSource: z.enum(['ai', 'template']).optional(),
})
const handoffSchema = z.object({ recorded: z.boolean(), googleReviewUrl: z.string().url().optional() })
const resumeSchema = z.object({
  feedbackWebhookDisclosure: feedbackWebhookDisclosureSchema.optional(),
  status: z.string(),
  turnCount: z.number().int().min(0).max(8),
  maxTurns: z.literal(8),
  interviewComplete: z.boolean(),
  generationStatus: z.string(),
  rewriteCount: z.number().int().min(0).max(MAX_REWRITE_LIMIT),
  editedReview: z.string().max(800).nullable(),
  remainingRewrites: z.number().int().min(0).max(MAX_REWRITE_LIMIT),
  surveyConfig: SURVEY_CONFIG_SCHEMA.optional(),
  surveyRevision: z.number().int().positive().optional(),
  next: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('profile') }),
    z.object({ kind: z.literal('conversation'), lastAssistantQuestion: z.string().nullable() }),
    z.object({ kind: z.literal('ready_for_review') }),
    z.object({ kind: z.literal('review'), review: z.string().max(800).nullable() }),
  ]),
})

export type PublicStore = z.infer<typeof publicStoreSchema>
export type InterviewSession = z.infer<typeof sessionSchema> & { locale: Locale }
export type InterviewTurnResult = z.infer<typeof turnSchema>
export type ReviewResult = z.infer<typeof reviewSchema>
export type ResumeResult = z.infer<typeof resumeSchema>
export type FeedbackWebhookDisclosure = z.infer<typeof feedbackWebhookDisclosureSchema>
export type ConsentChoice = { version: 1; allow: true; questionId?: string; reviewParticipation?: true }

export type ComplaintConsentChoice = { version: 1; allow: true; questionId: string }

export async function getPublicStore(publicSlug: string): Promise<PublicStore> {
  const data = await apiRequest<unknown>(`/public-interview/stores/${encodeURIComponent(publicSlug)}`)
  return publicStoreSchema.parse(data)
}

export async function startInterviewSession(input: {
  publicSlug: string
  turnstileToken: string
  locale: Locale
  idempotencyKey: string
}): Promise<InterviewSession> {
  const data = await apiRequest<unknown>('/public-interview/sessions', {
    method: 'POST',
    body: { publicSlug: input.publicSlug, turnstileToken: input.turnstileToken, locale: input.locale },
    idempotencyKey: input.idempotencyKey,
  })
  return { ...sessionSchema.parse(data), locale: input.locale }
}

export async function resumeInterviewSession(input: {
  sessionId: string
  sessionToken: string
}): Promise<ResumeResult> {
  const data = await apiRequest<unknown>(`/public-interview/sessions/${input.sessionId}`, {
    interviewToken: input.sessionToken,
  })
  return resumeSchema.parse(data)
}

export async function saveInterviewTurn(input: {
  sessionId: string
  sessionToken: string
  body: {
    kind: 'survey'
    developerConsent?: ConsentChoice
    webhookConsent?: { disclosureId: string; allow: true; version: 1 }
    complaintConsent?: ComplaintConsentChoice
    surveyRevision: number
    answers: Record<string, {
      type: SurveyQuestionType
      value: string | string[] | number
    }>
  }
  idempotencyKey: string
}): Promise<InterviewTurnResult> {
  const data = await apiRequest<unknown>(`/public-interview/sessions/${input.sessionId}/turns`, {
    method: 'POST',
    body: input.body,
    interviewToken: input.sessionToken,
    idempotencyKey: input.idempotencyKey,
  })
  return turnSchema.parse(data)
}

export async function generateReview(input: {
  sessionId: string
  sessionToken: string
  idempotencyKey: string
  locale: Locale
}): Promise<ReviewResult> {
  const data = await apiRequest<unknown>(`/public-interview/sessions/${input.sessionId}/review`, {
    method: 'POST',
    body: { locale: input.locale },
    interviewToken: input.sessionToken,
    idempotencyKey: input.idempotencyKey,
  })
  return reviewSchema.parse(data)
}

export async function saveReviewEdit(input: {
  sessionId: string
  sessionToken: string
  review: string
  idempotencyKey: string
}): Promise<ReviewResult> {
  const data = await apiRequest<unknown>(`/public-interview/sessions/${input.sessionId}/review`, {
    method: 'PATCH',
    body: { editedReview: input.review },
    interviewToken: input.sessionToken,
    idempotencyKey: input.idempotencyKey,
  })
  return reviewSchema.parse(data)
}

export async function rewriteReview(input: {
  sessionId: string
  sessionToken: string
  idempotencyKey: string
  locale: Locale
}): Promise<ReviewResult> {
  const data = await apiRequest<unknown>(`/public-interview/sessions/${input.sessionId}/rewrite`, {
    method: 'POST',
    body: { locale: input.locale },
    interviewToken: input.sessionToken,
    idempotencyKey: input.idempotencyKey,
  })
  return reviewSchema.parse(data)
}

export async function recordReviewHandoff(input: {
  sessionId: string
  sessionToken: string
  eventType: 'review_text_copied' | 'google_review_opened'
  editedReview: string
  idempotencyKey: string
}): Promise<{ recorded: boolean; googleReviewUrl?: string }> {
  const data = await apiRequest<unknown>(`/public-interview/sessions/${input.sessionId}/handoff`, {
    method: 'POST',
    body: { eventType: input.eventType, editedReview: input.editedReview },
    interviewToken: input.sessionToken,
    idempotencyKey: input.idempotencyKey,
  })
  const parsed = handoffSchema.parse(data)
  return parsed.googleReviewUrl === undefined
    ? { recorded: parsed.recorded }
    : { recorded: parsed.recorded, googleReviewUrl: parsed.googleReviewUrl }
}

export type SurveySharingPurpose = 'feedback' | 'webhook' | 'complaint' | 'review'

export const surveySharingPaths = {
  feedback: '/survey-sharing',
  webhook: '/survey-webhook-sharing',
  complaint: '/survey-complaint-sharing',
  review: '/survey-review-participation',
} satisfies Record<SurveySharingPurpose, string>

export async function withdrawSurveySharing(receipt: string, purpose: SurveySharingPurpose = 'feedback'): Promise<boolean> {
  const data = await apiRequest<unknown>(`/public-interview/${purpose}-consent/withdraw`, {
    method: 'POST', body: { receipt },
  })
  return z.object({ withdrawn: z.boolean() }).parse(data).withdrawn
}
