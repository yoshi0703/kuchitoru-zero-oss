import { useState } from 'react'
import { Link, useLocation } from 'react-router'
import { useI18n } from '../../shared/i18n'
import { copyText } from '../../shared/lib/clipboard'
import { Button, Notice } from '../../shared/ui/ui'
import { withdrawSurveySharing } from './public-interview-api'

export type ConsentChoice = { version: 1; allow: true; questionId?: string; reviewParticipation?: true }

export function SurveySharingChoice({ choice, onChange, answers, disabled }: {
  choice: ConsentChoice | null
  onChange: (choice: ConsentChoice | null) => void
  answers: { id: string; label: string; value: string }[]
  disabled: boolean
}) {
  const { text } = useI18n()
  const selected = answers.find(({ id }) => id === choice?.questionId)
  return <fieldset disabled={disabled}>
    <legend>{text({ ja: '回答の共有（任意）', en: 'Share feedback (optional)' })}</legend>
    <label>
      <input type="checkbox" checked={choice !== null} onChange={(event) => onChange(event.target.checked ? { version: 1, allow: true } : null)} />{' '}
      {text({
        ja: '店舗が許可した開発者API利用者に、評価と選んだ回答を共有してもよい',
        en: 'Share my rating and any answer I select with the location’s authorized Developer API users',
      })}
    </label>
    {choice && <>
      <p className="field-help">{text({
        ja: '自分の体験について自分で書いた回答だけ選んでください。氏名、連絡先、他サイトからの引用は共有しないでください。送信後に共有を停止できます。',
        en: 'Select only your own words about this visit. Keep names, contact details and quotations from other sites private. You can stop sharing after submitting.',
      })}</p>
      <label>{text({ ja: '共有する自由記入の回答', en: 'Written answer to share' })}
        <select value={selected?.id ?? ''} onChange={(event) => onChange({
          version: 1, allow: true, ...(event.target.value && { questionId: event.target.value }),
        })}>
          <option value="">{text({ ja: '自由記入の回答を共有しない', en: 'Keep written answers private' })}</option>
          {answers.map(({ id, label }) => <option value={id} key={id}>{label}</option>)}
        </select>
      </label>
      {selected && <>
        <p className="field-help">{selected.value}</p>
        <label><input type="checkbox" checked={choice?.reviewParticipation === true} onChange={(event) => onChange({
          version: 1, allow: true, questionId: selected.id, ...(event.target.checked && { reviewParticipation: true }),
        })} />{' '}
          {text({ ja: '選んだ回答を一字一句変えずに、非公開の口コミ下書きに使うことを許可する', en: 'I agree to participate in a private review draft using the selected answer verbatim' })}
        </label>
      </>}
    </>}
  </fieldset>
}

export function SurveySharingReceipt({ receipt }: { receipt: string }) {
  const { text } = useI18n()
  const [copied, setCopied] = useState(false)
  const path = `/survey-sharing#${receipt}`
  return <section className="interview-privacy">
    <p>{text({ ja: '共有を停止するため、このリンクを保存してください。', en: 'Save this link to stop sharing your feedback later.' })}</p>
    <Link to={path}>{text({ ja: '回答の共有設定', en: 'Feedback sharing settings' })}</Link>{' '}
    <Button variant="quiet" type="button" onClick={() => void copyText(new URL(path, window.location.origin).href).then(setCopied)}>
      {copied ? text({ ja: 'コピー済み', en: 'Link copied' }) : text({ ja: 'リンクをコピー', en: 'Copy sharing link' })}
    </Button>
  </section>
}

export function SurveySharingPage() {
  const { text } = useI18n()
  const receipt = useLocation().hash.slice(1)
  const [status, setStatus] = useState<'idle' | 'working' | 'withdrawn' | 'invalid' | 'failed'>('idle')
  const valid = /^[a-f0-9]{64}$/.test(receipt)

  async function withdraw() {
    setStatus('working')
    try {
      setStatus(await withdrawSurveySharing(receipt) ? 'withdrawn' : 'invalid')
    } catch {
      setStatus('failed')
    }
  }

  return <main className="interview-centered">
    <h1>{text({ ja: '回答の共有設定', en: 'Feedback sharing settings' })}</h1>
    {status === 'withdrawn' ? <Notice tone="success">{text({ ja: '開発者APIへの回答の共有を停止しました。', en: 'Sharing your feedback through the Developer API has stopped.' })}</Notice>
      : !valid || status === 'invalid' ? <Notice tone="error">{text({ ja: '有効な共有設定リンクを開いてください。', en: 'Open a valid feedback sharing link.' })}</Notice>
      : <>
        <p>{text({ ja: 'この回答を今後の開発者APIの取得や下書きに使用しないようにします。', en: 'Withdraw this feedback from future Developer API reads and drafts.' })}</p>
        {status === 'failed' && <Notice tone="error">{text({ ja: '共有を停止できませんでした。もう一度お試しください。', en: 'Could not stop sharing. Try again.' })}</Notice>}
        <Button type="button" busy={status === 'working'} onClick={() => void withdraw()}>{text({ ja: '共有を停止', en: 'Stop sharing' })}</Button>
      </>}
  </main>
}
