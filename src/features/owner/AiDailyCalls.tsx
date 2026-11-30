import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { ApiError, apiRequest } from '../../shared/api/http'
import { useI18n } from '../../shared/i18n'
import { Button, LoadingState, Notice, Panel } from '../../shared/ui/ui'
import { useAuth } from '../auth/auth-context'

type Usage = {
  utcDay: string
  limit: number | null
  admitted: number
  failed: number
  uncertain: number
  inputTokens: string | null
  outputTokens: string | null
}

type Draft = { value: string; expectedLimit: number | null }

export function AiDailyCalls({ storeId }: { storeId: string }) {
  const { locale, text } = useI18n()
  const { user } = useAuth()
  const [draft, setDraft] = useState<Draft | null>(null)
  const queryClient = useQueryClient()
  const queryKey = ['owner-ai-daily-calls', user?.id, storeId]
  const path = `/owner-api/v2/stores/${storeId}/ai-daily-calls`
  const usage = useQuery({
    queryKey,
    queryFn: ({ signal }) => apiRequest<Usage>(path, { ownerAuth: true, signal }),
  })
  const save = useMutation({
    mutationFn: (body: Pick<Draft, 'expectedLimit'> & { limit: Usage['limit'] }) =>
      apiRequest<Usage>(path, { method: 'PUT', body, ownerAuth: true }),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKey, updated)
      setDraft(null)
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'CONFLICT') {
        void queryClient.invalidateQueries({ queryKey })
      }
    },
  })
  const copy = {
    heading: text({ ja: 'AIの利用上限と利用状況', en: 'AI call limit and usage' }),
    help: text({
      ja: '口コミ文の作成・書き直し・APIキーの確認を数えます。失敗や結果が未確定の呼び出しも上限に含みます。',
      en: 'Review drafts, rewrites, and API key checks count toward the limit, including failed and unconfirmed calls.',
    }),
    loading: text({ ja: 'AIの利用状況を読み込んでいます', en: 'Loading AI usage' }),
    loadError: text({ ja: 'AIの利用状況を読み込めませんでした。', en: 'Could not load AI usage.' }),
    retry: text({ ja: '再読み込み', en: 'Reload' }),
    limit: text({ ja: '1日の上限（回）', en: 'Daily limit (calls)' }),
    limitHelp: text({ ja: '空欄で上限なし。0で呼び出しを停止します。', en: 'Leave blank for no limit. Enter 0 to stop calls.' }),
    save: text({ ja: '上限を保存', en: 'Save limit' }),
    saved: text({ ja: '上限を保存しました。', en: 'Limit saved.' }),
    saveError: text({ ja: '上限を保存できませんでした。', en: 'Could not save the limit.' }),
    conflict: text({ ja: '上限が変更されました。最新の値を確認してください。', en: 'The limit has changed. Review the latest value.' }),
    admitted: text({ ja: '受け付けた件数', en: 'Accepted calls' }),
    failed: text({ ja: '失敗', en: 'Failed' }),
    uncertain: text({ ja: '結果未確定', en: 'Unconfirmed' }),
    input: text({ ja: '報告された入力トークン', en: 'Reported input tokens' }),
    output: text({ ja: '報告された出力トークン', en: 'Reported output tokens' }),
    unreported: text({ ja: '報告なし', en: 'Unreported' }),
    reset: text({ ja: '集計は毎日 00:00 UTC に切り替わります。', en: 'Usage resets at 00:00 UTC.' }),
  }

  const current = usage.data
  const format = new Intl.NumberFormat(locale)
  const formatTokens = (value: string | null) =>
    value === null ? copy.unreported : format.format(BigInt(value))

  return <Panel>
    <h2>{copy.heading}</h2>
    {usage.isPending && <LoadingState label={copy.loading} />}
    {usage.isError && <Notice tone="error">
      <p>{copy.loadError}</p>
      <Button variant="quiet" onClick={() => void usage.refetch()}>{copy.retry}</Button>
    </Notice>}
    {current && <>
      <p>{copy.help}</p>
      <p><time dateTime={current.utcDay}>{current.utcDay}</time> UTC</p>
      <dl>
        <div><dt>{copy.admitted}</dt><dd>{format.format(current.admitted)}</dd></div>
        <div><dt>{copy.failed}</dt><dd>{format.format(current.failed)}</dd></div>
        <div><dt>{copy.uncertain}</dt><dd>{format.format(current.uncertain)}</dd></div>
        <div><dt>{copy.input}</dt><dd>{formatTokens(current.inputTokens)}</dd></div>
        <div><dt>{copy.output}</dt><dd>{formatTokens(current.outputTokens)}</dd></div>
      </dl>
      <p>{copy.reset}</p>
      <form className="form-stack" onSubmit={(event) => {
        event.preventDefault()
        if (!draft || save.isPending) return
        const limit = draft.value === '' ? null : Number(draft.value)
        if (limit !== null && (!Number.isSafeInteger(limit) || limit < 0 || limit > 100000)) return
        save.mutate({ limit, expectedLimit: draft.expectedLimit })
      }}>
        <label htmlFor="ai-daily-call-limit">{copy.limit}</label>
        <input
          id="ai-daily-call-limit" type="number" min="0" max="100000" step="1"
          value={draft?.value ?? (current.limit === null ? '' : String(current.limit))}
          aria-describedby="ai-daily-call-limit-help" disabled={save.isPending}
          onChange={(event) => {
            save.reset()
            setDraft({ value: event.currentTarget.value, expectedLimit: current.limit })
          }}
        />
        <p id="ai-daily-call-limit-help">{copy.limitHelp}</p>
        <Button type="submit" busy={save.isPending} disabled={!draft || save.isPending}>{copy.save}</Button>
      </form>
      {save.isSuccess && <Notice tone="success">{copy.saved}</Notice>}
      {save.isError && <Notice tone="error">
        {save.error instanceof ApiError && save.error.code === 'CONFLICT' ? copy.conflict : copy.saveError}
      </Notice>}
    </>}
  </Panel>
}
