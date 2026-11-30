import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { ApiError } from '../../shared/api/http'
import { useI18n } from '../../shared/i18n'
import { Button, Notice, PageTitle, Panel } from '../../shared/ui/ui'
import { ownerStorePath, useActiveStoreId } from '../owner/store-scope'
import { completeLocalAudit, getLocalAudit, saveLocalAudit, type AuditInput, type FaqEvidence, type LocalAudit } from './local-evidence-api'
import { FaqAuditFields, FaqAuditFinding } from './LocalAuditFaq'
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

const sources = {
  owner_entered_nap: ['所有者が申告した情報', 'Owner-attested details'],
  owner_attested_store_settings: ['所有者が申告した店舗設定', 'Owner-attested store settings'],
  owner_supplied_jsonld: ['所有者が申告した JSON-LD', 'Owner-attested JSON-LD'],
} as const

const auditFields = ['name', 'address', 'phone', 'website'] as const
const settingsFields = ['name', 'address', 'website'] as const

function faqFromForm(form: FormData): FaqEvidence | undefined {
  const sourceUrl = String(form.get('faqSourceUrl') ?? '').trim()
  const question = String(form.get('faqQuestion') ?? '').trim()
  const answer = String(form.get('faqAnswer') ?? '').trim()
  return sourceUrl || question || answer ? { sourceUrl, question, answer } : undefined
}

function LocalAuditEditor({ storeId, initial }: { storeId: string; initial: NonNullable<LocalAudit['editor']> }) {
  const { locale } = useI18n()
  const t = (ja: string, en: string) => locale === 'ja' ? ja : en
  const client = useQueryClient()
  const [attested, setAttested] = useState(false)
  const [invalidJson, setInvalidJson] = useState(false)
  const [confirmedSettingsVersion, setConfirmedSettingsVersion] = useState<string | null>(null)
  const settingsConfirmed = Boolean(initial.settingsToConfirm && initial.settingsVersion &&
    confirmedSettingsVersion === initial.settingsVersion)
  const save = useMutation({
    mutationFn: (input: AuditInput) => saveLocalAudit(storeId, {
      ...input, expectedRevision: initial.revision, attested,
      expectedSettingsVersion: input.verifySettings ? initial.settingsVersion : null,
    }),
    onSuccess: async (data) => {
      client.setQueryData(['local-seo-audit', storeId], data)
      await client.invalidateQueries({ queryKey: ['local-seo-audit', storeId] })
    },
  })

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const nap: AuditInput['nap'] = {}
    for (const field of auditFields) {
      const value = String(form.get(field) ?? '').trim()
      if (value) nap[field] = value
    }

    const document = String(form.get('jsonLd') ?? '').trim()
    let jsonLd: AuditInput['jsonLd'] = null
    if (document) {
      try {
        const parsed: unknown = JSON.parse(document)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          setInvalidJson(true)
          return
        }
        jsonLd = parsed as Record<string, unknown>
      } catch {
        setInvalidJson(true)
        return
      }
    }
    setInvalidJson(false)
    const faq = faqFromForm(form)
    save.mutate({ nap, jsonLd, ...(faq ? { faq } : {}), verifySettings: settingsConfirmed })
  }

  return (
    <form className="local-evidence-editor" onSubmit={submit}>
      <fieldset disabled={save.isPending}>
        <legend>{t('所有者申告の監査データ', 'Owner-attested audit inputs')}</legend>
        <p>{t('店舗が直接管理する情報だけを入力してください。空欄の項目は確認済みの店舗設定がなければ不明になります。', 'Enter details your business controls. Blank fields stay unknown unless covered by store settings you attest to below.')}</p>
        <div className="meo-form-grid">
          {auditFields.map((field) => (
            <label key={field}>{t(fields[field][0], fields[field][1])}
              <input name={field} type={field === 'website' ? 'url' : field === 'phone' ? 'tel' : 'text'} maxLength={2048} defaultValue={initial.nap[field]} />
            </label>
          ))}
        </div>
        <label>{t('自社で管理する JSON-LD（任意）', 'Business-owned JSON-LD (optional)')}
          <textarea name="jsonLd" rows={6} maxLength={40000} defaultValue={initial.jsonLd ? JSON.stringify(initial.jsonLd, null, 2) : ''} />
        </label>
        <FaqAuditFields initial={initial.faq} />
        <p><Link to={ownerStorePath(storeId, '/store')}>{t('現在の店舗設定を確認', 'Review current store settings')}</Link></p>
        {initial.settingsToConfirm && initial.settingsVersion ? <div className="local-evidence-settings">
          <p>{t('申告対象となる現在の店舗設定', 'Store settings to attest to')}</p>
          <dl>
            {settingsFields.map((field) => (
              <div key={field}>
                <dt>{t(fields[field][0], fields[field][1])}</dt>
                <dd>{initial.settingsToConfirm?.[field] ?? t('未設定', 'Not set')}</dd>
              </div>
            ))}
          </dl>
          <label className="local-evidence-check">
            <input type="checkbox" name="verifySettings" checked={settingsConfirmed}
              onChange={(event) => setConfirmedSettingsVersion(event.target.checked ? initial.settingsVersion : null)} />
            {t('上記の値は自社で管理する情報です。空欄の項目に使うことを申告します。', 'I attest that my business controls the values shown above and authorize their use for blank fields.')}
          </label>
          {initial.verifySettings ? <p>{t('今回も店舗設定を使う場合は、表示された値を再度確認して申告してください。', 'To keep using store settings after saving, attest to the values shown again.')}</p> : null}
        </div> : null}
        <label className="local-evidence-check">
          <input type="checkbox" name="attested" required checked={attested} onChange={(event) => setAttested(event.target.checked)} />
          {t('入力した情報と JSON-LD は自社が管理しています。外部のプロフィールや CSV から転記していません。', 'I attest that my business controls these inputs and JSON-LD and that I did not copy them from an external profile or CSV.')}
        </label>
        <Button type="submit" busy={save.isPending} disabled={!attested}>{t('監査の入力を保存', 'Save audit inputs')}</Button>
      </fieldset>
      {invalidJson ? <Notice tone="error">{t('JSON オブジェクトを入力してください。', 'Enter a valid JSON object.')}</Notice> : null}
      {save.isError ? <Notice tone="error">
        {save.error instanceof ApiError && ['AUDIT_REVISION_CONFLICT', 'AUDIT_SETTINGS_CHANGED'].includes(save.error.code)
          ? t('入力が更新されました。ページを再読み込みしてください。', 'The evidence changed. Reload the page before saving again.')
          : t('入力を保存できませんでした。内容を確認してください。', 'Could not save the audit inputs. Check the fields and try again.')}
      </Notice> : null}
    </form>
  )
}

const unassessableLabels = {
  ...fields,
  ...checks,
  faq: ['FAQ の比較', 'FAQ comparison'],
} as const

function LocalAuditCompletion({ storeId, completion }: {
  storeId: string
  completion: NonNullable<LocalAudit['completion']>
}) {
  const { locale } = useI18n()
  const t = (ja: string, en: string) => locale === 'ja' ? ja : en
  const client = useQueryClient()
  const [confirmed, setConfirmed] = useState(false)
  const execute = useMutation({
    mutationFn: () => completeLocalAudit(storeId, completion.sourceVersion),
    onSuccess: () => client.invalidateQueries({ queryKey: ['local-seo-audit', storeId] }),
    onError: () => {
      setConfirmed(false)
      void client.invalidateQueries({ queryKey: ['local-seo-audit', storeId] })
    },
  })
  const receipt = completion.receipt

  return (
    <section>
      <h3>{t('監査完了記録', 'Audit completion receipt')}</h3>
      {receipt ? <>
        <dl>
          <div><dt>{t('記録 ID', 'Receipt ID')}</dt><dd>{receipt.id}</dd></div>
          <div><dt>{t('完了日時', 'Completed at')}</dt><dd>
            <time dateTime={receipt.completedAt}>{new Date(receipt.completedAt).toLocaleString(locale)}</time>
          </dd></div>
          <div><dt>{t('店舗 ID', 'Store ID')}</dt><dd>{receipt.storeId}</dd></div>
          <div><dt>{t('証跡の版', 'Evidence revision')}</dt><dd>{receipt.evidenceRevision}</dd></div>
          <div><dt>{t('証跡の出所', 'Evidence provenance')}</dt><dd>
            {t('所有者が申告した自社証跡', 'Owner-attested first-party evidence')} · <time dateTime={receipt.provenance.timestamp}>
              {new Date(receipt.provenance.timestamp).toLocaleString(locale)}
            </time>
          </dd></div>
        </dl>
        <h4>{t('評価できなかった項目', 'Unassessable items')}</h4>
        <ul>{receipt.unassessable.map((item) => <li key={item}>{t(unassessableLabels[item][0], unassessableLabels[item][1])}</li>)}</ul>
      </> : <form onSubmit={(event) => {
        event.preventDefault()
        if (confirmed && !execute.isPending) execute.mutate()
      }}>
        <label className="local-evidence-check">
          <input type="checkbox" required checked={confirmed} disabled={execute.isPending}
            onChange={(event) => setConfirmed(event.target.checked)} />
          {t('保存済みの自社証跡を使って監査を実行します。', 'I confirm that I want to run the audit on saved first-party evidence.')}
        </label>
        <Button type="submit" busy={execute.isPending} disabled={!confirmed}>{t('監査を実行', 'Run audit')}</Button>
        {execute.isError ? <Notice tone="error">{t('監査を実行できませんでした。証跡と権限を確認してください。', 'Could not run the audit. Check the evidence and your access.')}</Notice> : null}
      </form>}
    </section>
  )
}

export function LocalAuditPanel({ storeId }: { storeId: string }) {
  const { locale } = useI18n()
  const t = (ja: string, en: string) => locale === 'ja' ? ja : en
  const local = (values: readonly [string, string]) => t(values[0], values[1])
  const audit = useQuery({
    queryKey: ['local-seo-audit', storeId],
    queryFn: ({ signal }) => getLocalAudit(storeId, signal),
    retry: false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  })
  const stamp = (value: string) => new Date(value).toLocaleString(locale)

  return (
    <Panel className="local-evidence-audit">
      {audit.isPending ? <p role="status">{t('監査データを読み込んでいます。', 'Loading audit evidence.')}</p> : null}
      {audit.isError ? <Notice tone="error">
        {t('監査データを読み込めませんでした。', 'Could not load audit evidence.')}
        <Button type="button" variant="secondary" onClick={() => void audit.refetch()}>{t('再読込', 'Reload')}</Button>
      </Notice> : null}
      {audit.data ? <>
        {audit.data.editor ? <LocalAuditEditor key={`${storeId}-${audit.data.editor.revision ?? 'new'}`} storeId={storeId} initial={audit.data.editor} /> : null}
        <h2>{t('監査プレビュー', 'Audit preview')}</h2>
        <p>{t('比較は所有者の申告値に基づきます。公開情報の確認には別途証跡が必要です。', 'Comparisons use owner-attested values. Public information requires separate evidence.')}</p>
        <p>{t('確認時刻', 'Evaluated at')} {stamp(audit.data.evaluatedAt)}</p>
        {audit.data.snapshot ? (
          <p>{local(sources[audit.data.snapshot.provenance.source])} · {stamp(audit.data.snapshot.provenance.timestamp)} · {t('型', 'Type')} {audit.data.snapshot.schemaType ?? t('不明', 'Unknown')}</p>
        ) : <p>{t('所有者が入力した JSON-LD はありません。', 'Owner-attested JSON-LD is unknown.')}</p>}
        <dl>
          {audit.data.checks.map((check) => (
            <div key={check.field}>
              <dt><strong>{local(fields[check.field])} · {local(statuses[check.status])}</strong></dt>
              <dd>{check.owned
                ? <>{local(sources[check.owned.provenance.source])} · {stamp(check.owned.provenance.timestamp)} · {check.owned.value}</>
                : t('店舗側の値は不明', 'Owned value unknown')}</dd>
              <dd>JSON-LD · {check.jsonLdValue ?? '—'}</dd>
            </div>
          ))}
        </dl>
        <FaqAuditFinding comparison={audit.data.faqComparison} />
        {!audit.isError && audit.data.completion && (!audit.isFetching || !audit.data.completion.receipt)
          ? <LocalAuditCompletion key={`${storeId}-${audit.data.completion.sourceVersion}`} storeId={storeId} completion={audit.data.completion} />
          : null}
        <h3>{t('公開情報の確認', 'External checks')}</h3>
        <ul>{audit.data.externalChecks.map(({ check, status }) => (
          <li key={check}>
            <span>{local(checks[check])} · {local(statuses[status])}</span>
            {check === 'ai_visibility' ? <div>{t('外部 AI 回答での推奨', 'Recommendations in third-party AI answers')} · {local(statuses.unknown)}</div> : null}
          </li>
        ))}</ul>
      </> : null}
    </Panel>
  )
}

export function LocalAuditPage() {
  const { text } = useI18n()
  const storeId = useActiveStoreId()
  return <div className="owner-page">
    <PageTitle title={text({ ja: 'ローカル SEO・AIO 監査', en: 'Local SEO and AIO audit' })} />
    <LocalAuditPanel storeId={storeId} />
  </div>
}
