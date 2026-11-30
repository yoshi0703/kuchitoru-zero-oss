import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useI18n } from '../../shared/i18n'
import { Button, EmptyState, LoadingState, Notice, PageTitle, Panel } from '../../shared/ui/ui'
import { useAuth } from '../auth/auth-context'
import { ownerStorePath } from '../owner/store-scope'
import { readBatchDiagnosis, restoreBatchDiagnosis, runBatchDiagnosis, type BatchStoreResult } from './batch-diagnosis-api'

export const batchDiagnosisPath = '/dashboard/batch-diagnosis'

export function BatchDiagnosisLink({ group = null }: { group?: string | null }) {
  const { text } = useI18n()
  const label = group ? text({ ja: '選択したグループを診断', en: 'Diagnose selected group' })
    : text({ ja: '全店舗を診断', en: 'Diagnose all stores' })
  return <Link className="button button--secondary" to={group ? batchDiagnosisPath + '?' + new URLSearchParams({ group }).toString() : batchDiagnosisPath}>{label}</Link>
}

const metricCopy = {
  hours: { ja: '営業時間', en: 'Opening hours' },
  contact: { ja: '連絡先', en: 'Contact details' },
  accessibility: { ja: 'アクセシビリティ情報', en: 'Accessibility information' },
  survey_published: { ja: 'アンケート公開', en: 'Survey availability' },
}

function StoreReport({ result }: { result: Extract<BatchStoreResult, { status: 'success' }> }) {
  const { text, formatDate, formatNumber } = useI18n()
  const { checks, feedback } = result.report
  return <>
    {feedback && (
      <p>{text({ ja: '共有に同意したQR回答', en: 'Consented QR responses' })}{' '}
        <strong>{formatNumber(feedback.feedbackCount)}</strong>{' '}
        {feedback.averageRating !== undefined && <>
          · {text({ ja: '平均評価（5点満点）', en: 'Average rating (out of 5)' })}{' '}
          <strong>{formatNumber(feedback.averageRating)}</strong>{' '}
          ({formatNumber(feedback.ratedCount)} {text({ ja: '件', en: 'rated' })})
        </>}
      </p>
    )}
    {checks && <ul>{checks.map((check) => (
      <li key={check.metric}>
        {text(metricCopy[check.metric])}{' · '}
        {check.state === 'present' ? text({ ja: '確認済み', en: 'Present' }) : text({ ja: '未掲載', en: 'Missing' })}{' · '}
        <time dateTime={check.observedAt}>{formatDate(new Date(check.observedAt), { dateStyle: 'medium' })}</time>{' '}
        <code>{check.evidenceId}</code>
      </li>
    ))}</ul>}
    <Link to={ownerStorePath(result.storeId, '/developer-evidence')}>
      {text({ ja: '店舗の根拠を確認', en: 'View store evidence' })}
    </Link>
  </>
}

function BatchRun({ actorId, group }: { actorId: string; group: string | null }) {
  const { text } = useI18n()
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])

  const generation = useMutation({
    mutationFn: (signal: AbortSignal) => runBatchDiagnosis(group, signal),
    retry: false,
  })
  const history = useQuery({
    queryKey: ['batch-diagnosis-history', actorId, group],
    queryFn: ({ signal }) => restoreBatchDiagnosis(group, signal),
    enabled: generation.isIdle,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
  const run = generation.data ?? (generation.isIdle && history.isSuccess && !history.isFetching ? history.data : null)
  const read = useQuery({
    queryKey: ['batch-diagnosis', actorId, group, run],
    queryFn: ({ signal }) => run ? readBatchDiagnosis(run, signal) : [],
    enabled: Boolean(run) && !generation.isPending,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    refetchInterval: run?.chunks.length ? 30_000 : false,
  })
  const rows = read.isSuccess && !read.isFetching && !read.isPaused && !generation.isPending ? read.data : undefined

  function generate() {
    controller.current?.abort()
    controller.current = new AbortController()
    generation.mutate(controller.current.signal)
  }

  return <>
    <div className="button-group">
      <Button type="button" busy={generation.isPending} onClick={generate}>
        {group !== null ? text({ ja: '選択したグループのレポートを作成', en: 'Generate reports for this group' })
          : text({ ja: '全店舗のレポートを作成', en: 'Generate all store reports' })}
      </Button>
      {run?.chunks.length ? <Button type="button" variant="secondary" disabled={read.isFetching || generation.isPending} onClick={() => void read.refetch()}>
        {text({ ja: '権限と根拠を再確認', en: 'Recheck access and evidence' })}
      </Button> : null}
    </div>
    {generation.isIdle && history.data && !history.isFetching && <p>{text({
      ja: '前回作成できたレポートを表示しています。', en: 'Showing completed reports from the latest run.',
    })}</p>}
    {generation.isIdle && history.isError && <Notice tone="error">{text({
      ja: '保存したレポートを確認できませんでした。店舗グループの権限と接続を確認してください。',
      en: 'Saved reports could not be loaded. Check your group access and connection.',
    })}</Notice>}
    {generation.isError || run?.incomplete || Boolean(run?.failedStoreIds.length) ? <Notice tone="error">{text({
      ja: 'すべての店舗を確認できませんでした。表示されている結果を確認し、必要に応じて再実行してください。',
      en: 'Some stores could not be reached. Review the available results and run again if needed.',
    })}</Notice> : null}
    {generation.isPending || (run && read.isFetching)
      ? <LoadingState label={text({ ja: '店舗ごとの権限と根拠を確認中', en: 'Checking access and evidence for each store' })} />
      : null}
    {rows?.length === 0 && !run?.incomplete && <EmptyState title={text({ ja: '対象店舗はありません', en: 'No eligible stores' })} />}
    {rows?.length ? <Panel>
      <div className="table-scroll" tabIndex={0} role="region" aria-label={text({ ja: '店舗診断結果', en: 'Store diagnosis results' })}>
        <table>
          <thead><tr>
            <th scope="col">{text({ ja: '店舗', en: 'Store' })}</th>
            <th scope="col">{text({ ja: '結果', en: 'Result' })}</th>
            <th scope="col">{text({ ja: 'レポート', en: 'Report' })}</th>
          </tr></thead>
          <tbody>{rows.map((result) => (
            <tr key={result.storeId}>
              <th scope="row">{result.status === 'success'
                ? <Link to={ownerStorePath(result.storeId)}>{result.name}</Link>
                : <code>{result.storeId}</code>}</th>
              <td>{result.status === 'success'
                ? text({ ja: '作成済み', en: 'Generated' })
                : result.status === 'denied' ? text({ ja: '閲覧不可', en: 'Access denied' })
                  : text({ ja: '不明', en: 'Unknown' })}</td>
              <td>{result.status === 'success' ? <StoreReport result={result} /> : null}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </Panel> : null}
  </>
}

export function BatchDiagnosisPage() {
  const [params] = useSearchParams()
  const group = params.get('group')
  const { user } = useAuth()
  const { text } = useI18n()
  return (
    <main className="owner-page owner-store-list-page">
      <PageTitle
        title={group !== null ? text({ ja: '選択したグループの診断レポート', en: 'Selected group diagnosis reports' })
          : text({ ja: '全店舗の診断レポート', en: 'All-store diagnosis reports' })}
        description={text({
          ja: '共有に同意したQR回答と、確認済みの店舗の根拠を使ってレポートを作成します。根拠が変わった場合は再作成してください。',
          en: 'Generate reports from consented QR responses and dated store evidence. Generate again if the evidence changes.',
        })}
        showTitle
        action={<Link className="button button--secondary" to="/dashboard">{text({ ja: '店舗一覧に戻る', en: 'Back to stores' })}</Link>}
      />
      {user && <BatchRun key={JSON.stringify([user.id, group])} actorId={user.id} group={group} />}
    </main>
  )
}
