import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, Plus, Store, UserRound } from 'lucide-react'
import { useRef, useState, type MouseEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { createIdempotencyKey } from '../../shared/lib/idempotency'
import { useI18n } from '../../shared/i18n'
import { BrandMark, Button, EmptyState, LoadingState, Notice, PageTitle, Panel } from '../../shared/ui/ui'
import { AgencyComparisonLink } from '../agency-comparison/AgencyComparisonPage'
import { createOwnerStore, getOwnerStores } from './owner-api'
import { ownerStorePath } from './store-scope'
import './OwnerNavigation.css'

export function StoreListPage() {
  const { locale, text } = useI18n()
  const copy = {
    loading: text({ ja: '店舗一覧を読み込んでいます', en: 'Loading stores' }), error: text({ ja: '店舗一覧を読み込めませんでした。', en: 'We couldn’t load your stores.' }),
    title: text({ ja: '店舗を選択', en: 'Select a store' }), add: text({ ja: '店舗を追加', en: 'Add store' }), name: text({ ja: '店舗名', en: 'Store name' }), submit: text({ ja: '追加する', en: 'Add' }),
    createError: text({ ja: '店舗を追加できませんでした。', en: 'We couldn’t add the store.' }),
    empty: text({ ja: '最初の店舗を追加してください', en: 'Add your first store' }), manage: text({ ja: 'この店舗を管理', en: 'Manage this store' }), sharedNotice: text({ ja: '共有された店舗を管理できます。新しい自店舗を作成する場合は「店舗を追加」を使用してください。', en: 'You can manage stores shared with you. Use “Add store” to create a store of your own.' }),
    description: text({ ja: '店舗を選ぶと、その店舗のホームと設定を開けます。', en: 'Choose a store to open its dashboard and settings.' }),
    emptyDescription: text({ ja: '店舗を追加すると、店舗情報とアンケートの設定に進めます。', en: 'Add a store to start setting up its information and survey.' }),
    account: text({ ja: 'アカウント', en: 'Account' }),
    skip: text({ ja: '本文へ移動', en: 'Skip to content' }),
    cancel: text({ ja: 'キャンセル', en: 'Cancel' }),
    retry: text({ ja: '再試行', en: 'Try again' }),
    statuses: {
      paused: text({ ja: '停止中', en: 'Paused' }),
      draft: text({ ja: '下書き', en: 'Draft' }),
      published: text({ ja: '公開中', en: 'Published' }),
    },
    roles: {
      owner: text({ ja: 'オーナー', en: 'Owner' }),
      admin: text({ ja: '管理者', en: 'Admin' }),
      editor: text({ ja: '編集者', en: 'Editor' }),
      analyst: text({ ja: '分析担当者', en: 'Analyst' }),
      member: text({ ja: 'メンバー', en: 'Member' }),
    },
  }
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [createKey, setCreateKey] = useState(createIdempotencyKey)
  const createTrigger = useRef<HTMLButtonElement>(null)
  const storesQuery = useQuery({
    queryKey: ['owner-stores'],
    queryFn: getOwnerStores,
  })
  const createMutation = useMutation({
    mutationFn: (storeName: string) => createOwnerStore({ name: storeName }, createKey),
    onSuccess: async (store) => {
      setCreateKey(createIdempotencyKey())
      await queryClient.invalidateQueries({ queryKey: ['owner-stores'] })
      navigate(ownerStorePath(store.id))
    },
  })

  function closeCreate() {
    setShowCreate(false)
    createMutation.reset()
    createTrigger.current?.focus()
  }

  function toggleCreate(event: MouseEvent<HTMLButtonElement>) {
    if (createMutation.isPending) return
    if (showCreate) closeCreate()
    else {
      createTrigger.current = event.currentTarget
      setShowCreate(true)
    }
  }

  const stores = storesQuery.isSuccess ? storesQuery.data : []
  const hasOnlySharedStores = stores.length > 0 && stores.every((store) => store.is_owned === false)

  const createButton = (
    <Button
      type="button"
      aria-expanded={showCreate}
      aria-controls={showCreate ? 'owner-create-store' : undefined}
      disabled={createMutation.isPending}
      onClick={toggleCreate}
    >
      <Plus aria-hidden="true" />{copy.add}
    </Button>
  )

  return (
    <>
      <a className="skip-link" href="#store-list-content">{copy.skip}</a>
      <AgencyComparisonLink />
      <header className="owner-store-list-header">
        <div className="owner-store-list-header__inner">
          <BrandMark compact />
          <Link className="button button--quiet" to="/account">
            <UserRound aria-hidden="true" />{copy.account}
          </Link>
        </div>
      </header>
      <main id="store-list-content" tabIndex={-1} className="owner-page owner-store-list-page">
        <PageTitle
          title={copy.title}
          description={copy.description}
          showTitle
          action={stores.length > 0 ? createButton : undefined}
        />
        {storesQuery.isLoading ? <LoadingState label={copy.loading} /> : null}
        {storesQuery.isError ? (
          <Notice tone="error">
            <p>{copy.error}</p>
            <Button type="button" variant="secondary" onClick={() => void storesQuery.refetch()}>{copy.retry}</Button>
          </Notice>
        ) : null}
        {storesQuery.isSuccess && stores.length === 0 ? (
          <EmptyState title={copy.empty} description={copy.emptyDescription} action={createButton} />
        ) : null}
        {showCreate && storesQuery.isSuccess ? (
          <Panel className="owner-create-store">
            <form
              id="owner-create-store"
              className="form-stack"
              onSubmit={(event) => {
                event.preventDefault()
                const storeName = name.trim()
                if (storeName && !createMutation.isPending) createMutation.mutate(storeName)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && !event.nativeEvent.isComposing && !createMutation.isPending) {
                  event.preventDefault()
                  closeCreate()
                }
              }}
            >
              <label>
                {copy.name}
                <input
                  value={name}
                  maxLength={120}
                  required
                  autoFocus
                  readOnly={createMutation.isPending}
                  onChange={(event) => {
                    setName(event.target.value)
                    setCreateKey(createIdempotencyKey())
                  }}
                />
              </label>
              {createMutation.isError ? (
                <Notice tone="error">
                  {locale === 'ja' && createMutation.error instanceof Error
                    ? createMutation.error.message
                    : copy.createError}
                </Notice>
              ) : null}
              <div className="button-row">
                <Button type="submit" busy={createMutation.isPending} disabled={name.trim() === ''}>{copy.submit}</Button>
                <Button type="button" variant="secondary" disabled={createMutation.isPending} onClick={closeCreate}>{copy.cancel}</Button>
              </div>
            </form>
          </Panel>
        ) : null}
        {stores.length > 0 ? (
          <div className="owner-card-grid">
            {stores.map((store) => (
              <Panel key={store.id}>
                <Store aria-hidden="true" />
                <h2 id={`store-name-${store.id}`}>{store.name}</h2>
                <div className="owner-store-card__details">
                  <span className="owner-store-card__status" data-status={store.status}>{copy.statuses[store.status] ?? copy.statuses.draft}</span>
                  {store.is_owned === false ? (
                    <span>{text({
                      ja: `共有店舗（${copy.roles[store.access_role ?? 'member'] ?? copy.roles.member}）`,
                      en: `Shared store (${copy.roles[store.access_role ?? 'member'] ?? copy.roles.member})`,
                    })}</span>
                  ) : null}
                </div>
                <Link
                  className="button button--secondary"
                  aria-labelledby={`store-action-${store.id} store-name-${store.id}`}
                  to={ownerStorePath(store.id)}
                >
                  <span id={`store-action-${store.id}`}>{copy.manage}</span><ChevronRight aria-hidden="true" />
                </Link>
              </Panel>
            ))}
          </div>
        ) : null}
        {hasOnlySharedStores ? <Notice>{copy.sharedNotice}</Notice> : null}
      </main>
    </>
  )
}
