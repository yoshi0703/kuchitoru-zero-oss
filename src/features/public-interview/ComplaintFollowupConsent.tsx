import { useState } from 'react'
import type { Locale } from '../../shared/i18n'
import type { ComplaintConsentChoice } from './public-interview-api'

const copy = {
  en: {
    title: 'Internal store improvement (optional)',
    purpose: 'If you opt in, store managers can categorize one answer and assign a team member to address the issue internally.',
    choose: 'Answer for internal improvement',
    empty: 'Select a written answer',
    confirm: 'I agree to this answer being used for internal store improvement',
    guidance: 'Choose your own words about this visit. Leave out names, contact details and quotes from other sites. You can withdraw permission after submitting.',
  },
  ja: {
    title: '店舗内での改善への利用（任意）',
    purpose: '同意すると、店舗責任者は選んだ回答を内容別に分類し、店舗内で改善に取り組む担当者を割り当てられます。',
    choose: '店舗改善に使う自由記入の回答',
    empty: '回答を選ぶ',
    confirm: '選んだ回答を店舗内での改善に使うことに同意します',
    guidance: '今回のご来店についてご自身で書いた回答を選んでください。氏名や連絡先、他サイトからの引用は含めないでください。送信後に同意を取り消せます。',
  },
}

export function ComplaintFollowupConsent({ answers, choice, disabled, locale, onChange }: {
  answers: { id: string; label: string; value: string }[]
  choice: ComplaintConsentChoice | null
  disabled: boolean
  locale: Locale
  onChange: (choice: ComplaintConsentChoice | null) => void
}) {
  const [selectedId, setSelectedId] = useState(choice?.questionId ?? '')
  const selected = answers.find(({ id }) => id === selectedId)
  const labels = copy[locale]
  if (answers.length === 0) return null

  return <fieldset disabled={disabled}>
    <legend>{labels.title}</legend>
    <p className="field-help">{labels.purpose}</p>
    <label>{labels.choose}
      <select value={selected?.id ?? ''} onChange={(event) => {
        setSelectedId(event.target.value)
        onChange(null)
      }}>
        <option value="">{labels.empty}</option>
        {answers.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
    {selected && <>
      <p className="field-help">{selected.value}</p>
      <p className="field-help">{labels.guidance}</p>
      <label>
        <input type="checkbox" checked={choice?.questionId === selected.id} onChange={(event) => {
          onChange(event.target.checked ? { version: 1, allow: true, questionId: selected.id } : null)
        }} />{' '}{labels.confirm}
      </label>
    </>}
  </fieldset>
}
