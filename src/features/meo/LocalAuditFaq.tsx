import { useI18n } from '../../shared/i18n'
import type { FaqComparison, FaqEvidence } from './local-evidence-api'

export function FaqAuditFields({ initial }: { initial: FaqEvidence | null | undefined }) {
  const { text } = useI18n()

  return (
    <fieldset>
      <legend>{text({ ja: 'FAQ の根拠（任意）', en: 'FAQ evidence (optional)' })}</legend>
      <p>{text({
        ja: '店舗に登録した自社サイトの同じページから、表示されている質問・回答を1組と、そのページの FAQPage JSON-LD を入力してください。保存時の申告は FAQ にも適用されます。',
        en: 'Enter one visible question and answer from a page on the store’s registered website. Include that same page’s FAQPage markup in the JSON-LD field. The audit attestation also covers these inputs.',
      })}</p>
      <label>{text({ ja: 'FAQ のページ URL', en: 'FAQ page URL' })}
        <input type="url" name="faqSourceUrl" maxLength={1024} defaultValue={initial?.sourceUrl} />
      </label>
      <label>{text({ ja: 'ページに表示されている質問', en: 'Visible question' })}
        <input name="faqQuestion" maxLength={300} defaultValue={initial?.question} />
      </label>
      <label>{text({ ja: 'ページに表示されている回答', en: 'Visible answer' })}
        <textarea name="faqAnswer" rows={3} maxLength={2000} defaultValue={initial?.answer} />
      </label>
    </fieldset>
  )
}

export function FaqAuditFinding({ comparison }: { comparison: FaqComparison | undefined }) {
  const { locale, text } = useI18n()
  const labels = {
    match: text({ ja: '一致', en: 'Matches' }),
    differs: text({ ja: '表記に差があります', en: 'Different values' }),
    unknown: text({ ja: '不明', en: 'Unknown' }),
  }

  return (
    <div>
      <h3>{text({ ja: 'FAQ 本文と JSON-LD の比較', en: 'FAQ page text and JSON-LD' })} · {labels[comparison?.status ?? 'unknown']}</h3>
      {comparison && comparison.status !== 'unknown' ? (
        <p>{text({ ja: '所有者申告のページ', en: 'Owner-attested page' })} · {comparison.provenance.source} · <time dateTime={comparison.provenance.timestamp}>
          {new Date(comparison.provenance.timestamp).toLocaleString(locale)}
        </time></p>
      ) : null}
    </div>
  )
}
