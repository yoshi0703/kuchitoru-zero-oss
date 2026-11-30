import { useQuery } from '@tanstack/react-query'
import { useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { apiRequest } from '../../shared/api/http'
import { useI18n } from '../../shared/i18n'
import { copyText } from '../../shared/lib/clipboard'
import { createIdempotencyKey } from '../../shared/lib/idempotency'
import { Button, LoadingState, Notice, PageTitle, Panel } from '../../shared/ui/ui'
import { useAuth } from '../auth/auth-context'

const adminPath = '/owner-api/v2/developer-tokens'
const supportedScopes = ['locations:read', 'proposals:read', 'proposals:write', 'reports:write', 'feedback:read', 'rankings:read', 'audit:read', 'history:read', 'drafts:write'] as const
type Scope = typeof supportedScopes[number]
type TokenInput = { label: string; locationIds: string[]; scopes: Scope[] }
type Token = TokenInput & { id: string; expiresAt: string; revokedAt: string | null }
type TokenList = { locations: { id: string; name: string }[]; tokens: Token[] }

function toggle<T>(values: T[], value: T, checked: boolean): T[] {
  return checked ? [...values, value] : values.filter((item) => item !== value)
}

export function DeveloperTokensPage() {
  const { user } = useAuth()
  return user ? <TokenManager key={user.id} memberId={user.id} /> : null
}

function TokenManager({ memberId }: { memberId: string }) {
  const { locale, text } = useI18n()
  const title = text({ ja: '開発者APIトークン', en: 'Developer API tokens' })
  const scopeLabels: Record<Scope, string> = {
    'locations:read': text({ ja: '店舗のステータスを閲覧', en: 'Read location status' }),
    'proposals:read': text({ ja: '提案を閲覧', en: 'Read proposals' }),
    'proposals:write': text({ ja: '社内向けの提案を作成', en: 'Create internal proposals' }),
    'reports:write': text({ ja: '店舗ステータスのレポートを作成', en: 'Create location status reports' }),
    'feedback:read': text({ ja: '共有に同意した回答と集計を閲覧', en: 'Read consented feedback and analytics' }),
    'rankings:read': text({ ja: '自社データの手動測定を閲覧', en: 'Read manual first-party rankings' }),
    'audit:read': text({ ja: '診断と改善案を閲覧', en: 'Read audit and improvements' }),
    'history:read': text({ ja: '履歴を閲覧', en: 'Read internal history' }),
    'drafts:write': text({ ja: '非公開の下書きを作成', en: 'Create private drafts' }),
  }
  const query = useQuery({
    queryKey: ['developer-tokens', memberId],
    queryFn: () => apiRequest<TokenList>(adminPath, { ownerAuth: true }),
  })
  const [label, setLabel] = useState('')
  const [locationIds, setLocationIds] = useState<string[]>([])
  const [scopes, setScopes] = useState<Scope[]>([])
  const [pending, setPending] = useState<string | null>(null)
  const [issued, setIssued] = useState<{ id: string; secret: string } | null>(null)
  const [copyResult, setCopyResult] = useState<boolean | null>(null)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const createAttempt = useRef<{ payload: string; key: string } | null>(null)

  const locations = query.data?.locations ?? []
  const secret = issued?.secret ?? ''
  const allowedLocationIds = locations.map(({ id }) => id).filter((id) => locationIds.includes(id))
  const canCreate = Boolean(label.trim() && allowedLocationIds.length && scopes.length)

  async function createToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canCreate || pending || secret) return
    const input: TokenInput = {
      label: label.trim(),
      locationIds: allowedLocationIds.toSorted(),
      scopes: scopes.toSorted(),
    }
    const payload = JSON.stringify(input)
    if (createAttempt.current?.payload !== payload) {
      createAttempt.current = { payload, key: createIdempotencyKey() }
    }
    setPending('create')
    setError('')
    setInfo('')
    setCopyResult(null)
    try {
      const result = await apiRequest<{ token: Token; secret: string | null }>(adminPath, {
        method: 'POST', body: input, ownerAuth: true, idempotencyKey: createAttempt.current.key,
      })
      createAttempt.current = null
      if (result.secret) {
        setIssued({ id: result.token.id, secret: result.secret })
      } else {
        setInfo(text({
          ja: 'この操作でトークンは発行済みです。トークンを保存できなかった場合は、失効させて再発行してください。',
          en: 'This request already issued a token. If you could not save it, revoke it and create another.',
        }))
      }
      setLabel('')
      setLocationIds([])
      setScopes([])
      await query.refetch()
    } catch {
      setError(text({ ja: 'トークンを発行できませんでした。', en: 'Could not create the token.' }))
    } finally {
      setPending(null)
    }
  }

  async function revokeToken(id: string) {
    if (pending) return
    setPending(id)
    setError('')
    setInfo('')
    try {
      await apiRequest(`${adminPath}/${id}`, { method: 'DELETE', ownerAuth: true })
      setIssued((current) => current?.id === id ? null : current)
      setInfo(text({ ja: 'トークンを失効させました。', en: 'Token revoked.' }))
      await query.refetch()
    } catch {
      setError(text({ ja: 'トークンを失効できませんでした。', en: 'Could not revoke the token.' }))
    } finally {
      setPending(null)
    }
  }

  return <div className="owner-page">
    <PageTitle title={title} showTitle action={<Link to="/account">{text({ ja: 'アカウントに戻る', en: 'Back to account' })}</Link>} />
    {error && <Notice tone="error">{error}</Notice>}
    {info && <Notice tone="success">{info}</Notice>}
    {secret && <Panel>
      <div className="form-stack">
        <Notice tone="success">{text({
          ja: 'このトークンは一度だけ表示されます。コピーして安全な場所に保存してください。',
          en: 'This token is shown once. Copy it and store it securely.',
        })}</Notice>
        <label>{text({ ja: '新しいトークン', en: 'New token' })}
          <input type="text" readOnly autoComplete="off" spellCheck={false} value={secret} />
        </label>
        <div>
          <Button type="button" onClick={() => void copyText(secret).then(setCopyResult)}>{text({ ja: 'コピー', en: 'Copy' })}</Button>{' '}
          <Button type="button" variant="secondary" onClick={() => { setIssued(null); setCopyResult(null) }}>{text({ ja: '閉じる', en: 'Dismiss' })}</Button>
        </div>
        {copyResult !== null && <p role="status">{copyResult
          ? text({ ja: 'コピーしました。', en: 'Copied.' })
          : text({ ja: '入力欄から手動でコピーしてください。', en: 'Select and copy the token from the field.' })}</p>}
      </div>
    </Panel>}
    {query.isLoading && <LoadingState label={text({ ja: 'トークンを読み込んでいます', en: 'Loading tokens' })} />}
    {query.isError && <Panel>
      <Notice tone="error">{text({ ja: 'トークンを読み込めませんでした。', en: 'Could not load tokens.' })}</Notice>
      <Button type="button" variant="secondary" onClick={() => void query.refetch()}>{text({ ja: '再試行', en: 'Retry' })}</Button>
    </Panel>}
    {query.data && <Panel>
      <h2>{text({ ja: 'トークンを発行', en: 'Create a token' })}</h2>
      {locations.length === 0
        ? <p>{text({ ja: '管理権限のある店舗でトークンを発行できます。', en: 'Token creation requires owner or admin access to a location.' })}</p>
        : <form className="form-stack" onSubmit={(event) => void createToken(event)}>
          <label>{text({ ja: 'トークン名', en: 'Token label' })}
            <input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} required />
          </label>
          <fieldset>
            <legend>{text({ ja: 'アクセスを許可する店舗（最大25件）', en: 'Allowed locations (up to 25)' })}</legend>
            {locations.map(({ id, name }) => <div key={id}>
              <label><input type="checkbox" checked={locationIds.includes(id)}
                disabled={allowedLocationIds.length >= 25 && !locationIds.includes(id)}
                onChange={(event) => setLocationIds(toggle(locationIds, id, event.target.checked))} /> {name}</label>
            </div>)}
          </fieldset>
          <fieldset>
            <legend>{text({ ja: '許可する操作', en: 'Allowed operations' })}</legend>
            {supportedScopes.map((scope) => <div key={scope}>
              <label><input type="checkbox" checked={scopes.includes(scope)}
                onChange={(event) => setScopes(toggle(scopes, scope, event.target.checked))} /> {scopeLabels[scope]}</label>
            </div>)}
          </fieldset>
          <Button type="submit" busy={pending === 'create'} disabled={!canCreate || pending !== null || Boolean(secret)}>
            {text({ ja: 'トークンを発行', en: 'Create token' })}
          </Button>
        </form>}
    </Panel>}
    {query.data && <Panel>
      <h2>{text({ ja: '発行したトークン', en: 'Issued tokens' })}</h2>
      {query.data.tokens.length === 0 && <p>{text({ ja: '発行済みのトークンはありません。', en: 'No tokens issued.' })}</p>}
      {query.data.tokens.length > 0 && <ul className="form-stack">
        {query.data.tokens.map((token) => {
          const expiresAt = new Date(token.expiresAt)
          const status = token.revokedAt
            ? text({ ja: '失効済み', en: 'Revoked' })
            : expiresAt <= new Date()
              ? text({ ja: '期限切れ', en: 'Expired' })
              : text({ ja: '有効', en: 'Active' })
          return <li key={token.id}>
            <strong>{token.label}</strong> · {status}
            <p className="field-help">{token.locationIds.map((id) => locations.find((location) => location.id === id)?.name ?? id).join(', ')}</p>
            <p className="field-help">{token.scopes.map((scope) => scopeLabels[scope]).join(', ')}</p>
            <p className="field-help">{text({ ja: '有効期限 ', en: 'Expires ' })}<time dateTime={token.expiresAt}>{expiresAt.toLocaleDateString(locale)}</time></p>
            {!token.revokedAt && <Button type="button" variant="danger" disabled={pending !== null}
              busy={pending === token.id} onClick={() => void revokeToken(token.id)}>
              {text({ ja: '失効させる', en: 'Revoke' })}
            </Button>}
          </li>
        })}
      </ul>}
    </Panel>}
  </div>
}
