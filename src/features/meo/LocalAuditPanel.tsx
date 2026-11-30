import { useQuery } from '@tanstack/react-query'
import { useI18n } from '../../shared/i18n'
import { Button, Notice, Panel } from '../../shared/ui/ui'
import { getLocalAudit } from './local-evidence-api'
import './local-evidence.css'

const fields = {
  name: ['店舗名', 'Business name'],
  address: ['住所', 'Address'],
  phone: ['電話番号', 'Phone'],
  website: ['Webサイト', 'Website'],
} as const

const statuses = {
  match: ['一致', 'Matches'],
  differs: ['表記に差があります', 'Different values'],
  missing: ['保存した JSON-LD に項目がありません', 'Missing in saved JSON-LD'],
  invalid: ['保存した JSON-LD の値が無効です', 'Invalid value in saved JSON-LD'],
  unknown: ['不明', 'Unknown'],
} as const

const checks = {
  live_website_jsonld: ['公開サイトの構造化データ', 'Structured data on the live site'],
  search_indexing: ['検索エンジンのインデックス登録', 'Search engine indexing'],
  external_citations: ['外部サイトへの掲載', 'External citations'],
  ai_visibility: ['AI 回答への掲載', 'Visibility in AI answers'],
} as const

const inputSources: Record<string, readonly [string, string]> = {
  manual: ['手入力', 'Manual entry'],
  google_business: ['Google ビジネス プロフィール', 'Google Business Profile'],
  csv: ['CSV インポート', 'CSV import'],
}

export function LocalAuditPanel({ storeId }: { storeId: string }) {
  const { locale } = useI18n()
  const t = (ja: string, en: string) => locale === 'ja' ? ja : en
  const local = (values: readonly [string, string]) => t(values[0], values[1])
  const audit = useQuery({
    queryKey: ['local-seo-audit', storeId],
    queryFn: ({ signal }) => getLocalAudit(storeId, signal),
    retry: false,
  })
  const stamp = (value: string | null) => value ? new Date(value).toLocaleString(locale) : t('不明', 'Unknown')
  return (
    <Panel className="local-evidence-audit">
      <h2>{t('ローカル SEO・AIO の証跡監査', 'Local SEO and AIO evidence audit')}</h2>
      {audit.isPending ? <p role="status">{t('監査データを読み込んでいます。', 'Loading audit evidence.')}</p> : null}
      {audit.isError ? <Notice tone="error">
        {t('監査データを読み込めませんでした。', 'Could not load audit evidence.')}
        <Button type="button" variant="secondary" onClick={() => void audit.refetch()}>{t('再読込', 'Reload')}</Button>
      </Notice> : null}
      {audit.data ? <>
        <p>{t('確認時刻', 'Evaluated at')} {stamp(audit.data.evaluatedAt)}</p>
        {audit.data.snapshot ? (
          <p>{t('保存した JSON-LD', 'Saved JSON-LD')} · {audit.data.snapshot.recordId} · {stamp(audit.data.snapshot.recordedAt)} · {t('型', 'Type')} {audit.data.snapshot.schemaType ?? t('不明', 'Unknown')} · {t('保存時の状態', 'Saved status')} {audit.data.snapshot.savedStatus ?? t('不明', 'Unknown')} · {t('記録された検証指摘数', 'Recorded validation issues')} {audit.data.snapshot.validationIssueCount ?? t('不明', 'Unknown')}</p>
        ) : <p>{t('保存した JSON-LD の証拠がありません。', 'No saved JSON-LD evidence is available.')}</p>}
        <dl>
          {audit.data.checks.map((check) => (
            <div key={check.field}>
              <dt><strong>{local(fields[check.field])} · {local(statuses[check.status])}</strong></dt>
              <dd>{check.owned ? <>
                {check.owned.source === 'workspace_profile' ? t('保存済みプロフィール', 'Saved workspace profile') : t('店舗設定', 'Store settings')}
                {check.owned.inputSource ? ` (${inputSources[check.owned.inputSource]?.[locale === 'ja' ? 0 : 1] ?? check.owned.inputSource})` : ''}
                {' · '}{stamp(check.owned.recordedAt)}{' · '}{check.owned.value}
              </> : t('店舗側の値は不明', 'Owned value unknown')}</dd>
              <dd>JSON-LD · {check.jsonLdValue ?? '—'}</dd>
            </div>
          ))}
        </dl>
        <h3>{t('公開情報の確認', 'External checks')}</h3>
        <ul>
          {audit.data.externalChecks.map(({ check, status }) => (
            <li key={check}>{local(checks[check])} · {local(statuses[status])}</li>
          ))}
        </ul>
        <p>{t('公開情報の確認には別途証跡が必要です。', 'External checks require separate evidence.')}</p>
      </> : null}
    </Panel>
  )
}
