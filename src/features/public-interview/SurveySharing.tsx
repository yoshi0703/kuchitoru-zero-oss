import { useState } from 'react'
import { Link, useLocation } from 'react-router'
import { useI18n } from '../../shared/i18n'
import { copyText } from '../../shared/lib/clipboard'
import { Button, Notice } from '../../shared/ui/ui'
import { surveySharingPaths, withdrawSurveySharing, type ConsentChoice, type FeedbackWebhookDisclosure, type SurveySharingPurpose } from './public-interview-api'

const webhookWithdrawalTiming = {
  ja: '取り消し前に送信の許可が確認された通知は、取り消し後に届くことがあります。すでに届いた通知は取り消せません。',
  en: 'A notice already cleared for delivery may still arrive after you withdraw. Notices already delivered cannot be recalled.',
} as const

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

export function FeedbackWebhookChoice({ disclosure, checked, disabled, onChange }: {
  disclosure: FeedbackWebhookDisclosure
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
}) {
  const { text } = useI18n()
  return <fieldset disabled={disabled}>
    <legend>{text({ ja: 'アンケートの受信通知（任意）', en: 'Survey submission notification (optional)' })}</legend>
    <p>{text({ ja: '店舗', en: 'Store' })} — {disclosure.storeName}</p>
    <p>{text({ ja: '通知先', en: 'Destination' })} — {disclosure.recipientLabel} ({disclosure.recipientHost})</p>
    <p className="field-help">{text({ ja: '通知先の参照番号', en: 'Destination reference' })} — {disclosure.id}</p>
    <p>{text({ ja: 'この店舗にアンケートが届いたことを、上記の通知先に知らせるための通知です。', en: 'This notice tells the recipient that the store received a survey submission.' })}</p>
    <p className="field-help">{text({
      ja: '通知には識別番号と日時などが含まれます。回答内容や評価は送信されません。同意は送信後に取り消せます。',
      en: 'The notice includes identifiers and a timestamp. It contains no answers or ratings. You can withdraw after submitting.',
    })} {text({ ja: '説明の版', en: 'Disclosure version' })} {disclosure.version}</p>
    <p className="field-help">{text(webhookWithdrawalTiming)}</p>
    <label><input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />{' '}
      {text({ ja: '上記の通知先への受信通知に同意する', en: 'I agree to notify the destination listed above' })}
    </label>
  </fieldset>
}

const withdrawalCopy = {
  feedback: {
    title: { ja: '回答の共有設定', en: 'Feedback sharing settings' },
    receipt: { ja: '共有を停止するため、このリンクを保存してください。', en: 'Save this link to stop sharing your feedback later.' },
    scope: { ja: 'この回答を今後の開発者APIの取得や下書きに使用しないようにします。', en: 'Withdraw this feedback from future Developer API reads and drafts.' },
    success: { ja: '開発者APIへの回答の共有を停止しました。', en: 'Sharing your feedback through the Developer API has stopped.' },
    action: { ja: '共有を停止', en: 'Stop sharing' },
    invalid: { ja: '有効な共有設定リンクを開いてください。', en: 'Open a valid feedback sharing link.' },
    failed: { ja: '共有を停止できませんでした。もう一度お試しください。', en: 'Could not stop sharing. Try again.' },
  },
  webhook: {
    title: { ja: '受信通知の設定', en: 'Survey notification settings' },
    receipt: { ja: '通知への同意を取り消すときのために、このリンクを保存してください。', en: 'Save this link to withdraw notification consent later.' },
    scope: { ja: 'この回答について、今後の通知を停止します。', en: 'Stop unsent notices about this submission.' },
    success: { ja: '受信通知への同意を取り消しました。', en: 'Notification consent was withdrawn.' },
    action: { ja: '通知への同意を取り消す', en: 'Withdraw notification consent' },
    invalid: { ja: '有効な受信通知の設定リンクを開いてください。', en: 'Open a valid survey notification settings link.' },
    failed: { ja: '同意を取り消せませんでした。もう一度お試しください。', en: 'Could not withdraw consent. Try again.' },
  },
  complaint: {
    title: { ja: '店舗改善への回答利用を停止する', en: 'Withdraw consent for store improvement' },
    receipt: { ja: '店舗改善への利用を取り消すときのために、このリンクを保存してください。', en: 'Save this link to withdraw permission for internal store improvement.' },
    scope: { ja: '店舗内での回答の分類と担当者の割り当てを停止します。', en: 'Stop internal classification and assignment for this answer.' },
    success: { ja: '店舗改善への回答利用を停止しました。', en: 'Consent for internal store improvement was withdrawn.' },
    action: { ja: '店舗改善への回答利用を停止', en: 'Withdraw store improvement consent' },
    invalid: { ja: '有効な店舗改善への利用停止リンクを開いてください。', en: 'Open a valid store improvement withdrawal link.' },
    failed: { ja: '同意を取り消せませんでした。もう一度お試しください。', en: 'Could not withdraw consent. Try again.' },
  },
  review: {
    title: { ja: '口コミ下書きへの参加設定', en: 'Review draft participation settings' },
    receipt: { ja: '口コミ下書きへの参加を取り消すときのために、このリンクを保存してください。', en: 'Save this link to withdraw review draft participation later.' },
    scope: { ja: '回答を一字一句変えずに口コミ下書きに使用する許可を取り消します。', en: 'Withdraw permission to quote your answer verbatim in a private review draft.' },
    success: { ja: '口コミ下書きへの参加を取り消しました。', en: 'Review draft participation was withdrawn.' },
    action: { ja: '口コミ下書きへの参加を取り消す', en: 'Withdraw review draft participation' },
    invalid: { ja: '有効な口コミ下書きへの参加設定リンクを開いてください。', en: 'Open a valid review draft participation link.' },
    failed: { ja: '同意を取り消せませんでした。もう一度お試しください。', en: 'Could not withdraw consent. Try again.' },
  },
}

export function SurveySharingReceipt({ receipt, purpose = 'feedback' }: { receipt: string; purpose?: SurveySharingPurpose }) {
  const { text } = useI18n()
  const [copied, setCopied] = useState(false)
  const path = `${surveySharingPaths[purpose]}#${receipt}`
  const copy = withdrawalCopy[purpose]
  return <section className="interview-privacy">
    <p>{text(copy.receipt)}</p>
    <Link to={path}>{text(copy.title)}</Link>{' '}
    <Button variant="quiet" type="button" onClick={() => void copyText(new URL(path, window.location.origin).href).then(setCopied)}>
      {copied ? text({ ja: 'コピー済み', en: 'Link copied' }) : text({ ja: 'リンクをコピー', en: 'Copy link' })}
    </Button>
  </section>
}

export function SurveySharingPage({ purpose = 'feedback' }: { purpose?: SurveySharingPurpose }) {
  const receipt = useLocation().hash.slice(1)
  return <SurveyWithdrawalForm key={`${purpose}:${receipt}`} purpose={purpose} receipt={receipt} />
}

function SurveyWithdrawalForm({ purpose, receipt }: { purpose: SurveySharingPurpose; receipt: string }) {
  const { text } = useI18n()
  const [status, setStatus] = useState<'idle' | 'working' | 'withdrawn' | 'invalid' | 'failed'>('idle')
  const valid = /^[a-f0-9]{64}$/.test(receipt)
  const copy = withdrawalCopy[purpose]

  async function withdraw() {
    setStatus('working')
    try {
      const withdrawn = await withdrawSurveySharing(receipt, purpose)
      setStatus(withdrawn ? 'withdrawn' : 'invalid')
    } catch {
      setStatus('failed')
    }
  }

  return <main className="interview-centered">
    <h1>{text(copy.title)}</h1>
    {status === 'withdrawn' ? <Notice tone="success">{text(copy.success)}</Notice>
      : !valid || status === 'invalid' ? <Notice tone="error">{text(copy.invalid)}</Notice>
      : <>
        <p>{text(copy.scope)}</p>
        {status === 'failed' && <Notice tone="error">{text(copy.failed)}</Notice>}
        <Button type="button" busy={status === 'working'} onClick={() => void withdraw()}>{text(copy.action)}</Button>
      </>}
    {purpose === 'webhook' && valid && status !== 'invalid' && <p>{text(webhookWithdrawalTiming)}</p>}
  </main>
}
