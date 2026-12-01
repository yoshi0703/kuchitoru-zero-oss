import { useQuery } from '@tanstack/react-query'
import { useRef, useState, type FormEvent } from 'react'
import { useAuth } from '../auth/auth-context'
import { apiRequest } from '../../shared/api/http'
import { useI18n } from '../../shared/i18n'
import { copyText } from '../../shared/lib/clipboard'
import { createIdempotencyKey } from '../../shared/lib/idempotency'
import { Button, LoadingState, Notice, PageTitle, Panel } from '../../shared/ui/ui'
import { useActiveStoreId } from '../owner/store-scope'
import { DeveloperProposalReview } from './DeveloperProposalReview'

type Kind = 'owned_website' | 'owned_profile' | 'manual_first_party'
type Evidence = {
  id: string
  kind: Kind
  sourceUrl?: string
  observedAt: string
  facts: { metric?: string; state?: string; keyword?: string; rank?: number | null }
  eligible: true | false
}

type Diagnosis = {
  audit: {
    checks: {
      metric: 'hours' | 'contact' | 'accessibility' | 'survey_published'
      state: 'present' | 'missing' | 'unknown'
      observedAt: string | null
    }[]
  }
  feedbackAnalysis: { feedbackCount: number; ratedCount: number; averageRating: number | null }
}

export function DeveloperEvidencePage() {
  const locationId = useActiveStoreId()
  const { user } = useAuth()
  const { locale, text, formatNumber } = useI18n()
  const path = `/owner-api/v2/stores/${locationId}/developer-evidence`
  const query = useQuery({
    queryKey: ['developer-evidence', user?.id, locationId],
    queryFn: () => apiRequest<Evidence[]>(path, { ownerAuth: true }),
  })
  const [kind, setKind] = useState<Kind>('owned_website')
  const [pending, setPending] = useState('')
  const [error, setError] = useState(false)
  const [copiedId, setCopiedId] = useState('')
  const createAttempt = useRef<{ payload: string; key: string } | null>(null)
  const [showDiagnosis, setShowDiagnosis] = useState(false)
  const diagnosis = useQuery({
    queryKey: ['developer-diagnosis', user?.id, locationId],
    queryFn: ({ signal }) => apiRequest<Diagnosis>(`${path}/diagnosis`, { ownerAuth: true, signal }),
    enabled: showDiagnosis && query.isSuccess,
    retry: false,
    gcTime: 0,
  })
  const labels = {
    owned_website: text({ ja: '自社ウェブサイト', en: 'Owned website check' }),
    owned_profile: text({ ja: '店舗のアンケート公開状況', en: 'Location survey status' }),
    manual_first_party: text({ ja: '自社データの手動測定', en: 'Manual measurement of owned data' }),
  }
  const checkLabels = {
    hours: text({ ja: '営業時間', en: 'Opening hours' }),
    contact: text({ ja: '連絡先', en: 'Contact details' }),
    accessibility: text({ ja: 'アクセシビリティ', en: 'Accessibility' }),
    survey_published: text({ ja: '店舗のアンケート公開状況', en: 'Location survey status' }),
  }
  const stateLabels = {
    present: text({ ja: '確認済み', en: 'Present' }),
    missing: text({ ja: 'なし', en: 'Missing' }),
    unknown: text({ ja: '不明', en: 'Unknown' }),
  }

  async function refreshEvidence() {
    if (showDiagnosis) await Promise.all([query.refetch(), diagnosis.refetch()])
    else await query.refetch()
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const form = event.currentTarget
    const fields = new FormData(form)
    setPending('create')
    setError(false)
    try {
      const source = kind === 'owned_profile' ? {} : {
        sourceUrl: String(fields.get('sourceUrl') ?? ''),
        observedAt: new Date(String(fields.get('observedAt') ?? '')).toISOString(),
        firstParty: fields.get('firstParty') === 'on',
      }
      const fact = kind === 'owned_profile' ? {} : kind === 'owned_website'
        ? { metric: fields.get('metric'), state: fields.get('state') }
        : { keyword: fields.get('keyword'), rank: fields.get('rank') ? Number(fields.get('rank')) : null }
      const body = { kind, ...source, ...fact }
      const payload = JSON.stringify({ locationId, body })
      if (createAttempt.current?.payload !== payload) {
        createAttempt.current = { payload, key: createIdempotencyKey() }
      }
      await apiRequest(path, {
        method: 'POST', ownerAuth: true, body, idempotencyKey: createAttempt.current.key,
      })
      createAttempt.current = null
      form.reset()
      await refreshEvidence()
    } catch {
      setError(true)
    } finally {
      setPending('')
    }
  }

  async function retire(id: string) {
    if (pending) return
    setPending(id)
    setError(false)
    try {
      await apiRequest(`${path}/${id}`, { method: 'DELETE', ownerAuth: true })
      await refreshEvidence()
    } catch {
      setError(true)
    } finally {
      setPending('')
    }
  }

  return <div className="owner-page">
    <PageTitle title={text({ ja: '開発者APIの根拠データ', en: 'Developer API evidence' })} showTitle />
    {query.isLoading && <LoadingState label={text({ ja: '根拠データを読み込んでいます', en: 'Loading evidence' })} />}
    {(error || query.isError) && <Notice tone="error">{text({
      ja: '操作に失敗しました。管理者権限、登録済みサイトと根拠のURL、入力内容を確認してください。',
      en: 'The operation failed. Check your store role, the registered website and evidence URL, and the required fields.',
    })}</Notice>}
    {query.data && <>
      {query.isSuccess && user && <DeveloperProposalReview key={`${user.id}:${locationId}`}
        memberId={user.id} locationId={locationId} />}
      {query.isSuccess && <Panel>
        <h2>{text({ ja: '開発者APIの診断', en: 'Developer API diagnosis' })}</h2>
        <Button type="button" variant="secondary" busy={diagnosis.isFetching} onClick={() => {
          if (showDiagnosis) void diagnosis.refetch()
          else setShowDiagnosis(true)
        }}>
          {showDiagnosis
            ? text({ ja: '診断を更新', en: 'Refresh diagnosis' })
            : text({ ja: '診断を表示', en: 'Show diagnosis' })}
        </Button>
        {showDiagnosis && !diagnosis.isFetching && diagnosis.isError && <Notice tone="error">{text({
          ja: '診断を取得できませんでした。店舗の管理権限を確認してください。',
          en: 'Could not load the diagnosis. Check your access to this location.',
        })}</Notice>}
        {showDiagnosis && !diagnosis.isFetching && diagnosis.isSuccess && <>
          <dl>
            {diagnosis.data.audit.checks.map(({ metric, state, observedAt }) => <div key={metric}>
              <dt>{checkLabels[metric]}</dt>
              <dd>{stateLabels[state]}{observedAt && <> · <time dateTime={observedAt}>{new Date(observedAt).toLocaleString(locale)}</time></>}</dd>
            </div>)}
            <div>
              <dt>{text({ ja: '共有に同意した回答', en: 'Consented responses' })}</dt>
              <dd>{formatNumber(diagnosis.data.feedbackAnalysis.feedbackCount)}</dd>
            </div>
            <div>
              <dt>{text({ ja: '評価あり', en: 'Rated responses' })}</dt>
              <dd>{formatNumber(diagnosis.data.feedbackAnalysis.ratedCount)}</dd>
            </div>
            <div>
              <dt>{text({ ja: '平均評価', en: 'Average rating' })}</dt>
              <dd>{diagnosis.data.feedbackAnalysis.averageRating === null
                ? stateLabels.unknown
                : formatNumber(diagnosis.data.feedbackAnalysis.averageRating)}</dd>
            </div>
          </dl>
        </>}
      </Panel>}
      <Panel>
        <h2>{text({ ja: '根拠を記録', en: 'Record evidence' })}</h2>
        <form className="form-stack" onSubmit={(event) => void save(event)}>
          <label>{text({ ja: '根拠の種類', en: 'Evidence type' })}
            <select value={kind} onChange={(event) => setKind(event.target.value as Kind)}>
              {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          {kind === 'owned_profile' && <p className="field-help">{text({
            ja: 'クチトル内の店舗アンケートの現在の公開状況を記録します。',
            en: 'Record the current survey publication status from Kuchitoru.',
          })}</p>}
          {kind !== 'owned_profile' && <>
            <label>{text({ ja: '根拠を確認できるHTTPS URL', en: 'HTTPS URL where the evidence can be checked' })}
              <input name="sourceUrl" type="url" maxLength={1024} required />
            </label>
            <label>{text({ ja: '確認した日時', en: 'Time observed' })}<input name="observedAt" type="datetime-local" required /></label>
            {kind === 'owned_website' ? <>
              <label>{text({ ja: '確認項目', en: 'Field checked' })}
                <select name="metric">
                  <option value="hours">{text({ ja: '営業時間', en: 'Opening hours' })}</option>
                  <option value="contact">{text({ ja: '連絡先', en: 'Contact details' })}</option>
                  <option value="accessibility">{text({ ja: 'アクセシビリティ', en: 'Accessibility' })}</option>
                </select>
              </label>
              <label>{text({ ja: '確認結果', en: 'Observed state' })}
                <select name="state">
                  <option value="present">{text({ ja: '掲載あり', en: 'Present' })}</option>
                  <option value="missing">{text({ ja: '掲載なし', en: 'Missing' })}</option>
                </select>
              </label>
            </> : <>
              <label>{text({ ja: '自社データの検索語', en: 'Keyword in owned data' })}<input name="keyword" maxLength={120} required /></label>
              <label>{text({ ja: '順位（未確認の場合は空欄）', en: 'Rank (leave blank if unknown)' })}<input name="rank" type="number" min="1" max="1000" /></label>
            </>}
            <p className="field-help">{text({
              ja: '店舗に登録した自社ウェブサイトのURLで、確認した根拠を第三者が確認できる場所を指定してください。',
              en: 'Use a URL on the location’s registered website where another person can check the evidence.',
            })}</p>
            <label><input name="firstParty" type="checkbox" required />{' '}{text({
              ja: '自社サイトまたは自社データを直接確認しました。外部サイトからの転載や派生データは含みません。',
              en: 'I inspected our own website or data directly. The observation contains no third-party or derived data.',
            })}</label>
          </>}
          <Button type="submit" disabled={Boolean(pending)} busy={pending === 'create'}>{text({ ja: '保存', en: 'Save evidence' })}</Button>
        </form>
      </Panel>
      <Panel>
        <h2>{text({ ja: '保存済みの根拠', en: 'Recorded evidence' })}</h2>
        {query.data.length === 0 ? <p>{text({ ja: '根拠はまだありません。', en: 'No evidence recorded.' })}</p> : <ul className="form-stack">
          {query.data.map((entry) => <li key={entry.id}>
            <strong>{labels[entry.kind]}</strong>
            <p>{entry.facts.metric ?? entry.facts.keyword} · {entry.facts.state ?? entry.facts.rank ?? text({ ja: '不明', en: 'Unknown' })}</p>
            {entry.sourceUrl && <p className="field-help">{entry.sourceUrl}</p>}
            <p className="field-help"><time dateTime={entry.observedAt}>{new Date(entry.observedAt).toLocaleString(locale)}</time></p>
            {!entry.eligible && <p>{text({ ja: '現在の登録サイトと一致しません。', en: 'This source is outside the current registered website.' })}</p>}
            <code>{entry.id}</code>{' '}
            <Button variant="quiet" type="button" onClick={() => void copyText(entry.id).then((ok) => setCopiedId(ok ? entry.id : ''))}>
              {copiedId === entry.id ? text({ ja: 'コピー済み', en: 'Copied' }) : text({ ja: 'IDをコピー', en: 'Copy ID' })}
            </Button>{' '}
            <Button variant="secondary" type="button" disabled={Boolean(pending)} busy={pending === entry.id} onClick={() => void retire(entry.id)}>
              {text({ ja: '使用を停止', en: 'Retire' })}
            </Button>
          </li>)}
        </ul>}
      </Panel>
    </>}
  </div>
}
