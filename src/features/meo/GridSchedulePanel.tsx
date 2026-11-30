import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState, type FormEvent } from 'react'
import { ApiError } from '../../shared/api/http'
import { useI18n } from '../../shared/i18n'
import { createIdempotencyKey } from '../../shared/lib/idempotency'
import { Button, Notice } from '../../shared/ui/ui'
import {
  disableGridSchedule,
  enableGridSchedule,
  getGridSchedule,
  type GridPreview,
  type GridSchedule,
  type GridScheduleInput,
} from './local-evidence-api'
import './local-evidence.css'

const hours = 60 * 60 * 1_000

function getScheduleError(error: unknown, locale: 'ja' | 'en') {
  const code = error instanceof ApiError ? error.code : ''
  const messages: Record<string, [string, string]> = {
    GRID_QUOTE_CHANGED: ['料金または店舗情報が変更されました。再度プレビューしてください。', 'The tariff or store details changed. Refresh the preview.'],
    GRID_SCHEDULE_ALREADY_ENABLED: ['すでに定期計測が有効です。現在の設定を確認してください。', 'A schedule is already authorized. Check the current schedule.'],
    GRID_BUDGET_LIMIT: ['1回の費用が店舗の日次上限を超えます。', 'The cost per run exceeds the daily store cap.'],
    GRID_BUDGET_REQUIRED: ['店舗の日次予算を設定してください。', 'Set a daily budget for this store.'],
    INVALID_GRID_SCHEDULE: ['頻度、有効期限、上限回数を確認してください。', 'Check the frequency, expiry, and maximum runs.'],
  }
  return (messages[code] ?? ['定期計測の設定を更新できませんでした。', 'Could not update the schedule.'])[locale === 'ja' ? 0 : 1]
}

function ScheduleConsentForm({
  preview,
  onAuthorize,
  pending,
}: {
  preview: GridPreview & { tariff: NonNullable<GridPreview['tariff']> }
  onAuthorize: (input: GridScheduleInput, key: string) => void
  pending: boolean
}) {
  const { locale, text } = useI18n()
  const [frequency, setFrequency] = useState<GridScheduleInput['frequency'] | ''>('')
  const [expiry, setExpiry] = useState('')
  const [maxRuns, setMaxRuns] = useState('')
  const [authorized, setAuthorized] = useState(false)
  const [requestKey, setRequestKey] = useState(createIdempotencyKey)
  const [invalid, setInvalid] = useState(false)
  const count = Number(maxRuns)
  const validCount = Number.isInteger(count) && count >= 1 && count <= 30
  const money = new Intl.NumberFormat(locale, {
    style: 'currency', currency: 'USD', currencyDisplay: 'code', maximumFractionDigits: 6,
  })
  const change = () => {
    setAuthorized(false)
    setInvalid(false)
    setRequestKey(createIdempotencyKey())
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!authorized || !frequency || !validCount || pending) return
    const now = Date.now()
    const ends = Date.parse(expiry)
    const interval = frequency === 'daily' ? 24 : 168
    if (!Number.isFinite(ends) || ends <= now + interval * hours || ends > now + 2160 * hours) {
      setInvalid(true)
      return
    }
    onAuthorize({ frequency, expiresAt: new Date(ends).toISOString(), maxRuns: count, authorized: true }, requestKey)
  }

  return (
    <form onSubmit={submit}>
      <fieldset disabled={pending} className="meo-form-grid">
        <legend>{text({ ja: '定期計測の事前承認', en: 'Authorize recurring measurement' })}</legend>
        <label>
          {text({ ja: '計測頻度', en: 'Frequency' })}
          <select required value={frequency} onChange={(event) => {
            const next = event.target.value
            setFrequency(next === 'daily' || next === 'weekly' ? next : '')
            change()
          }}>
            <option value="">{text({ ja: '選択してください', en: 'Select frequency' })}</option>
            <option value="daily">{text({ ja: '24時間ごと', en: 'Every 24 hours' })}</option>
            <option value="weekly">{text({ ja: '7日ごと', en: 'Every 7 days' })}</option>
          </select>
        </label>
        <label>
          {text({ ja: '有効期限（現在の端末の時刻）', en: 'Expiry (your local time)' })}
          <input type="datetime-local" required value={expiry} onChange={(event) => { setExpiry(event.target.value); change() }} />
        </label>
        <label>
          {text({ ja: '上限回数', en: 'Maximum runs' })}
          <input type="number" min={1} max={30} step={1} required value={maxRuns} onChange={(event) => { setMaxRuns(event.target.value); change() }} />
        </label>
        <p>
          {text({ ja: '初回は承認から1周期後です。有効期限は初回より後、承認から90日以内に設定してください。', en: 'The first run is one interval after approval. Set expiry after the first run and within 90 days.' })}
        </p>
        <p>
          {text({ ja: '1回あたりの推定料金', en: 'Modeled cost per run' })} {money.format(preview.tariff.totalUsdMicros / 1_000_000)}
          {' · '}{preview.tariff.reference}
          {validCount ? <> · {text({ ja: '最大推定額', en: 'Maximum modeled cost' })} {money.format(preview.tariff.totalUsdMicros * count / 1_000_000)}</> : null}
        </p>
        <label className="consent-row">
          <input type="checkbox" required checked={authorized} onChange={(event) => setAuthorized(event.target.checked)} />
          {text({ ja: '表示した条件と料金で、店舗の DataForSEO 接続による有料の定期計測を事前に承認します。', en: 'I authorize recurring paid measurements on this store’s DataForSEO connection under the terms and tariff shown.' })}
        </label>
        <Button type="submit" busy={pending} disabled={!frequency || !expiry || !validCount || !authorized}>
          {text({ ja: '承認して定期計測を有効にする', en: 'Approve and enable recurrence' })}
        </Button>
      </fieldset>
      {invalid ? <Notice tone="error">{text({ ja: '初回より後、90日以内の期限を指定してください。', en: 'Set expiry after the first run and within 90 days.' })}</Notice> : null}
    </form>
  )
}

type SchedulePanelProps = { storeId: string } & (
  | { mode: 'manage' }
  | { mode: 'configure'; preview: GridPreview | undefined; dailyBudget: number | null }
)

export function GridSchedulePanel(props: SchedulePanelProps) {
  const { locale, text } = useI18n()
  const { storeId, mode } = props
  const preview = mode === 'configure' ? props.preview : undefined
  const dailyBudget = mode === 'configure' ? props.dailyBudget : null
  const heading = useId()
  const queryClient = useQueryClient()
  const queryKey = ['geo-grid-schedule', storeId]
  const schedule = useQuery({
    queryKey,
    queryFn: ({ signal }) => getGridSchedule(storeId, signal),
    retry: false,
    refetchInterval: 30_000,
  })
  const refresh = () => void queryClient.invalidateQueries({ queryKey })
  const enable = useMutation({
    mutationFn: ({ input, key }: { input: GridScheduleInput; key: string }) => {
      if (!preview?.quote) throw new Error('GRID_QUOTE_REQUIRED')
      return enableGridSchedule(storeId, preview.plan, preview.quote.quoteId, input, key)
    },
    onSuccess: (result) => { queryClient.setQueryData(queryKey, result); refresh() },
    onError: refresh,
  })
  const disable = useMutation({
    mutationFn: (id: string) => disableGridSchedule(storeId, id, createIdempotencyKey()),
    onSuccess: (result) => { queryClient.setQueryData(queryKey, result); refresh() },
  })
  const recorded = schedule.data
  const rolloutStopped = recorded?.stopReason === 'GRID_SCHEDULE_ROLLOUT_CHANGED'
  const canRevoke = recorded && (rolloutStopped || (recorded.status !== 'stopped' && recorded.status !== 'expired'))
  const cost = preview?.tariff
  const canAuthorize = Boolean(preview?.quote && cost && dailyBudget !== null
    && cost.totalUsdMicros <= dailyBudget
    && (!preview.blockedReason || ['GRID_DAILY_LIMIT', 'GRID_BUDGET_LIMIT'].includes(preview.blockedReason)))
  const states: Record<GridSchedule['status'], string> = {
    enabled: text({ ja: '有効', en: 'Enabled' }),
    stopped: text({ ja: '停止中', en: 'Stopped' }),
    expired: text({ ja: '期限切れ', en: 'Expired' }),
    limit_reached: text({ ja: '回数上限に到達', en: 'Run limit reached' }),
    no_more_occurrences: text({ ja: '期限内の予定なし', en: 'No more occurrences before expiry' }),
  }
  const formatDate = (value: string) => new Date(value).toLocaleString(locale)

  return (
    <section className={mode === 'manage' ? 'panel local-evidence-quote' : 'local-evidence-quote'} aria-labelledby={heading}>
      <h3 id={heading}>{text({ ja: '定期グリッド計測', en: 'Recurring grid measurement' })}</h3>
      {schedule.isPending ? <p role="status">{text({ ja: '設定を読み込み中', en: 'Loading schedule' })}</p> : null}
      {schedule.isError ? <Notice tone="error">
        {text({ ja: '定期計測を読み込めませんでした。', en: 'Could not load the schedule.' })}
        <Button type="button" variant="secondary" onClick={() => void schedule.refetch()}>{text({ ja: '再読込', en: 'Reload schedule' })}</Button>
      </Notice> : null}
      {recorded ? (
        <>
          <p>{states[recorded.status]} · {recorded.keyword} · {recorded.reservedRuns}/{recorded.maxRuns} {text({ ja: '回予約済み', en: 'runs reserved' })}</p>
          <p>{text({ ja: '有効期限', en: 'Expiry' })} {formatDate(recorded.expiresAt)}
            {recorded.nextOccurrenceAt ? <> · {text({ ja: '次回予定', en: 'Next occurrence' })} {formatDate(recorded.nextOccurrenceAt)}</> : null}
          </p>
          {recorded.stopReason === 'GRID_TARIFF_CHANGED' ? <Notice tone="warning">
            {text({ ja: '料金が変わったため停止しました。再開するには新たな承認が必要です。', en: 'The tariff changed. A new authorization is required to resume.' })}
          </Notice> : null}
          {rolloutStopped ? <Notice tone="warning">
            {text({ ja: '順位計測の公開状態が変わったため停止しました。公開再開後も自動では再開されません。', en: 'The Rank rollout changed. This authorization will stay stopped when Rank returns.' })}
          </Notice> : null}
          {canRevoke ? (
            <>
              <p>{text({ ja: '停止は以降の送信を止めます。承認処理済みの送信は完了する場合があります。', en: 'Disabling blocks new authorizations. Dispatches already authorized may finish.' })}</p>
              <Button type="button" variant="secondary" busy={disable.isPending} onClick={() => disable.mutate(recorded.id)}>
                {rolloutStopped
                  ? text({ ja: '定期計測の承認を取り消す', en: 'Revoke recurring authorization' })
                  : text({ ja: '定期計測を停止', en: 'Disable recurrence' })}
              </Button>
            </>
          ) : null}
        </>
      ) : schedule.isSuccess ? <p>{text({ ja: '無効', en: 'Off' })}</p> : null}
      {mode === 'configure' && schedule.isSuccess && !canRevoke ? (
        canAuthorize && preview?.quote && cost ? (
          <ScheduleConsentForm key={preview.quote.quoteId} preview={{ ...preview, tariff: cost }} pending={enable.isPending}
            onAuthorize={(input, key) => enable.mutate({ input, key })} />
        ) : (
          <p>{text({ ja: '承認するには日次予算を設定し、計測料金をプレビューしてください。', en: 'Set a daily budget and preview an eligible quote to authorize recurring runs.' })}</p>
        )
      ) : null}
      {enable.isError || disable.isError ? <Notice tone="error">{getScheduleError(enable.error ?? disable.error, locale)}</Notice> : null}
    </section>
  )
}
