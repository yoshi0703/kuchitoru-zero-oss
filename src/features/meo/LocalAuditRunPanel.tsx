import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { apiRequest } from '../../shared/api/http'
import { useI18n } from '../../shared/i18n'
import { createIdempotencyKey } from '../../shared/lib/idempotency'
import { Button, Notice } from '../../shared/ui/ui'

type Receipt = { id: string; completedAt: string; revision: string; notificationRequested: boolean }
type RunState = {
  revision: string
  settingsVersion: string
  receipt: Receipt | null
  destinations: Array<{ id: string; host: string }>
}

export function LocalAuditRunPanel({ storeId, actorId, revision, settingsVersion }: {
  storeId: string; actorId: string; revision: string; settingsVersion: string
}) {
  const { locale, text } = useI18n()
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const [destination, setDestination] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const pending = useRef<{ destination: string; key: string } | null>(null)
  const path = `/meo-api/v1/stores/${encodeURIComponent(storeId)}/local-audit/runs`
  const queryKey = ['local-audit-run', actorId, storeId, revision, settingsVersion]
  const state = useQuery({
    queryKey, enabled: open, retry: false,
    queryFn: ({ signal }) => apiRequest<RunState>(path, { ownerAuth: true, signal }),
  })
  const record = useMutation({
    mutationFn: () => {
      if (pending.current?.destination !== destination) {
        pending.current = { destination, key: createIdempotencyKey() }
      }
      return apiRequest<Receipt>(path, {
        method: 'POST', ownerAuth: true, idempotencyKey: pending.current.key,
        body: { revision, settingsVersion, destinationId: destination || null, confirmed: Boolean(destination) && confirmed },
      })
    },
    onSuccess: (receipt) => client.setQueryData<RunState>(queryKey, (current) =>
      current ? { ...current, destinations: [], receipt } : current),
    onError: () => { void state.refetch() },
  })
  const stale = state.data && (state.data.revision !== revision || state.data.settingsVersion !== settingsVersion)
  const receipt = state.data?.receipt
  const recipientUnavailable = Boolean(destination && state.data && !state.data.destinations.some((item) => item.id === destination))
  return <section aria-label={text({ ja: '診断の記録', en: 'Audit record' })}>
    <h3>{text({ ja: '診断の記録', en: 'Audit record' })}</h3>
    {!open && <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
      {text({ ja: '記録を確認・作成', en: 'View or record this audit' })}
    </Button>}
    {open && state.isLoading && <p role="status">{text({ ja: '記録を確認しています。', en: 'Checking this audit record.' })}</p>}
    {open && state.isError && <Notice tone="error">
      {text({ ja: '診断の記録を読み込めませんでした。', en: 'Could not load the audit record.' })}
      <Button type="button" variant="secondary" onClick={() => void state.refetch()}>{text({ ja: '再読み込み', en: 'Reload record' })}</Button>
    </Notice>}
    {open && stale && <Notice tone="warning">
      {text({ ja: '診断の入力か店舗情報が更新されました。', en: 'The audit inputs or store settings have changed.' })}
      <Button type="button" variant="secondary" onClick={() => void client.invalidateQueries({ queryKey: ['local-seo-audit', storeId, actorId] })}>
        {text({ ja: '最新の入力を表示', en: 'Load current inputs' })}
      </Button>
    </Notice>}
    {open && !stale && receipt && <p role="status">
      {text({ ja: '診断の記録日時', en: 'Audit recorded' })} <time dateTime={receipt.completedAt}>{new Date(receipt.completedAt).toLocaleString(locale)}</time>
      {receipt.notificationRequested && <> · {text({ ja: '選択した通知先に配信を依頼しました。', en: 'Delivery to the selected recipient was requested.' })}</>}
    </p>}
    {open && state.data && !stale && !receipt && <form className="form-stack local-evidence-editor" onSubmit={(event) => {
      event.preventDefault()
      if (!record.isPending && !recipientUnavailable && (!destination || confirmed)) record.mutate()
    }}>
      <p>{text({
        ja: '保存済みの自社情報で診断を実行し、項目ごとの判定を記録します。測定できない項目は「不明」と記録します。',
        en: 'Run the audit against the saved first-party evidence and record each finding. Unmeasured checks are recorded as unknown.',
      })}</p>
      {state.data.destinations.length > 0 && <fieldset disabled={record.isPending}>
        <legend>{text({ ja: '完了通知', en: 'Completion notification' })}</legend>
        <label>{text({ ja: '通知先', en: 'Recipient' })}
          <select value={destination} onChange={(event) => { setDestination(event.target.value); setConfirmed(false); record.reset() }}>
            <option value="">{text({ ja: '送信しない', en: 'No notification' })}</option>
            {state.data.destinations.map((item) => <option key={item.id} value={item.id}>{item.host} · {item.id}</option>)}
          </select>
        </label>
        {destination && !recipientUnavailable && <label className="local-evidence-check"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
          {text({
            ja: '選んだ宛先に店舗ID、診断の記録ID、完了日時を含む通知を1件送ります。診断の内容は含まれません。',
            en: 'Send one notice containing the store ID, audit record ID, and completion time to this recipient. Findings stay in the workspace.',
          })}
        </label>}
      </fieldset>}
      {recipientUnavailable && <Notice tone="warning">
        {text({ ja: '選択した通知先は利用できなくなりました。', en: 'The selected recipient is no longer available.' })}
        <Button variant="secondary" type="button" onClick={() => { setDestination(''); setConfirmed(false); record.reset() }}>
          {text({ ja: '通知先を選び直す', en: 'Reset recipient choice' })}
        </Button>
      </Notice>}
      {record.isError && <Notice tone="error">{text({
        ja: '診断を記録できませんでした。入力と通知先を確認して、もう一度実行してください。',
        en: 'Could not record the audit. Check the inputs and recipient, then try again.',
      })}</Notice>}
      <Button type="submit" busy={record.isPending} disabled={record.isPending || recipientUnavailable || Boolean(destination && !confirmed)}>
        {text({ ja: '診断を実行して記録', en: 'Run and record audit' })}
      </Button>
    </form>}
  </section>
}
