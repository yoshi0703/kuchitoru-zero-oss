import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { ApiError } from '../../shared/api/http'
import { useI18n, type Locale } from '../../shared/i18n'
import { createIdempotencyKey } from '../../shared/lib/idempotency'
import { Button, Notice, Panel } from '../../shared/ui/ui'
import { enqueueGrid, geoGridCsv, getGrid, getGridBudget, listGrids, previewGrid, saveGridBudget, type GridPoint, type GridRunDetail } from './local-evidence-api'
import { GridSchedulePanel } from './GridSchedulePanel'
import './local-evidence.css'

const reasons: Record<string, [string, string]> = {
  GRID_OWNER_REQUIRED: ['店舗の所有者が計測を開始できます。', 'The store owner can start a run.'],
  GRID_WORKER_DISABLED: ['計測ワーカーが無効です。', 'The measurement worker is disabled.'],
  GRID_TARGET_REQUIRED: ['店舗設定に Google Place ID を登録してください。', 'Add the Google Place ID in store settings.'],
  GRID_TARIFF_UNAVAILABLE: ['運用者の料金設定が必要です。', 'An operator tariff is required.'],
  GRID_QUOTE_CHANGED: ['店舗情報または料金が変わりました。プレビューを更新してください。', 'The store details or tariff changed. Refresh the preview.'],
  GRID_ALREADY_RUNNING: ['この店舗の計測は処理中です。', 'A run is in progress for this store.'],
  GRID_BUDGET_REQUIRED: ['店舗の日次予算を設定してください。', 'Set a daily budget for this store.'],
  GRID_BUDGET_LIMIT: ['この計測は店舗の日次予算を超えます。', 'This run would exceed the store’s daily budget.'],
  GRID_BUDGET_BELOW_RESERVED: ['本日の予約済み金額以上を設定してください。', 'Set a cap at least as high as today’s reservations.'],
  INVALID_GRID_BUDGET: ['0 米ドルより大きく 490 米ドル以下の金額を入力してください。', 'Enter a USD amount greater than zero and at most 490.'],
  INVALID_GRID_COMPETITOR: ['自店とは異なる有効な競合店の Place ID を入力してください。', 'Enter a valid competitor Place ID different from the target.'],
  GRID_DAILY_LIMIT: ['本日のグリッド上限に達しました。', 'The daily grid point limit has been reached.'],
  DATAFORSEO_CONNECTION_REQUIRED: ['DataForSEO を接続してください。', 'Connect DataForSEO first.'],
  FEATURE_EXECUTION_MODE_MISMATCH: ['自動計測が無効です。', 'Automatic measurement is disabled.'],
  INVALID_GRID_COORDINATES: ['全地点が計測範囲内に収まる中心座標を指定してください。', 'Choose a center that keeps every point inside the supported area.'],
}

const msg = (locale: Locale, ja: string, en: string) => locale === 'ja' ? ja : en
const stamp = (value: string, locale: Locale) => new Date(value).toLocaleString(locale)
const usd = (micros: number, locale: Locale) => new Intl.NumberFormat(locale, {
  style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6,
  currencyDisplay: 'code',
}).format(micros / 1_000_000)

function pointLabel(point: GridPoint, locale: Locale) {
  if (point.position !== null) return msg(locale, `${point.position}位`, `Rank ${point.position}`)
  if (point.observedAt) return msg(locale, '結果内に未確認', 'Not observed')
  if (point.status === 'attention_required') return msg(locale, '送信結果不明', 'Submission unknown')
  if (point.status === 'failed' || point.status === 'dead_letter') return msg(locale, '計測不可', 'Unavailable')
  return msg(locale, '待機中', 'Pending')
}

function exportCsv(run: GridRunDetail) {
  const url = URL.createObjectURL(new Blob(['\uFEFF', geoGridCsv(run)], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `geo-grid-${run.id}.csv`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1_000)
}

function GridMap({ run, locale }: { run: GridRunDetail; locale: Locale }) {
  const [selected, setSelected] = useState<number | null>(null)
  const point = run.points[selected ?? Math.floor(run.points.length / 2)]
  return (
    <div className="local-evidence-map">
      <div>
        <p>{msg(locale, '北 ↑ · 計測地点図', 'North ↑ · Measurement map')}</p>
        <div className="local-evidence-map__grid" role="group" aria-label={msg(locale, 'グリッド計測地点', 'Grid measurement points')}
          style={{ gridTemplateColumns: `repeat(${run.spec.size}, minmax(0, 1fr))` }}>
          {run.points.map((item, index) => (
            <button key={`${item.row}-${item.column}`} type="button" onClick={() => setSelected(index)}
              aria-label={`${item.row + 1}, ${item.column + 1} · ${pointLabel(item, locale)}`}
              aria-pressed={item === point} data-observed={Boolean(item.observedAt)} data-ranked={item.position !== null}>
              {item.position ?? (item.observedAt ? '∅' : '—')}
            </button>
          ))}
        </div>
        <small>{msg(locale, '∅ 結果内に未確認 · — 計測値なし', '∅ Not observed · — No measurement')}</small>
      </div>
      {point ? (
        <div aria-live="polite">
          <strong>{pointLabel(point, locale)}</strong>
          <p>{point.latitude.toFixed(7)}, {point.longitude.toFixed(7)}</p>
          <dl>
            <dt>{msg(locale, '収集時刻', 'Collected at')}</dt><dd>{point.observedAt ? stamp(point.observedAt, locale) : '—'}</dd>
            <dt>{msg(locale, '証跡 · タスク ID', 'Evidence · task ID')}</dt><dd>{point.providerTaskId ?? '—'}</dd>
            <dt>{msg(locale, '取得した自然検索結果数', 'Organic results returned')}</dt><dd>{point.organicResults ?? '—'}</dd>
            {run.spec.competitorPlaceId ? <>
              <dt>{msg(locale, '競合の順位', 'Competitor rank')}</dt>
              <dd>{point.competitorPosition ?? (point.observedAt ? msg(locale, '結果内に未確認', 'Not observed') : '—')}</dd>
            </> : null}
            {run.previousRun ? <>
              <dt>{msg(locale, '前回の計測', 'Previous observation')}</dt>
              <dd>{point.previousObservedAt ? `${point.previousPosition ?? msg(locale, '結果内に未確認', 'Not observed')} · ${stamp(point.previousObservedAt, locale)}` : '—'}</dd>
              <dt>{msg(locale, '前回の証跡 · タスク ID', 'Previous evidence · task ID')}</dt><dd>{point.previousProviderTaskId ?? '—'}</dd>
              <dt>{msg(locale, '順位変動（＋は改善）', 'Rank change (+ means improved)')}</dt>
              <dd>{point.change === null ? '—' : point.change > 0 ? `+${point.change}` : point.change}</dd>
              {run.spec.competitorPlaceId ? <>
                <dt>{msg(locale, '前回の競合順位', 'Previous competitor rank')}</dt>
                <dd>{point.previousCompetitorPosition ?? (point.previousObservedAt ? msg(locale, '結果内に未確認', 'Not observed') : '—')}</dd>
                <dt>{msg(locale, '競合の順位変動', 'Competitor rank change')}</dt>
                <dd>{typeof point.competitorChange !== 'number' ? '—' : point.competitorChange > 0 ? `+${point.competitorChange}` : point.competitorChange}</dd>
              </> : null}
            </> : null}
            {point.errorCode ? <><dt>{msg(locale, '処理状態', 'Job detail')}</dt><dd>{point.errorCode}</dd></> : null}
          </dl>
        </div>
      ) : null}
    </div>
  )
}

export function GeoGridPanel({ storeId }: { storeId: string }) {
  const { locale } = useI18n()
  const t = (ja: string, en: string) => msg(locale, ja, en)
  const queryClient = useQueryClient()
  const [selectedRun, setSelectedRun] = useState('')
  const runsKey = ['geo-grid-runs', storeId]
  const budgetKey = ['geo-grid-budget', storeId]
  const budget = useQuery({
    queryKey: budgetKey,
    queryFn: ({ signal }) => getGridBudget(storeId, signal),
    retry: false,
  })
  const runs = useQuery({
    queryKey: runsKey,
    queryFn: ({ signal }) => listGrids(storeId, signal),
    refetchInterval: (query) => query.state.data?.some((run) => run.pendingCount > 0 && Date.parse(run.expiresAt) > Date.now()) ? 10_000 : false,
    retry: false,
  })
  const runId = selectedRun || runs.data?.[0]?.id || ''
  const detail = useQuery({
    queryKey: ['geo-grid-run', storeId, runId],
    queryFn: ({ signal }) => getGrid(storeId, runId, signal),
    enabled: Boolean(runId),
    refetchInterval: (query) => {
      const run = query.state.data
      return run && run.pendingCount > 0 && Date.parse(run.expiresAt) > Date.now() ? 10_000 : false
    },
    retry: false,
  })
  const preview = useMutation({
    mutationFn: async (form: FormData) => ({
      idempotencyKey: createIdempotencyKey(),
      result: await previewGrid(storeId, {
        keyword: String(form.get('keyword') ?? ''),
        size: Number(form.get('size')),
        spacingM: Number(form.get('spacingM')),
        latitude: Number(form.get('latitude')),
        longitude: Number(form.get('longitude')),
        competitorPlaceId: String(form.get('competitorPlaceId') ?? ''),
      }),
    }),
  })
  const enqueue = useMutation({
    mutationFn: ({ result, idempotencyKey }: NonNullable<typeof preview.data>) => {
      if (!result.quote || result.blockedReason) throw new Error('GRID_QUOTE_REQUIRED')
      const { keyword, size, spacingM, latitude, longitude, competitorPlaceId } = result.plan
      return enqueueGrid(storeId, { keyword, size, spacingM, latitude, longitude, ...(competitorPlaceId ? { competitorPlaceId } : {}) }, result.quote.quoteId, idempotencyKey)
    },
    onSuccess: ({ runId }) => {
      setSelectedRun(runId)
      void queryClient.invalidateQueries({ queryKey: runsKey })
      void queryClient.invalidateQueries({ queryKey: budgetKey })
    },
  })
  const setBudget = useMutation({
    mutationFn: (amount: string) => saveGridBudget(storeId, amount),
    onSuccess: (updatedBudget) => {
      queryClient.setQueryData(budgetKey, updatedBudget)
      preview.reset()
      enqueue.reset()
    },
  })
  const requestPreview = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    enqueue.reset()
    preview.mutate(new FormData(event.currentTarget))
  }
  const reasonText = (code: string) => reasons[code]?.[locale === 'ja' ? 0 : 1]
  const errorText = (error: unknown) => (error instanceof ApiError ? reasonText(error.code) : undefined)
    ?? t('処理を完了できませんでした。', 'Could not complete the request.')
  const quote = preview.data?.result
  return (
    <Panel>
      <h2>{t('検索順位のジオグリッド', 'Geo-grid rank tracking')}</h2>
      <p>{t('Google マップの自然検索順位を店舗の DataForSEO 接続で計測します。', 'Measure organic Google Maps ranks using the store’s DataForSEO connection.')}</p>
      {budget.data ? <div className="local-evidence-quote">
        <p>{t('店舗の日次上限', 'Daily store cap')} {budget.data.dailyUsdMicros === null ? '—' : usd(budget.data.dailyUsdMicros, locale)}
          {' · '}{t('本日の予約', 'Reserved today')} {usd(budget.data.reservedUsdMicros, locale)}
          {' · '}{budget.data.reservedPoints}/{budget.data.dailyPointLimit} {t('地点（日本時間）', 'points (Tokyo time)')}</p>
        {budget.data.canSet ? <form onSubmit={(event) => {
          event.preventDefault()
          setBudget.mutate(String(new FormData(event.currentTarget).get('dailyUsd') ?? ''))
        }}>
          <label>{t('日次予算（米ドル）', 'Daily budget (USD)')}
            <input key={budget.data.dailyUsdMicros ?? 'unset'} name="dailyUsd" type="number" min="0.000001" step="0.000001" max="490" required
              defaultValue={budget.data.dailyUsdMicros === null ? '' : budget.data.dailyUsdMicros / 1_000_000} />
          </label>
          <Button type="submit" variant="secondary" busy={setBudget.isPending} disabled={preview.isPending || enqueue.isPending}>
            {t('予算を保存', 'Save budget')}
          </Button>
          {setBudget.isError ? <Notice tone="error">{errorText(setBudget.error)}</Notice> : null}
        </form> : null}
      </div> : null}
      {budget.isError ? <Notice tone="error">{t('予算を読み込めませんでした。', 'Could not load the budget.')} <Button type="button" variant="secondary" onClick={() => void budget.refetch()}>{t('再読込', 'Reload')}</Button></Notice> : null}
      <form onSubmit={requestPreview} onChange={() => { preview.reset(); enqueue.reset() }}>
        <fieldset disabled={preview.isPending || enqueue.isPending} className="meo-form-grid">
          <label>{t('検索キーワード', 'Search keyword')}<input name="keyword" required maxLength={120} /></label>
          <label>{t('中心の緯度', 'Center latitude')}<input name="latitude" type="number" required min="-85" max="85" step="any" /></label>
          <label>{t('中心の経度', 'Center longitude')}<input name="longitude" type="number" required min="-180" max="180" step="any" /></label>
          <label>{t('グリッドの大きさ', 'Grid size')}<select name="size" defaultValue="3"><option value="3">3 × 3</option><option value="5">5 × 5</option><option value="7">7 × 7</option></select></label>
          <label>{t('地点間の距離（m）', 'Point spacing (m)')}<input name="spacingM" type="number" required min="100" max="2000" defaultValue="500" /></label>
          <label>{t('競合店の Place ID（任意）', 'Competitor Place ID (optional)')}<input name="competitorPlaceId" maxLength={255} /></label>
          <Button type="submit" busy={preview.isPending} disabled={setBudget.isPending}>{t('地点数と料金を確認', 'Preview task count and cost')}</Button>
        </fieldset>
      </form>
      {preview.isError ? <Notice tone="error">{errorText(preview.error)}</Notice> : null}
      {quote ? (
        <div className="local-evidence-quote">
          <strong>{t(`${quote.taskCount} タスク`, `${quote.taskCount} tasks`)}</strong>
          {quote.tariff ? <p>{t('推定料金', 'Modeled cost')} {usd(quote.tariff.totalUsdMicros, locale)} · {usd(quote.tariff.usdMicros, locale)} / {t('地点', 'point')} · {t('運用者設定', 'Operator tariff')} ({quote.tariff.reference})</p>
            : <p>{t('推定料金は不明', 'Modeled cost unknown')}</p>}
          {quote.blockedReason ? <Notice tone="warning">{reasonText(quote.blockedReason)}</Notice> : null}
          <Button type="button" busy={enqueue.isPending} disabled={!quote.quote || Boolean(quote.blockedReason) || enqueue.isSuccess || setBudget.isPending}
            onClick={() => preview.data && enqueue.mutate(preview.data)}>
            {t('料金を確認して計測を予約', 'Accept estimate and queue run')}
          </Button>
        </div>
      ) : null}
      {budget.data?.canSet ? (
        <GridSchedulePanel
          key={storeId}
          mode="configure"
          storeId={storeId}
          preview={quote}
          dailyBudget={budget.data.dailyUsdMicros}
        />
      ) : null}
      {enqueue.isSuccess ? <Notice tone="success">{t('計測をキューに登録しました。', 'Grid run queued.')}</Notice> : null}
      {enqueue.isError ? <Notice tone="error">{errorText(enqueue.error)}</Notice> : null}
      {runs.isError || detail.isError ? <Notice tone="error">{t('計測結果を読み込めませんでした。', 'Could not load grid runs.')} <Button variant="secondary" type="button" onClick={() => { void runs.refetch(); if (runId) void detail.refetch() }}>{t('再読込', 'Reload')}</Button></Notice> : null}
      {runs.data?.length ? (
        <label className="local-evidence-history">{t('過去の計測', 'Run history')}
          <select value={runId} onChange={(event) => setSelectedRun(event.target.value)}>
            {!runs.data.some((run) => run.id === runId) ? <option value={runId}>{t('最新の計測', 'New run')}</option> : null}
            {runs.data.map((run) => <option key={run.id} value={run.id}>{stamp(run.createdAt, locale)} · {run.spec.keyword} · {run.spec.size} × {run.spec.size}</option>)}
          </select>
        </label>
      ) : null}
      {detail.data ? <>
        <p>{t('出典', 'Source')} DataForSEO / Google Maps · {t('自然検索', 'organic results')} · {t('最大深度', 'max depth')} {detail.data.spec.depth} · {detail.data.observedCount}/{detail.data.pointCount} {t('地点を収集', 'points collected')}</p>
        <p>{t('対象 Place ID', 'Target Place ID')} {detail.data.targetPlaceId}</p>
        {detail.data.spec.competitorPlaceId ? <p>{t('競合店の Place ID', 'Competitor Place ID')} {detail.data.spec.competitorPlaceId}</p> : null}
        <p>{detail.data.previousRun ? `${t('比較元の計測', 'Compared with run from')} ${stamp(detail.data.previousRun.createdAt, locale)}` : t('同じ設定で結果を収集した過去の計測がありません。', 'No earlier observed run with the same measurement settings.')}</p>
        <GridMap key={detail.data.id} run={detail.data} locale={locale} />
        <Button type="button" variant="secondary" onClick={() => detail.data && exportCsv(detail.data)}>{t('証跡付き CSV を出力', 'Export CSV with evidence')}</Button>
      </> : null}
    </Panel>
  )
}
