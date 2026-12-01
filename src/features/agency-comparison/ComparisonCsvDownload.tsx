import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../../shared/i18n'
import { createCsv } from '../../shared/lib/csv'
import { downloadTextFile } from '../../shared/lib/download-text-file'
import { Button, Notice } from '../../shared/ui/ui'
import { getAgencyComparison } from './agency-comparison-api'

export function ComparisonCsvDownload({ group, after }: { group: string | null; after: string | null }) {
  const { text } = useI18n()
  const request = useRef<AbortController | null>(null)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState<'empty' | 'failed' | null>(null)

  useEffect(() => () => request.current?.abort(), [])

  async function download() {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setExporting(true)
    setError(null)

    try {
      // Check current store access and consent with the same RPC as the comparison page.
      const page = await getAgencyComparison(group, after, controller.signal)
      if (controller.signal.aborted) return
      if (!page.items.length) {
        setError('empty')
        return
      }

      const retrievedAt = new Date().toISOString()
      const csv = createCsv([
        ['retrieved_at_utc', 'group_id', 'store_id', 'store_name', 'consented_responses', 'rated_responses', 'average_rating_out_of_5'],
        ...page.items.map((store) => [
          retrievedAt, group, store.id, store.name, store.feedbackCount, store.ratedCount, store.averageRating,
        ]),
      ])
      downloadTextFile(csv, 'kuchitoru-store-comparison.csv', 'text/csv;charset=utf-8')
    } catch {
      if (!controller.signal.aborted) setError('failed')
    } finally {
      request.current = null
      if (!controller.signal.aborted) setExporting(false)
    }
  }

  return (
    <div>
      <Button type="button" variant="secondary" busy={exporting} onClick={() => void download()}>
        {text({ ja: 'このページの集計CSVをダウンロード', en: 'Download this page’s metrics as CSV' })}
      </Button>
      {error && (
        <Notice tone="error">{error === 'empty'
          ? text({ ja: 'このページに書き出せる店舗がありません。', en: 'There are no stores to export on this page.' })
          : text({ ja: 'CSVを作成できませんでした。アクセス権と接続を確認してください。', en: 'Could not create the CSV. Check your access and connection.' })}
        </Notice>
      )}
    </div>
  )
}
