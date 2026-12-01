import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { apiRequest } from '../../shared/api/http'
import { useI18n } from '../../shared/i18n'
import { Button, LoadingState, Notice, Panel } from '../../shared/ui/ui'
import { ProposalApprovalRequest } from './ProposalApprovalRequest'

type Decision = 'approved' | 'rejected'

type ProposalPage = {
  items: {
    id: string
    title: string
    summary: string
    status: 'proposed' | Decision
    evidence: {
      id: string
      kind: 'qr_survey' | 'owned_website' | 'owned_profile' | 'manual_first_party'
      observedAt: string
      facts: {
        rating?: number
        text?: string
        metric?: string
        state?: string
        keyword?: string
        rank?: number
        sourceUrl?: string
      }
    }[]
  }[]
  nextCursor: string | null
}

export function DeveloperProposalReview({ locationId, memberId }: { locationId: string; memberId: string }) {
  const { locale, text } = useI18n()
  const [cursors, setCursors] = useState<string[]>([])
  const after = cursors.at(-1)
  const path = `/owner-api/v2/stores/${locationId}/developer-proposals`
  const query = useQuery({
    queryKey: ['developer-proposals', memberId, locationId, after],
    queryFn: ({ signal }) => apiRequest<ProposalPage>(after ? `${path}?after=${encodeURIComponent(after)}` : path, {
      ownerAuth: true, signal,
    }),
    gcTime: 0,
    retry: false,
  })
  const decision = useMutation({
    mutationFn: ({ id, choice }: { id: string; choice: Decision }) =>
      apiRequest(`${path}/${id}/decision`, { method: 'POST', ownerAuth: true, body: { decision: choice } }),
    onSettled: () => query.refetch(),
  })
  const status = {
    proposed: text({ ja: '未審査', en: 'Awaiting review' }),
    approved: text({ ja: '承認済み', en: 'Approved' }),
    rejected: text({ ja: '却下済み', en: 'Rejected' }),
  }
  const sources = {
    qr_survey: text({ ja: '共有に同意した回答', en: 'Consented survey feedback' }),
    owned_website: text({ ja: '自社ウェブサイト', en: 'Owned website check' }),
    owned_profile: text({ ja: '店舗のアンケート公開状況', en: 'Location survey status' }),
    manual_first_party: text({ ja: '自社データの手動測定', en: 'Manual measurement of owned data' }),
  }
  const next = query.data?.nextCursor
  const refresh = text({ ja: '改善提案を更新', en: 'Refresh proposals' })

  return <Panel>
    <h2>{text({ ja: '改善提案の審査', en: 'Review improvement proposals' })}</h2>
    <Button type="button" variant="secondary" disabled={decision.isPending} busy={query.isFetching}
      onClick={() => void query.refetch()}>{refresh}</Button>
    {query.isFetching && <LoadingState label={text({ ja: '提案を読み込んでいます', en: 'Loading proposals' })} />}
    {query.isError && <Notice tone="error">{text({ ja: '提案を取得できませんでした。', en: 'Could not load proposals.' })}</Notice>}
    {decision.isError && <Notice tone="error">{text({
      ja: '審査結果を保存できませんでした。提案の現在の状態を確認してください。',
      en: 'Could not save the decision. Check the current proposal status.',
    })}</Notice>}
    {!query.isFetching && query.isSuccess && <>
      {query.data.items.length === 0 && <p>{text({ ja: '審査できる提案はありません。', en: 'No eligible proposals.' })}</p>}
      {query.data.items.length > 0 && <ul className="form-stack">
        {query.data.items.map((proposal) => <li key={proposal.id}>
          <h3>{proposal.title}</h3>
          <p>{status[proposal.status]}</p>
          <p>{proposal.summary}</p>
          <ul>
            {proposal.evidence.map(({ id, kind, observedAt, facts }) => <li key={id}>
              <strong>{sources[kind]}</strong>{' · '}
              <time dateTime={observedAt}>{new Date(observedAt).toLocaleString(locale)}</time>
              {facts.metric && <p>{facts.metric} · {facts.state}</p>}
              {facts.keyword && <p>{facts.keyword} · {facts.rank ?? text({ ja: '不明', en: 'Unknown' })}</p>}
              {facts.rating !== undefined && <p>{text({ ja: '評価', en: 'Rating' })} {facts.rating}</p>}
              {facts.text && <p>{facts.text}</p>}
              {facts.sourceUrl && <p className="field-help">{facts.sourceUrl}</p>}
            </li>)}
          </ul>
          {proposal.status === 'proposed' && <>
            {proposal.evidence.length > 0 && proposal.evidence.every(({ kind }) => kind === 'owned_profile') &&
              <ProposalApprovalRequest path={`${path}/${proposal.id}/approval-request`} memberId={memberId} disabled={decision.isPending} />}
            <Button type="button" disabled={decision.isPending}
              onClick={() => decision.mutate({ id: proposal.id, choice: 'approved' })}>
              {text({ ja: '承認', en: 'Approve' })}
            </Button>{' '}
            <Button type="button" variant="secondary" disabled={decision.isPending}
              onClick={() => decision.mutate({ id: proposal.id, choice: 'rejected' })}>
              {text({ ja: '却下', en: 'Reject' })}
            </Button>
          </>}
        </li>)}
      </ul>}
      {after && <Button type="button" variant="secondary" disabled={decision.isPending}
        onClick={() => setCursors(cursors.slice(0, -1))}>{text({ ja: '前へ', en: 'Previous' })}</Button>}
      {next && <Button type="button" variant="secondary" disabled={decision.isPending}
        onClick={() => setCursors([...cursors, next])}>{text({ ja: '次へ', en: 'Next' })}</Button>}
    </>}
  </Panel>
}
