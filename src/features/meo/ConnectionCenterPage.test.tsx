import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { beforeEach, expect, test, vi } from 'vitest'
import { ApiError } from '../../shared/api/http'
import { ConnectionCenterPage } from './ConnectionCenterPage'

const testI18n = vi.hoisted(() => ({ locale: 'ja' as 'ja' | 'en' }))
vi.mock('../../shared/i18n', () => ({ useI18n: () => ({ locale: testI18n.locale }) }))
import { loadMeoOauthProof, saveMeoOauthProof } from './meo-oauth-browser'

const STORE_ID = '44444444-4444-4444-8444-444444444444'
const OTHER_STORE_ID = '55555555-5555-4555-8555-555555555555'
const OAUTH_STATE = 's'.repeat(43)
const VERIFIER = 'v'.repeat(43)
const IDEMPOTENCY_KEY = '66666666-6666-4666-8666-666666666666'

const mocks = vi.hoisted(() => ({
  capabilities: vi.fn(),
  complete: vi.fn(),
  connections: vi.fn(),
  disconnect: vi.fn(),
  erase: vi.fn(),
  externalWrites: vi.fn(),
  locations: vi.fn(),
  saveDataForSeo: vi.fn(),
  setExternalWrites: vi.fn(),
  selectLocation: vi.fn(),
  start: vi.fn(),
}))

vi.mock('./meo-api', () => ({
  meoFeatureCapabilitiesQueryOptions: () => ({
    queryKey: ['meo-feature-capabilities'],
    queryFn: mocks.capabilities,
    retry: false,
  }),
}))

vi.mock('./meo-service-api', () => ({
  completeMeoOauthConnection: mocks.complete,
  disconnectMeoProvider: mocks.disconnect,
  eraseGoogleBusinessData: mocks.erase,
  getGoogleBusinessLocations: mocks.locations,
  getMeoConnections: mocks.connections,
  getMeoExternalWriteSettings: mocks.externalWrites,
  saveDataForSeoConnection: mocks.saveDataForSeo,
  selectGoogleBusinessLocation: mocks.selectLocation,
  startMeoOauthConnection: mocks.start,
  updateMeoExternalWriteSettings: mocks.setExternalWrites,
}))

function LocationProbe() {
  return <output data-testid="location-search">{useLocation().search}</output>
}

function renderPage(initialEntry = `/dashboard/stores/${STORE_ID}/connections`) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route
            path="/dashboard/stores/:storeId/connections"
            element={<><ConnectionCenterPage /><LocationProbe /></>}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function seedOauthProof(storeId = STORE_ID, provider: 'google_business' | 'instagram' = 'instagram') {
  saveMeoOauthProof({
    storeId,
    provider,
    verifier: VERIFIER,
    expectedState: OAUTH_STATE,
    idempotencyKey: IDEMPOTENCY_KEY,
    createdAt: Date.now(),
  })
}

function setOauthCallbackFragment(provider: string, state = OAUTH_STATE, code = 'authorization-code') {
  window.location.hash = new URLSearchParams({
    connection: 'oauth_callback',
    provider,
    state,
    code,
  }).toString()
}

beforeEach(() => {
  testI18n.locale = 'ja'
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/')
  window.sessionStorage.clear()
  mocks.connections.mockResolvedValue([])
  mocks.externalWrites.mockResolvedValue({ enabled: false, canManage: true, canExecute: true })
  mocks.locations.mockResolvedValue([])
  mocks.setExternalWrites.mockResolvedValue({ enabled: true, canManage: true, canExecute: true })
  mocks.complete.mockResolvedValue({ connected: true, selectLocation: false })
  mocks.capabilities.mockResolvedValue({
    serverTime: '2026-08-11T03:00:00.000Z',
    features: [
      { key: 'review_reply', title: '口コミ返信', status: 'hidden', releaseAt: null, executionMode: 'owner_provider', reason: null },
      { key: 'meo_rank', title: '順位', status: 'hidden', releaseAt: null, executionMode: 'owner_provider', reason: null },
      { key: 'gbp_insights', title: '分析', status: 'hidden', releaseAt: null, executionMode: 'native', reason: null },
      { key: 'gbp_health', title: 'プロフィール診断', status: 'hidden', releaseAt: null, executionMode: 'native', reason: null },
      { key: 'instagram_to_gbp', title: 'Instagram', status: 'hidden', releaseAt: null, executionMode: 'native', reason: null },
    ],
  })
})

test('GBP connect and publishing stay unavailable while an owner can disconnect or erase', async () => {
  testI18n.locale = 'en'
  mocks.capabilities.mockResolvedValue({ features: [{ key: 'gbp_insights', status: 'available' }] })
  mocks.connections.mockResolvedValueOnce([{
    provider: 'google_business', status: 'active', displayName: 'synthetic old location', locationName: 'synthetic resource',
  }])
  mocks.disconnect.mockResolvedValue({ disconnected: true })
  mocks.erase.mockResolvedValue({ erased: true })
  renderPage()

  expect(await screen.findByText('Business Profile features are currently paused.')).toBeVisible()
  expect(screen.queryByText('synthetic old location')).not.toBeInTheDocument()
  expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Connect' })).not.toBeInTheDocument()
  expect(mocks.locations).not.toHaveBeenCalled()
  const confirmDisconnect = vi.spyOn(window, 'confirm').mockReturnValue(true)
  fireEvent.click(await screen.findByRole('button', { name: 'Disconnect Google Business Profile' }))
  confirmDisconnect.mockRestore()
  await waitFor(() => expect(mocks.disconnect).toHaveBeenCalledWith(STORE_ID, 'google_business'))
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Disconnect Google Business Profile' })).not.toBeInTheDocument())
  fireEvent.click(screen.getByRole('button', { name: 'Erase identified Business Profile data' }))
  expect(screen.getByText(/First-party and unclassified records remain stored/u)).toBeVisible()
  expect(screen.getByText(/content-free audit records are kept/u)).toBeVisible()
  expect(mocks.erase).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm erasure' }))
  await waitFor(() => expect(mocks.erase).toHaveBeenCalledWith(STORE_ID))
  expect(await screen.findByText('Identified Business Profile data erased.')).toBeVisible()
})

test('公開対象に必要な接続だけを平易な文言で表示する', async () => {
  mocks.capabilities.mockResolvedValue({
    serverTime: '2026-08-11T03:00:00.000Z',
    features: [
      { key: 'meo_rank', title: '順位', status: 'coming_soon', releaseAt: null, executionMode: 'owner_provider', reason: null },
      { key: 'instagram_to_gbp', title: 'Instagram', status: 'available', releaseAt: null, executionMode: 'native', reason: null },
    ],
  })
  renderPage()
  expect(await screen.findByRole('heading', { name: 'Googleビジネスプロフィール' })).toBeVisible()
  expect(await screen.findByRole('heading', { name: 'Instagram' })).toBeVisible()
  expect(screen.getByRole('heading', { name: 'DataForSEO' })).toBeVisible()
  expect(screen.getAllByText('未接続')).toHaveLength(2)
})

test('接続開始はSHA-256 challengeだけをAPIへ送り失敗時にverifierを残さない', async () => {
  mocks.capabilities.mockResolvedValue({
    serverTime: '2026-08-11T03:00:00.000Z',
    features: [
      { key: 'instagram_to_gbp', title: 'Instagram', status: 'available', releaseAt: null, executionMode: 'native', reason: null },
    ],
  })
  mocks.start.mockRejectedValue(new Error('接続を開始できませんでした。'))
  renderPage()

  fireEvent.click(await screen.findByRole('button', { name: '接続する' }))

  await waitFor(() => expect(mocks.start).toHaveBeenCalledTimes(1))
  expect(mocks.start).toHaveBeenCalledWith(STORE_ID, 'instagram', {
    challenge: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u),
  })
  expect(loadMeoOauthProof(STORE_ID, 'instagram')).toBeNull()
})

test('OAuth callbackは同じ店舗とproviderのverifierで一度だけ完了しURLと保存値を消す', async () => {
  seedOauthProof()
  setOauthCallbackFragment('instagram')
  let finishComplete!: (value: { connected: true; selectLocation: boolean }) => void
  mocks.complete.mockImplementation(() => {
    expect(window.location.hash).toBe('')
    return new Promise((resolve) => {
      finishComplete = resolve
    })
  })
  renderPage()

  await waitFor(() => expect(mocks.complete).toHaveBeenCalledWith(
    STORE_ID,
    'instagram',
    { state: OAUTH_STATE, code: 'authorization-code', verifier: VERIFIER },
    IDEMPOTENCY_KEY,
  ))
  expect(window.location.hash).toBe('')

  finishComplete({ connected: true, selectLocation: false })
  await waitFor(() => expect(loadMeoOauthProof(STORE_ID, 'instagram')).toBeNull())
  expect(mocks.complete).toHaveBeenCalledTimes(1)
  await waitFor(() => expect(screen.getByTestId('location-search')).toHaveTextContent('?connection=connected&provider=instagram'))
  expect(screen.getByTestId('location-search')).not.toHaveTextContent('state=')
  expect(screen.getByTestId('location-search')).not.toHaveTextContent('code=')
})

test('OAuth完了APIが失敗してもURLとverifierを消して自動再送しない', async () => {
  seedOauthProof()
  setOauthCallbackFragment('instagram')
  mocks.complete.mockRejectedValue(new Error('network'))
  renderPage()

  expect(await screen.findByText(/自動では再送していません/u)).toBeVisible()
  expect(mocks.complete).toHaveBeenCalledTimes(1)
  expect(loadMeoOauthProof(STORE_ID, 'instagram')).toBeNull()
  expect(window.location.hash).toBe('')
})

test('OAuth保存後のusage確定失敗は再接続を促さず接続状態をreadbackする', async () => {
  seedOauthProof(STORE_ID, 'instagram')
  setOauthCallbackFragment('instagram')
  mocks.complete.mockRejectedValue(new ApiError({
    code: 'PROVIDER_RESULT_SETTLEMENT_FAILED',
    message: '外部サービスの取得結果を記録できませんでした。',
    status: 503,
    retryable: true,
  }))
  mocks.connections
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{
      provider: 'instagram',
      status: 'active',
      displayName: 'ステージング確認店',
      locationName: 'accounts/a/locations/l',
      expiresAt: '2026-08-12T12:00:00.000Z',
      connectedAt: '2026-08-12T00:00:00.000Z',
      safeErrorCode: null,
    }])
  renderPage()

  expect(await screen.findByText(/再接続せず/u)).toBeVisible()
  await waitFor(() => expect(mocks.connections).toHaveBeenCalledTimes(2))
  expect(mocks.complete).toHaveBeenCalledTimes(1)
  expect(loadMeoOauthProof(STORE_ID, 'instagram')).toBeNull()
  expect(window.location.hash).toBe('')
  expect(screen.getByTestId('location-search')).toHaveTextContent('connection=attention_required')
})

test.each([
  {
    label: 'provider違い',
    proofStoreId: STORE_ID,
    proofProvider: 'instagram' as const,
    callbackProvider: 'google_business',
    expectedError: /接続は現在停止しています/u,
  },
  {
    label: '店舗違い',
    proofStoreId: OTHER_STORE_ID,
    proofProvider: 'instagram' as const,
    callbackProvider: 'instagram',
    expectedError: /別の店舗またはサービス用/u,
  },
  {
    label: 'provider欠落',
    proofStoreId: STORE_ID,
    proofProvider: 'instagram' as const,
    callbackProvider: '',
    expectedError: /安全確認ができなかった/u,
  },
])('$labelのOAuth callbackはfail closedでAPIを呼ばず保存値を消す', async ({
  proofStoreId,
  proofProvider,
  callbackProvider,
  expectedError,
}) => {
  seedOauthProof(proofStoreId, proofProvider)
  setOauthCallbackFragment(callbackProvider)
  renderPage()

  expect(await screen.findByText(expectedError)).toBeVisible()
  expect(mocks.complete).not.toHaveBeenCalled()
  expect(loadMeoOauthProof(proofStoreId, proofProvider)).toBeNull()
  expect(window.location.hash).toBe('')
})

test('verifierがないOAuth callbackはfail closedでAPIを呼ばずURLを消す', async () => {
  setOauthCallbackFragment('instagram')
  renderPage()

  expect(await screen.findByText(/安全確認ができなかった/u)).toBeVisible()
  expect(mocks.complete).not.toHaveBeenCalled()
  expect(window.location.hash).toBe('')
})

test('query形式のOAuth callbackは受け入れずAPI未送信でURLとverifierを消す', async () => {
  seedOauthProof()
  renderPage(`/dashboard/stores/${STORE_ID}/connections?connection=oauth_callback&provider=instagram&state=${OAUTH_STATE}&code=authorization-code`)

  expect(await screen.findByText(/URLの形式が違う接続/u)).toBeVisible()
  expect(mocks.complete).not.toHaveBeenCalled()
  expect(loadMeoOauthProof(STORE_ID, 'instagram')).toBeNull()
  expect(screen.getByTestId('location-search')).toHaveTextContent('?connection=failed')
  expect(screen.getByTestId('location-search')).not.toHaveTextContent('state=')
  expect(screen.getByTestId('location-search')).not.toHaveTextContent('code=')
})

test('fragmentをhistoryから消せない場合はOAuth完了APIを呼ばない', async () => {
  seedOauthProof()
  setOauthCallbackFragment('instagram')
  const replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {
    throw new Error('blocked')
  })

  renderPage()

  expect(await screen.findByText(/URLから接続情報を消せなかった/u)).toBeVisible()
  expect(mocks.complete).not.toHaveBeenCalled()
  expect(loadMeoOauthProof(STORE_ID, 'instagram')).toBeNull()
  replaceState.mockRestore()
})

test('機能が非公開でも既存Instagram接続と投稿前確認の方針を表示する', async () => {
  mocks.connections.mockResolvedValue([{
    provider: 'instagram',
    status: 'active',
    displayName: 'kuchitoru_zero',
    locationName: null,
    expiresAt: null,
    connectedAt: '2026-08-11T03:00:00.000Z',
    safeErrorCode: null,
  }])
  renderPage()

  const heading = await screen.findByRole('heading', { name: 'Instagram' })
  const panel = heading.closest('.meo-connection-card') as HTMLElement
  expect(within(panel).getByText('Instagram連携')).toBeVisible()
  expect(within(panel).queryByRole('button', { name: '再接続する' })).not.toBeInTheDocument()
  expect(within(panel).queryByRole('button', { name: '解除' })).not.toBeInTheDocument()
})

test('a cached enabled write setting cannot produce an enablement control', async () => {
  mocks.externalWrites.mockResolvedValue({ enabled: true, canManage: true, canExecute: true })
  renderPage()
  expect(await screen.findByText('ビジネスプロフィール機能は現在停止しています。')).toBeVisible()
  expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  expect(mocks.setExternalWrites).not.toHaveBeenCalled()
})

test('without write-management authority the page still leaves the GBP switch unavailable', async () => {
  mocks.externalWrites.mockResolvedValue({ enabled: true, canManage: false, canExecute: false })
  renderPage()
  await screen.findByRole('button', { name: 'ビジネスプロフィール由来と確認できるデータを削除' })
  expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  expect(mocks.externalWrites).not.toHaveBeenCalled()
})

test('a connection status read failure leaves GBP erasure and disconnect controls unavailable', async () => {
  mocks.connections.mockRejectedValueOnce(new Error('network'))
  renderPage()
  expect(await screen.findByText(/接続状態を取得できませんでした/u)).toBeVisible()
  expect(screen.queryByRole('button', { name: /ビジネスプロフィール.*(削除|解除)/u })).not.toBeInTheDocument()
})

test('hidden rollout flags do not permit starting a new Google connection', async () => {
  renderPage()
  await waitFor(() => expect(mocks.connections).toHaveBeenCalledWith(STORE_ID))
  await screen.findByRole('button', { name: 'ビジネスプロフィール由来と確認できるデータを削除' })
  expect(screen.queryByRole('button', { name: '接続する' })).not.toBeInTheDocument()
  expect(mocks.start).not.toHaveBeenCalled()
})

test('Japanese erasure consent explains deletion and retained quarantine', async () => {
  renderPage()
  fireEvent.click(await screen.findByRole('button', { name: 'ビジネスプロフィール由来と確認できるデータを削除' }))
  expect(screen.getByText(/由来と確認できるデータを完全に削除/u)).toBeVisible()
  expect(screen.getByText(/停止対象の記録は非表示のまま/u)).toBeVisible()
  expect(screen.getByText(/監査記録も保持/u)).toBeVisible()
  expect(mocks.erase).not.toHaveBeenCalled()
})
