import assert from 'node:assert/strict'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { I18nProvider, LOCALE_STORAGE_KEY, type Locale } from '../../shared/i18n'
import { DeveloperEvidencePage } from './DeveloperEvidencePage'
import { DeveloperTokensPage } from './DeveloperTokensPage'

const session = vi.hoisted(() => vi.fn())
const auth = vi.hoisted(() => ({ user: null as { id: string } | null }))

vi.mock('../auth/auth-context', () => ({ useAuth: () => auth }))
vi.mock('../../shared/api/supabase', () => ({ supabase: { auth: { getSession: session } } }))
vi.mock('../../shared/config/runtime', () => ({
  runtimeConfig: {
    supabaseUrl: 'http://127.0.0.1:56321',
    supabasePublishableKey: 'sb_publishable_synthetic',
    isE2ETestMode: false,
  },
}))

const store = { id: '44444444-4444-4444-8444-444444444444', name: 'Synthetic North' }
const otherStore = { id: '55555555-5555-4555-8555-555555555555', name: 'Synthetic South' }
const tokenId = '66666666-6666-4666-8666-666666666666'
const evidenceId = '77777777-7777-4777-8777-777777777777'
const grantedAt = '2026-06-01T09:00:00.000Z'
const secret = `kz_dev_${'s'.repeat(43)}`
const humanAccessToken = 'synthetic-human-session'
const tokenPath = '/owner-api/v2/developer-tokens'
const evidencePath = `/owner-api/v2/stores/${store.id}/developer-evidence`
const proposalsPath = `/owner-api/v2/stores/${store.id}/developer-proposals`
const sourceUrl = 'https://north.example.test/hours'
const token = {
  id: tokenId,
  label: 'Synthetic reports',
  locationIds: [store.id],
  scopes: ['locations:read'],
  expiresAt: '2099-01-01T00:00:00.000Z',
  revokedAt: null,
}

function ok(data: unknown, status = 200) {
  return Response.json({ success: true, data }, { status })
}

function deferredResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((done) => { resolve = done })
  return { promise, resolve }
}

function failure(status: number, code: string, retryable = false) {
  return Response.json({ success: false, error: { code, message: 'Synthetic failure detail', retryable } }, { status })
}

type RequestRecord = {
  method: string
  path: string
  headers: Headers
  body: unknown
}

const unexpectedRequests: string[] = []

// Keep the pages, routing, React Query, i18n, and HTTP client real. Fixtures can
// respond only to explicitly supplied owner API requests and never use a network.
function stubOwnerApi(routes: Record<string, (Response | Promise<Response>)[]>) {
  const requests: RequestRecord[] = []
  const fetcher = vi.fn((url: string, init?: RequestInit) => {
    const target = new URL(url)
    const method = init?.method ?? 'GET'
    const path = target.pathname.slice('/functions/v1'.length)
    const key = `${method} ${path}`
    requests.push({
      method, path, headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined,
    })
    const reply = target.origin === 'http://127.0.0.1:56321' && target.pathname.startsWith('/functions/v1/')
      ? routes[key]?.shift()
      : undefined
    if (reply === undefined) {
      unexpectedRequests.push(`${method} ${url}`)
      return Promise.resolve(failure(500, 'UNEXPECTED_REQUEST'))
    }
    return Promise.resolve(reply)
  })
  vi.stubGlobal('fetch', fetcher)
  return { fetcher, requests }
}

function renderPage(page: 'tokens' | 'evidence', locale: Locale = 'en') {
  localStorage.setItem(LOCALE_STORAGE_KEY, locale)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  const evidenceRoute = `/dashboard/stores/${store.id}/developer-evidence`
  return {
    client,
    ...render(
      <I18nProvider>
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={[page === 'tokens' ? '/account/developer-tokens' : evidenceRoute]}>
            <Routes>
              <Route path="/account/developer-tokens" element={<DeveloperTokensPage />} />
              <Route path="/dashboard/stores/:storeId/developer-evidence" element={<>
                <Link to={`/dashboard/stores/${otherStore.id}/developer-evidence`}>Switch to Synthetic South</Link>
                <DeveloperEvidencePage />
              </>} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </I18nProvider>,
    ),
  }
}

beforeEach(() => {
  auth.user = { id: 'synthetic-member-north' }
  session.mockResolvedValue({ data: { session: { access_token: humanAccessToken } } })
  unexpectedRequests.length = 0
})

afterEach(() => {
  localStorage.removeItem(LOCALE_STORAGE_KEY)
  expect(unexpectedRequests).toEqual([])
})

async function fillTokenForm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Token label'), ` ${token.label} `)
  await user.click(screen.getByRole('checkbox', { name: store.name }))
  await user.click(screen.getByRole('checkbox', { name: 'Read location status' }))
}

test('issues a store-scoped token with human auth and keeps the one-time secret out of the list cache', async () => {
  const initial = deferredResponse()
  const issuance = deferredResponse()
  const api = stubOwnerApi({
    [`GET ${tokenPath}`]: [initial.promise, ok({ locations: [store], tokens: [token] })],
    [`POST ${tokenPath}`]: [issuance.promise],
  })
  const user = userEvent.setup()
  const copy = vi.spyOn(navigator.clipboard, 'writeText')
  const { client } = renderPage('tokens')

  expect(screen.getByText('Loading tokens')).toBeVisible()
  expect(screen.getByRole('link', { name: 'Back to account' })).toHaveAttribute('href', '/account')
  initial.resolve(ok({ locations: [store], tokens: [] }))
  expect(await screen.findByText('No tokens issued.')).toBeVisible()
  const create = screen.getByRole('button', { name: 'Create token' })
  expect(create).toBeDisabled()
  expect(screen.queryByRole('checkbox', { name: otherStore.name })).not.toBeInTheDocument()
  await fillTokenForm(user)
  expect(create).toBeEnabled()
  await user.click(create)
  expect(create).toBeDisabled()
  issuance.resolve(ok({ token, secret }, 201))

  const field = await screen.findByRole('textbox', { name: 'New token' })
  expect(field).toHaveValue(secret)
  expect(field).toHaveAttribute('readonly')
  expect(screen.getByText('This token is shown once. Copy it and store it securely.')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Copy' }))
  expect(await screen.findByText('Copied.')).toBeVisible()
  expect(copy).toHaveBeenCalledWith(secret)
  await user.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(screen.queryByDisplayValue(secret)).not.toBeInTheDocument()
  const row = (await screen.findByText(token.label)).closest('li')
  assert(row)
  expect(row).toHaveTextContent('Active')
  expect(within(row).getByText(store.name)).toBeVisible()
  expect(within(row).getByText('Read location status')).toBeVisible()
  expect(client.getQueryData(['developer-tokens', auth.user?.id])).toEqual({ locations: [store], tokens: [token] })
  expect(api.requests.map(({ method, path }) => [method, path])).toEqual([
    ['GET', tokenPath], ['POST', tokenPath], ['GET', tokenPath],
  ])
  const request = api.requests[1]
  assert(request)
  expect(request.body).toEqual({ label: token.label, locationIds: [store.id], scopes: ['locations:read'] })
  expect(request.headers.get('Authorization')).toBe(`Bearer ${humanAccessToken}`)
  expect(request.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/i)
  expect(request.headers.get('Content-Type')).toBe('application/json')
})

test('retries the same token issuance key and explains a completed request without redisplaying a secret', async () => {
  const api = stubOwnerApi({
    [`GET ${tokenPath}`]: [ok({ locations: [store], tokens: [] }), ok({ locations: [store], tokens: [token] })],
    [`POST ${tokenPath}`]: [failure(503, 'UNAVAILABLE', true), ok({ token, secret: null })],
  })
  const user = userEvent.setup()
  renderPage('tokens')
  await screen.findByLabelText('Token label')
  await fillTokenForm(user)
  const create = screen.getByRole('button', { name: 'Create token' })
  await user.click(create)
  expect(await screen.findByText('Could not create the token.')).toBeVisible()
  expect(screen.getByLabelText('Token label')).toHaveValue(` ${token.label} `)
  await user.click(create)
  expect(await screen.findByText(/This request already issued a token/)).toBeVisible()
  expect(await screen.findByText(token.label)).toBeVisible()
  expect(screen.queryByRole('textbox', { name: 'New token' })).not.toBeInTheDocument()
  const posts = api.requests.filter(({ method }) => method === 'POST')
  expect(posts).toHaveLength(2)
  expect(posts[1]?.body).toEqual(posts[0]?.body)
  expect(posts[0]?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/i)
  expect(posts[1]?.headers.get('Idempotency-Key')).toBe(posts[0]?.headers.get('Idempotency-Key'))
})

test('revokes only the selected token, clears an open secret, and reports a rejected revocation', async () => {
  const expired = {
    ...token, id: evidenceId, label: 'Synthetic expired token', expiresAt: grantedAt, locationIds: [otherStore.id],
  }
  const revoked = { ...token, revokedAt: grantedAt }
  const api = stubOwnerApi({
    [`GET ${tokenPath}`]: [
      ok({ locations: [store], tokens: [expired] }),
      ok({ locations: [store], tokens: [expired, token] }),
      ok({ locations: [store], tokens: [expired, revoked] }),
    ],
    [`POST ${tokenPath}`]: [ok({ token, secret }, 201)],
    [`DELETE ${tokenPath}/${tokenId}`]: [failure(404, 'NOT_FOUND'), ok({ token: revoked })],
  })
  const user = userEvent.setup()
  vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('Clipboard denied'))
  renderPage('tokens')
  const expiredRow = (await screen.findByText(expired.label)).closest('li')
  assert(expiredRow)
  expect(expiredRow).toHaveTextContent('Expired')
  expect(within(expiredRow).getByText(otherStore.id)).toBeVisible()
  await fillTokenForm(user)
  await user.click(screen.getByRole('button', { name: 'Create token' }))
  expect(await screen.findByDisplayValue(secret)).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Copy' }))
  expect(await screen.findByText('Select and copy the token from the field.')).toBeVisible()

  const activeRow = (await screen.findByText(token.label)).closest('li')
  assert(activeRow)
  await user.click(within(activeRow).getByRole('button', { name: 'Revoke' }))
  expect(await screen.findByText('Could not revoke the token.')).toBeVisible()
  expect(screen.getByDisplayValue(secret)).toBeVisible()
  await user.click(within(activeRow).getByRole('button', { name: 'Revoke' }))
  expect(await screen.findByText('Token revoked.')).toBeVisible()
  await waitFor(() => expect(activeRow).toHaveTextContent('Revoked'))
  expect(screen.queryByDisplayValue(secret)).not.toBeInTheDocument()
  expect(within(activeRow).queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument()
  expect(within(expiredRow).getByRole('button', { name: 'Revoke' })).toBeEnabled()
  const deletes = api.requests.filter(({ method }) => method === 'DELETE')
  expect(deletes).toHaveLength(2)
  expect(deletes.map(({ path }) => path)).toEqual([`${tokenPath}/${tokenId}`, `${tokenPath}/${tokenId}`])
  expect(deletes.every(({ headers }) => headers.get('Authorization') === `Bearer ${humanAccessToken}`
    && Boolean(headers.get('Idempotency-Key')))).toBe(true)
})

test('recovering a rejected token list does not grant access to stores when the member can only view', async () => {
  const api = stubOwnerApi({
    [`GET ${tokenPath}`]: [failure(401, 'UNAUTHORIZED'), ok({ locations: [], tokens: [] })],
  })
  const user = userEvent.setup()
  renderPage('tokens', 'ja')
  expect(await screen.findByText('トークンを読み込めませんでした。')).toBeVisible()
  expect(screen.queryByText('Synthetic failure detail')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '再試行' }))
  expect(await screen.findByText('管理権限のある店舗でトークンを発行できます。')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'トークンを発行' })).not.toBeInTheDocument()
  expect(api.requests.map(({ method }) => method)).toEqual(['GET', 'GET'])
})

test('a lost store grant blocks issuance and the refreshed selection uses a new key', async () => {
  const southToken = { ...token, locationIds: [otherStore.id] }
  const api = stubOwnerApi({
    [`GET ${tokenPath}`]: [
      ok({ locations: [store, otherStore], tokens: [] }),
      ok({ locations: [otherStore], tokens: [] }),
      ok({ locations: [otherStore], tokens: [southToken] }),
    ],
    [`POST ${tokenPath}`]: [failure(403, 'FORBIDDEN'), ok({ token: southToken, secret }, 201)],
  })
  const user = userEvent.setup()
  const { client } = renderPage('tokens')
  await screen.findByLabelText('Token label')
  await fillTokenForm(user)
  await user.click(screen.getByRole('checkbox', { name: otherStore.name }))
  const create = screen.getByRole('button', { name: 'Create token' })
  await user.click(create)
  expect(await screen.findByText('Could not create the token.')).toBeVisible()
  expect(screen.queryByRole('textbox', { name: 'New token' })).not.toBeInTheDocument()

  await act(() => client.invalidateQueries({ queryKey: ['developer-tokens', auth.user?.id] }))
  await waitFor(() => expect(screen.queryByRole('checkbox', { name: store.name })).not.toBeInTheDocument())
  expect(screen.getByRole('checkbox', { name: otherStore.name })).toBeChecked()
  await user.click(create)
  expect(await screen.findByDisplayValue(secret)).toBeVisible()
  const posts = api.requests.filter(({ method }) => method === 'POST')
  expect(posts).toHaveLength(2)
  expect(posts[0]?.body).toEqual({ label: token.label, locationIds: [store.id, otherStore.id], scopes: token.scopes })
  expect(posts[1]?.body).toEqual({ label: token.label, locationIds: [otherStore.id], scopes: token.scopes })
  expect(posts[1]?.headers.get('Idempotency-Key')).not.toBe(posts[0]?.headers.get('Idempotency-Key'))
})

test('no token access or secret display without a signed-in member', () => {
  auth.user = null
  const api = stubOwnerApi({})
  renderPage('tokens')
  expect(screen.queryByRole('heading', { name: 'Developer API tokens' })).not.toBeInTheDocument()
  expect(session).not.toHaveBeenCalled()
  expect(api.fetcher).not.toHaveBeenCalled()
})

test('caps selected token stores at 25 and lets an admin replace a selection', async () => {
  const locations = Array.from({ length: 26 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    name: `Synthetic location ${index + 1}`,
  }))
  const api = stubOwnerApi({
    [`GET ${tokenPath}`]: [ok({ locations, tokens: [] }), ok({ locations, tokens: [token] })],
    [`POST ${tokenPath}`]: [ok({ token, secret: null })],
  })
  const user = userEvent.setup()
  renderPage('tokens')
  const group = await screen.findByRole('group', { name: 'Allowed locations (up to 25)' })
  const choices = within(group).getAllByRole('checkbox')
  for (const choice of choices.slice(0, 25).reverse()) await user.click(choice)
  const firstChoice = within(group).getByRole('checkbox', { name: 'Synthetic location 1' })
  const lastChoice = within(group).getByRole('checkbox', { name: 'Synthetic location 26' })
  expect(lastChoice).toBeDisabled()
  await user.click(firstChoice)
  expect(lastChoice).toBeEnabled()
  await user.click(lastChoice)
  expect(firstChoice).toBeDisabled()
  await user.type(screen.getByLabelText('Token label'), token.label)
  await user.click(screen.getByRole('checkbox', { name: 'Read internal history' }))
  await user.click(screen.getByRole('checkbox', { name: 'Read location status' }))
  await user.click(screen.getByRole('checkbox', { name: 'Read internal history' }))
  await user.click(screen.getByRole('button', { name: 'Create token' }))
  expect(await screen.findByText(/This request already issued a token/)).toBeVisible()
  expect(api.requests[1]?.body).toEqual({
    label: token.label, locationIds: locations.slice(1).map(({ id }) => id), scopes: ['locations:read'],
  })
})

const hoursEntry = {
  id: evidenceId, kind: 'owned_website', sourceUrl, observedAt: grantedAt,
  facts: { metric: 'hours', state: 'present' }, eligible: true,
}

function diagnosis(hours: 'present' | 'unknown', feedbackCount = 0, averageRating: number | null = null) {
  return {
    audit: { checks: [
      { metric: 'hours', state: hours, observedAt: hours === 'present' ? grantedAt : null },
      { metric: 'contact', state: 'missing', observedAt: grantedAt },
    ] },
    feedbackAnalysis: { feedbackCount, ratedCount: feedbackCount, averageRating },
  }
}

test('records attested website evidence, retries the same request, and refreshes diagnosis after retirement', async () => {
  const firstList = deferredResponse()
  const api = stubOwnerApi({
    [`GET ${proposalsPath}`]: [ok({ items: [], nextCursor: null })],
    [`GET ${evidencePath}`]: [firstList.promise, ok([hoursEntry]), ok([])],
    [`GET ${evidencePath}/diagnosis`]: [ok(diagnosis('unknown')), ok(diagnosis('present')), ok(diagnosis('unknown'))],
    [`POST ${evidencePath}`]: [failure(503, 'UNAVAILABLE', true), ok({ id: evidenceId }, 201)],
    [`DELETE ${evidencePath}/${evidenceId}`]: [failure(403, 'FORBIDDEN'), ok({ retired: true })],
  })
  const user = userEvent.setup()
  renderPage('evidence')
  expect(screen.getByText('Loading evidence')).toBeVisible()
  firstList.resolve(ok([]))
  expect(await screen.findByText('No evidence recorded.')).toBeVisible()
  expect(await screen.findByText('No eligible proposals.')).toBeVisible()
  expect(api.requests.map(({ method, path }) => [method, path])).toEqual([
    ['GET', evidencePath], ['GET', proposalsPath],
  ])
  await user.click(screen.getByRole('button', { name: 'Show diagnosis' }))
  expect(await screen.findByText('Contact details', { selector: 'dt' })).toBeVisible()
  expect(screen.getByText('Opening hours', { selector: 'dt' }).nextElementSibling).toHaveTextContent('Unknown')
  expect(screen.getByText('Contact details', { selector: 'dt' }).nextElementSibling).toHaveTextContent('Missing')
  const save = screen.getByRole('button', { name: 'Save evidence' })
  await user.type(screen.getByLabelText('HTTPS URL where the evidence can be checked'), sourceUrl)
  fireEvent.change(screen.getByLabelText('Time observed'), { target: { value: '2026-06-01T09:00' } })
  await user.click(save)
  expect(api.requests.some(({ method }) => method === 'POST')).toBe(false)
  await user.click(screen.getByRole('checkbox', { name: /I inspected our own website or data directly/ }))
  await user.click(save)
  expect(await screen.findByText(/The operation failed/)).toBeVisible()
  expect(screen.getByLabelText('HTTPS URL where the evidence can be checked')).toHaveValue(sourceUrl)
  await user.click(save)
  expect(await screen.findByText('hours · present')).toBeVisible()
  await waitFor(() => expect(screen.getByText('Opening hours', { selector: 'dt' }).nextElementSibling).toHaveTextContent('Present'))
  expect(screen.getByText('Opening hours', { selector: 'dt' }).nextElementSibling?.querySelector('time'))
    .toHaveAttribute('datetime', grantedAt)
  expect(screen.getByLabelText('HTTPS URL where the evidence can be checked')).toHaveValue('')
  await user.click(screen.getByRole('button', { name: 'Copy ID' }))
  expect(await screen.findByRole('button', { name: 'Copied' })).toBeVisible()
  expect(await navigator.clipboard.readText()).toBe(evidenceId)
  await user.click(screen.getByRole('button', { name: 'Retire' }))
  expect(await screen.findByText(/The operation failed/)).toBeVisible()
  expect(screen.getByText('hours · present')).toBeVisible()
  expect(api.requests.filter(({ path }) => path.endsWith('/diagnosis'))).toHaveLength(2)
  await user.click(screen.getByRole('button', { name: 'Retire' }))
  expect(await screen.findByText('No evidence recorded.')).toBeVisible()
  await waitFor(() => expect(screen.getByText('Opening hours', { selector: 'dt' }).nextElementSibling).toHaveTextContent('Unknown'))
  expect(screen.queryByText(evidenceId)).not.toBeInTheDocument()
  const posts = api.requests.filter(({ method }) => method === 'POST')
  expect(posts).toHaveLength(2)
  expect(posts[0]?.body).toEqual({
    kind: 'owned_website', sourceUrl, observedAt: new Date('2026-06-01T09:00').toISOString(),
    firstParty: true, metric: 'hours', state: 'present',
  })
  expect(posts[1]?.body).toEqual(posts[0]?.body)
  expect(posts[0]?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/i)
  expect(posts[1]?.headers.get('Idempotency-Key')).toBe(posts[0]?.headers.get('Idempotency-Key'))
  expect(api.requests.every(({ headers }) => headers.get('Authorization') === `Bearer ${humanAccessToken}`)).toBe(true)
})

test('records Japanese survey and manual evidence actions without inventing an unknown rank', async () => {
  const surveyId = '88888888-8888-4888-8888-888888888888'
  const survey = {
    id: surveyId, kind: 'owned_profile', observedAt: grantedAt,
    facts: { metric: 'survey_published', state: 'missing' }, eligible: true,
  }
  const measurement = {
    id: evidenceId, kind: 'manual_first_party', sourceUrl: 'https://north.example.test/search', observedAt: grantedAt,
    facts: { keyword: '自社メニュー' }, eligible: true,
  }
  const priorMeasurement = {
    ...measurement, id: '99999999-9999-4999-8999-999999999999', sourceUrl: 'https://former.example.test/search',
    facts: { keyword: '過去のメニュー', rank: 7 }, eligible: false,
  }
  const api = stubOwnerApi({
    [`GET ${proposalsPath}`]: [ok({ items: [], nextCursor: null })],
    [`GET ${evidencePath}`]: [ok([priorMeasurement]), ok([survey, priorMeasurement]), ok([measurement, survey, priorMeasurement])],
    [`POST ${evidencePath}`]: [ok({ id: surveyId }, 201), ok({ id: evidenceId }, 201)],
  })
  const user = userEvent.setup()
  renderPage('evidence', 'ja')
  const type = await screen.findByRole('combobox', { name: '根拠の種類' })
  await user.selectOptions(type, '店舗のアンケート公開状況')
  expect(screen.getByText('クチトル内の店舗アンケートの現在の公開状況を記録します。')).toBeVisible()
  expect(screen.queryByLabelText('根拠を確認できるHTTPS URL')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '保存' }))
  expect(await screen.findByText('survey_published · missing')).toBeVisible()
  expect(api.requests.find(({ method, path }) => method === 'POST' && path === evidencePath)?.body).toEqual({ kind: 'owned_profile' })

  await user.selectOptions(type, '自社データの手動測定')
  await user.type(screen.getByLabelText('根拠を確認できるHTTPS URL'), 'https://north.example.test/search')
  fireEvent.change(screen.getByLabelText('確認した日時'), { target: { value: '2026-06-01T09:00' } })
  fireEvent.change(screen.getByLabelText('自社データの検索語'), { target: { value: '自社メニュー' } })
  await user.click(screen.getByRole('checkbox', { name: /自社サイトまたは自社データを直接確認しました/ }))
  await user.click(screen.getByRole('button', { name: '保存' }))
  const row = (await screen.findByText('自社メニュー · 不明')).closest('li')
  assert(row)
  const priorRow = screen.getByText('過去のメニュー · 7').closest('li')
  assert(priorRow)
  expect(within(priorRow).getByText('現在の登録サイトと一致しません。')).toBeVisible()
  expect(within(priorRow).getByText(priorMeasurement.sourceUrl)).toBeVisible()
  expect(within(row).getByText(measurement.sourceUrl)).toBeVisible()
  expect(within(row).getByRole('button', { name: '使用を停止' })).toBeEnabled()
  const posts = api.requests.filter(({ method }) => method === 'POST')
  expect(posts[1]?.body).toEqual({
    kind: 'manual_first_party', sourceUrl: 'https://north.example.test/search',
    observedAt: new Date('2026-06-01T09:00').toISOString(), firstParty: true, keyword: '自社メニュー', rank: null,
  })
  expect(posts[1]?.headers.get('Idempotency-Key')).not.toBe(posts[0]?.headers.get('Idempotency-Key'))
  expect(api.requests.filter(({ path }) => path.endsWith('/diagnosis'))).toHaveLength(0)
})

test('refreshing the Japanese diagnosis removes a withdrawn response and hides stale results when access is lost', async () => {
  const revokedAccess = deferredResponse()
  const api = stubOwnerApi({
    [`GET ${proposalsPath}`]: [ok({ items: [], nextCursor: null })],
    [`GET ${evidencePath}`]: [ok([])],
    [`GET ${evidencePath}/diagnosis`]: [ok(diagnosis('unknown', 1, 4.5)), ok(diagnosis('unknown')), revokedAccess.promise],
  })
  const user = userEvent.setup()
  renderPage('evidence', 'ja')
  await user.click(await screen.findByRole('button', { name: '診断を表示' }))
  const ratingLabel = await screen.findByText('平均評価', { selector: 'dt' })
  expect(ratingLabel.nextElementSibling).toHaveTextContent('4.5')
  expect(screen.getByText('共有に同意した回答', { selector: 'dt' }).nextElementSibling).toHaveTextContent('1')
  await user.click(screen.getByRole('button', { name: '診断を更新' }))
  await waitFor(() => expect(screen.getByText('平均評価', { selector: 'dt' }).nextElementSibling).toHaveTextContent('不明'))
  expect(screen.getByText('共有に同意した回答', { selector: 'dt' }).nextElementSibling).toHaveTextContent('0')
  expect(screen.getByText('評価あり', { selector: 'dt' }).nextElementSibling).toHaveTextContent('0')

  await user.click(screen.getByRole('button', { name: '診断を更新' }))
  expect(screen.getByRole('button', { name: '診断を更新' })).toBeDisabled()
  expect(screen.queryByText('平均評価', { selector: 'dt' })).not.toBeInTheDocument()
  revokedAccess.resolve(failure(403, 'FORBIDDEN'))
  expect(await screen.findByText('診断を取得できませんでした。店舗の管理権限を確認してください。')).toBeVisible()
  expect(screen.queryByText('共有に同意した回答', { selector: 'dt' })).not.toBeInTheDocument()
  const reads = api.requests.filter(({ path }) => path.endsWith('/diagnosis'))
  expect(reads).toHaveLength(3)
  expect(reads.every(({ method, headers }) => method === 'GET'
    && headers.get('Authorization') === `Bearer ${humanAccessToken}`)).toBe(true)
})

test('switching to a forbidden store clears evidence and diagnosis from the previous store', async () => {
  const otherPath = `/owner-api/v2/stores/${otherStore.id}/developer-evidence`
  const api = stubOwnerApi({
    [`GET ${proposalsPath}`]: [ok({ items: [], nextCursor: null })],
    [`GET ${evidencePath}`]: [ok([hoursEntry])],
    [`GET ${evidencePath}/diagnosis`]: [ok(diagnosis('present', 2, 4))],
    [`GET ${otherPath}`]: [failure(403, 'FORBIDDEN')],
  })
  const user = userEvent.setup()
  renderPage('evidence')
  expect(await screen.findByText(sourceUrl)).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Show diagnosis' }))
  expect(await screen.findByText('Consented responses')).toBeVisible()
  await user.click(screen.getByRole('link', { name: 'Switch to Synthetic South' }))
  expect(await screen.findByText(/The operation failed/)).toBeVisible()
  expect(screen.queryByText(sourceUrl)).not.toBeInTheDocument()
  expect(screen.queryByText(evidenceId)).not.toBeInTheDocument()
  expect(screen.queryByText('Consented responses')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Save evidence' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Refresh diagnosis' })).not.toBeInTheDocument()
  expect(api.requests.map(({ path }) => path)).toEqual([evidencePath, proposalsPath, `${evidencePath}/diagnosis`, otherPath])
})
