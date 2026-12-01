import { useMutation, useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { Link } from 'react-router'
import { z } from 'zod'
import { ApiError, apiRequest } from '../../shared/api/http'
import { useI18n } from '../../shared/i18n'
import { Button, EmptyState, LoadingState, Notice, PageTitle, Panel } from '../../shared/ui/ui'
import { useAuth } from '../auth/auth-context'
import { ownerStorePath, useActiveStoreId } from '../owner/store-scope'
import { feedbackComplaintsTitle, themes } from './copy'

const theme = z.enum(Object.keys(themes) as Array<keyof typeof themes>)
const resultSchema = z.object({
  complaints: z.array(z.object({
    id: z.uuid(),
    receivedAt: z.iso.datetime({ offset: true }),
    answer: z.string(),
    theme,
    assigneeId: z.uuid().nullable(),
  })),
  members: z.array(z.object({ id: z.uuid(), label: z.string() })),
  nextCursor: z.object({ receivedAt: z.iso.datetime({ offset: true }), id: z.uuid() }).nullable(),
})
type Result = z.infer<typeof resultSchema>
type Cursor = Result['nextCursor']
type Complaint = Result['complaints'][number]

export function FeedbackComplaintsPage() {
  const storeId = useActiveStoreId()
  const { user } = useAuth()
  return user ? <FeedbackComplaintsForStore key={`${user.id}:${storeId}`} storeId={storeId} memberId={user.id} /> : null
}

function FeedbackComplaintsForStore({ memberId, storeId }: { memberId: string; storeId: string }) {
  const { locale, text } = useI18n()
  const [cursor, setCursor] = useState<Cursor>(null)
  const [previous, setPrevious] = useState<Cursor[]>([])
  const [message, setMessage] = useState<{ body: string; error: boolean }>()
  const path = `/owner-api/v2/stores/${storeId}/feedback-complaints`
  const query = useQuery({
    queryKey: ['feedback-complaints', memberId, storeId, cursor],
    queryFn: async ({ signal }) => {
      const search = cursor ? '?' + new URLSearchParams({ beforeAt: cursor.receivedAt, beforeId: cursor.id }) : ''
      return resultSchema.parse(await apiRequest(path + search, { ownerAuth: true, signal }))
    },
    gcTime: 0,
    staleTime: 0,
    retry: false,
  })

  const assignment = useMutation({
    mutationFn: ({ complaint, assigneeId }: { complaint: Complaint; assigneeId: string | null }) =>
      apiRequest(`${path}/${complaint.id}/assignment`, {
        method: 'PUT',
        body: { assigneeId, expectedAssigneeId: complaint.assigneeId },
        ownerAuth: true,
      }),
    onMutate: () => setMessage(undefined),
    onSuccess: () => setMessage({
      body: text({ ja: '担当者を更新しました。', en: 'Assignment updated.' }),
      error: false,
    }),
    onError: (error) => {
      const code = error instanceof ApiError ? error.code : ''
      const body = code === 'NOT_FOUND'
        ? text({ ja: 'この回答は改善対応の対象外になりました。', en: 'This answer is no longer eligible for follow-up.' })
        : code === 'INVALID_ASSIGNEE' || code === 'CONFLICT'
          ? text({ ja: '担当者または店舗メンバーが変わりました。最新の一覧をご確認ください。', en: 'The assignment or store membership changed. Check the refreshed list.' })
          : text({ ja: '担当者を更新できませんでした。', en: 'Could not update the assignment.' })
      setMessage({ body, error: true })
    },
    onSettled: () => query.refetch(),
  })

  const denied = query.error instanceof ApiError && [401, 403].includes(query.error.status)
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Tokyo' })
  return <div className="owner-page">
    <PageTitle
      title={text(feedbackComplaintsTitle)}
      description={text({
        ja: '店舗内での改善に同意があった、QRアンケートの自由記入回答を表示します。分類はキーワードに基づくため、元の回答を確認してください。',
        en: 'Review written QR survey answers with permission for internal store improvement. Check the answer before acting on its keyword-based theme.',
      })}
      action={<Link className="button button--secondary" to={ownerStorePath(storeId, '/interviews')}>
        {text({ ja: '回答履歴に戻る', en: 'Back to response history' })}
      </Link>}
    />
    {message && <Notice tone={message.error ? 'error' : 'success'}>{message.body}</Notice>}
    {query.isFetching ? <LoadingState label={text({ ja: '改善対応の一覧を読み込んでいます', en: 'Loading feedback complaints' })} />
      : query.isError ? <Notice tone="error">{denied
        ? text({ ja: 'この店舗の改善対応は、店舗責任者のみ確認できます。', en: 'Only managers of this store can review its complaints.' })
        : <>{text({ ja: '改善対応の一覧を読み込めませんでした。', en: 'Could not load feedback complaints.' })}{' '}
          <Button variant="quiet" onClick={() => void query.refetch()}>{text({ ja: '再読み込み', en: 'Retry' })}</Button></>}
      </Notice>
      : query.data && <>
        {query.data.complaints.length === 0 && <EmptyState title={text({ ja: '改善対応の対象となる回答はありません', en: 'No eligible complaints on this page' })} />}
        {query.data.complaints.map((complaint) => <Panel key={complaint.id}>
          <h2>{text(themes[complaint.theme])}</h2>
          <time dateTime={complaint.receivedAt}>{date.format(new Date(complaint.receivedAt))}</time>
          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{complaint.answer}</p>
          <AssignmentControl key={complaint.assigneeId} complaint={complaint} members={query.data.members}
            disabled={assignment.isPending} save={(assigneeId) => assignment.mutate({ complaint, assigneeId })} />
        </Panel>)}
        {(previous.length > 0 || query.data.nextCursor) && <div className="pagination">
          <Button variant="secondary" disabled={previous.length === 0 || assignment.isPending} onClick={() => {
            setCursor(previous.at(-1) ?? null)
            setPrevious(previous.slice(0, -1))
          }}>{text({ ja: '前へ', en: 'Previous' })}</Button>
          <Button variant="secondary" disabled={query.data.nextCursor === null || assignment.isPending} onClick={() => {
            setPrevious([...previous, cursor])
            setCursor(query.data.nextCursor)
          }}>{text({ ja: '次へ', en: 'Next' })}</Button>
        </div>}
      </>}
  </div>
}

function AssignmentControl({ complaint, members, disabled, save }: {
  complaint: Complaint
  members: Result['members']
  disabled: boolean
  save: (assigneeId: string | null) => void
}) {
  const { text } = useI18n()
  const id = useId()
  const [selected, setSelected] = useState(complaint.assigneeId ?? '')
  return <form onSubmit={(event) => {
    event.preventDefault()
    if (!disabled && selected !== (complaint.assigneeId ?? '')) save(selected || null)
  }}>
    <label htmlFor={id}>{text({ ja: '担当者', en: 'Assignee' })}</label>
    <select id={id} value={selected} onChange={(event) => setSelected(event.target.value)} disabled={disabled}>
      <option value="">{text({ ja: '未割り当て', en: 'Unassigned' })}</option>
      {members.map((member) => <option key={member.id} value={member.id}>{member.label}</option>)}
    </select>
    <Button type="submit" variant="secondary" disabled={disabled || selected === (complaint.assigneeId ?? '')}>
      {text({ ja: '担当者を保存', en: 'Save assignment' })}
    </Button>
  </form>
}
