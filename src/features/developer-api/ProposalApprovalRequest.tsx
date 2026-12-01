import { useMutation, useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { apiRequest } from '../../shared/api/http'
import { useI18n } from '../../shared/i18n'
import { Button, LoadingState, Notice } from '../../shared/ui/ui'

type ApprovalRequest = {
  requestedAt: string | null
  destinations: { id: string; host: string }[]
}

export function ProposalApprovalRequest({ path, memberId, disabled }: {
  path: string
  memberId: string
  disabled: boolean
}) {
  const { text } = useI18n()
  const selectId = useId()
  const [open, setOpen] = useState(false)
  const [destinationId, setDestinationId] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const query = useQuery({
    queryKey: ['proposal-approval-request', memberId, path],
    queryFn: ({ signal }) => apiRequest<ApprovalRequest>(path, { ownerAuth: true, signal }),
    enabled: open,
    gcTime: 0,
    retry: false,
  })
  const mutation = useMutation({
    mutationFn: () => apiRequest<ApprovalRequest>(path, {
      method: 'POST', ownerAuth: true, body: { destinationId, confirmed },
    }),
  })
  const result = mutation.data ?? query.data
  const selectionIsCurrent = query.data?.destinations.some(({ id }) => id === destinationId)

  if (!open) return <Button type="button" variant="secondary" disabled={disabled} onClick={() => setOpen(true)}>
    {text({ ja: '承認を依頼', en: 'Request approval' })}
  </Button>

  if (result?.requestedAt) return <Notice tone="success">{text({ ja: '承認を依頼しました。', en: 'Approval requested.' })}</Notice>

  return <div className="form-stack">
    {query.isFetching && <LoadingState label={text({ ja: '通知先を確認中', en: 'Checking destinations' })} />}
    {query.isError && <Notice tone="error">{text({
      ja: '通知先を取得できませんでした。提案の根拠と店舗の権限を確認してください。',
      en: 'Could not load destinations. Check the proposal evidence and your store access.',
    })}</Notice>}
    {mutation.isError && <Notice tone="error">{text({
      ja: '承認を依頼できませんでした。通知先と提案の状態を確認してください。',
      en: 'Could not request approval. Check the destination and proposal status.',
    })}</Notice>}
    {!query.isFetching && query.isSuccess && (query.data.destinations.length ? <>
      <label htmlFor={selectId}>{text({ ja: '通知先', en: 'Notification destination' })}</label>
      <select id={selectId} value={destinationId} disabled={disabled || mutation.isPending} onChange={(event) => {
        setDestinationId(event.target.value)
        setConfirmed(false)
      }}>
        <option value="">{text({ ja: '通知先を選択', en: 'Choose a destination' })}</option>
        {query.data.destinations.map(({ id, host }) => <option key={id} value={id}>{host} · {id}</option>)}
      </select>
      <label className="consent-row">
        <input type="checkbox" checked={confirmed} disabled={disabled || mutation.isPending || !selectionIsCurrent}
          onChange={(event) => setConfirmed(event.target.checked)} />{' '}
        {text({
          ja: '選んだ宛先に、承認依頼の日時と店舗・提案のIDを通知することを許可します。',
          en: 'I authorize notifying this destination of the approval request, its time, and the store and proposal IDs.',
        })}
      </label>
      <Button type="button" disabled={disabled || !confirmed || !selectionIsCurrent} busy={mutation.isPending}
        onClick={() => mutation.mutate()}>
        {text({ ja: '承認依頼を送る', en: 'Send approval request' })}
      </Button>
    </> : <p>{text({ ja: '承認依頼を通知できる宛先がありません。', en: 'No eligible notification destinations.' })}</p>)}
    <Button type="button" variant="quiet" disabled={mutation.isPending} onClick={() => {
      setOpen(false)
      setDestinationId('')
      setConfirmed(false)
      mutation.reset()
    }}>{text({ ja: '閉じる', en: 'Close' })}</Button>
  </div>
}
