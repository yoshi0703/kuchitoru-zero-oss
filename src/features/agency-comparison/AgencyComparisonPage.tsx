import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../auth/auth-context'
import { ownerStorePath } from '../owner/store-scope'
import { useI18n } from '../../shared/i18n'
import { Button, EmptyState, LoadingState, Notice, PageTitle, Panel } from '../../shared/ui/ui'
import { getAgencyComparison } from './agency-comparison-api'
import { ComparisonCsvDownload } from './ComparisonCsvDownload'
import { BatchDiagnosisLink } from '../batch-diagnosis/BatchDiagnosisPage'
import './agency-comparison.css'

export const agencyComparisonPath = '/dashboard/compare'

export function AgencyComparisonLink() {
  const { text } = useI18n()
  const label = text({ ja: '店舗を比較', en: 'Compare stores' })
  return (
    <nav className="owner-page agency-comparison-navigation" aria-label={label}>
      <Link className="button button--secondary" to={agencyComparisonPath}>{label}</Link>
    </nav>
  )
}

const proposalCopy = {
  hours: { ja: '営業時間を追加する', en: 'Add opening hours' },
  contact: { ja: '連絡先を追加する', en: 'Add contact details' },
  accessibility: { ja: 'アクセシビリティ情報を追加する', en: 'Add accessibility information' },
  survey_published: { ja: 'アンケートの公開状況を確認する', en: 'Review survey availability' },
}

export function AgencyComparisonPage() {
  const { user } = useAuth()
  const { locale, text } = useI18n()
  const [group, setGroup] = useState<string | null>(null)
  const [cursors, setCursors] = useState<string[]>([])
  const after = cursors.at(-1) ?? null

  const comparison = useQuery({
    queryKey: ['agency-comparison', user?.id, group, after],
    queryFn: ({ signal }) => getAgencyComparison(group, after, signal),
    enabled: Boolean(user),
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    refetchInterval: 30_000,
  })

  // A refetch or denial must not leave previously returned rows on screen.
  const page = user && comparison.isSuccess && !comparison.isFetching && !comparison.isPaused
    ? comparison.data
    : undefined
  const denied = typeof comparison.error === 'object' && comparison.error !== null
    && 'code' in comparison.error && comparison.error.code === '42501'
  const integer = new Intl.NumberFormat(locale)
  const decimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 })
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })

  function selectGroup(next: string | null) {
    setGroup(next)
    setCursors([])
  }

  return (
    <main className="owner-page owner-store-list-page">
      <PageTitle
        title={text({ ja: '店舗比較', en: 'Store comparison' })}
        description={text({
          ja: '開発者APIへの共有に同意したQRアンケートの回答数と評価、および確認した根拠に基づく改善提案を比較します。',
          en: 'Compare QR survey counts and ratings opted into Developer API sharing, and improvement suggestions backed by dated evidence.',
        })}
        showTitle
        action={<div className="button-group">
          <BatchDiagnosisLink group={group} />
          <Link className="button button--secondary" to="/dashboard">{text({ ja: '店舗一覧に戻る', en: 'Back to stores' })}</Link>
        </div>}
      />
      {comparison.isError ? <>
        <Notice tone="error">{denied
          ? text({ ja: 'この比較データを閲覧する権限がありません。', en: 'You do not have access to this comparison.' })
          : text({ ja: '比較データを読み込めませんでした。', en: 'Could not load comparison data.' })}
        </Notice>
        {group !== null
          ? <Button type="button" onClick={() => selectGroup(null)}>{text({ ja: 'すべての許可済み店舗', en: 'All authorized stores' })}</Button>
          : <Button type="button" onClick={() => void comparison.refetch()}>{text({ ja: '再試行', en: 'Try again' })}</Button>}
      </> : !page ? <LoadingState label={text({ ja: '比較データを確認しています', en: 'Checking comparison data' })} /> : (
        <Panel className="agency-comparison-panel">
          <label>
            {text({ ja: '店舗グループ', en: 'Store group' })}
            <select value={group ?? ''} onChange={(event) => selectGroup(event.target.value || null)}>
              <option value="">{text({ ja: 'すべての許可済み店舗', en: 'All authorized stores' })}</option>
              {page.groups.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
            </select>
          </label>
          {page.moreGroups && <p className="field-help">{text({
            ja: '先頭の50グループと選択中のグループを表示しています。',
            en: 'Showing the first 50 groups and the selected group.',
          })}</p>}
          {page.items.length ? (
            <div className="table-scroll" tabIndex={0} role="region" aria-label={text({ ja: '店舗比較表', en: 'Store comparison table' })}>
              <table>
                <thead><tr>
                  <th scope="col">{text({ ja: '店舗', en: 'Store' })}</th>
                  <th scope="col">{text({ ja: '共有に同意した回答数', en: 'Consented responses' })}</th>
                  <th scope="col">{text({ ja: '評価件数', en: 'Rated responses' })}</th>
                  <th scope="col">{text({ ja: '平均評価（5点満点）', en: 'Average rating (out of 5)' })}</th>
                  <th scope="col">{text({ ja: '根拠のある改善提案', en: 'Evidence-backed suggestions' })}</th>
                </tr></thead>
                <tbody>{page.items.map((store) => (
                  <tr key={store.id}>
                    <th scope="row"><Link to={ownerStorePath(store.id)}>{store.name}</Link></th>
                    <td>{integer.format(store.feedbackCount)}</td>
                    <td>{integer.format(store.ratedCount)}</td>
                    <td>{store.averageRating === null ? text({ ja: '評価なし', en: 'No ratings' }) : decimal.format(store.averageRating)}</td>
                    <td>{store.proposals.length ? <>
                      <ul className="agency-comparison-proposals">{store.proposals.map((proposal) => (
                        <li key={proposal.evidenceId}>
                          {text(proposalCopy[proposal.metric])}{' '}
                          <time dateTime={proposal.observedAt}>{date.format(new Date(proposal.observedAt))}</time>
                          <small>{text({ ja: '根拠ID', en: 'Evidence ID' })} <code>{proposal.evidenceId}</code></small>
                        </li>
                      ))}</ul>
                      <Link to={ownerStorePath(store.id, '/developer-evidence')}>{text({ ja: '店舗の根拠を確認', en: 'View store evidence' })}</Link>
                    </> : text({ ja: '提案なし', en: 'No suggestions' })}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : <EmptyState title={text({ ja: '比較できる店舗はありません', en: 'No stores available to compare' })} />}
          <div className="button-group">
            <Button type="button" variant="secondary" disabled={!cursors.length} onClick={() => setCursors((current) => current.slice(0, -1))}>
              {text({ ja: '前のページ', en: 'Previous page' })}
            </Button>
            <Button type="button" variant="secondary" disabled={!page.nextCursor} onClick={() => {
              if (page.nextCursor) setCursors([...cursors, page.nextCursor])
            }}>
              {text({ ja: '次のページ', en: 'Next page' })}
            </Button>
            <Button type="button" variant="secondary" onClick={() => void comparison.refetch()}>
              {text({ ja: '更新', en: 'Refresh' })}
            </Button>
          </div>
          {page.items.length > 0 && (
            <ComparisonCsvDownload key={JSON.stringify([user?.id, group, after])} group={group} after={after} />
          )}
        </Panel>
      )}
    </main>
  )
}
