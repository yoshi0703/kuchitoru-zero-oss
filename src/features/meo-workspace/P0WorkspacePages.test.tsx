import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, expect, test, vi } from 'vitest'
import type { MeoWorkspaceRole } from './meo-workspace-api'
import {
  PerformanceWorkspacePage,
  PostWorkspacePage,
} from './P0WorkspacePages'
import { LazyGbpProfileWorkspacePage, LazyReviewInboxWorkspacePage } from './MeoWorkspaceLazyPages'

const api = vi.hoisted(() => ({
  snapshot: vi.fn(),
  list: vi.fn(),
  mutate: vi.fn(),
}))
const i18n = vi.hoisted(() => ({ locale: 'ja' as 'ja' | 'en' }))

vi.mock('../../shared/i18n', () => ({ useI18n: () => ({ locale: i18n.locale, text: (value: { ja: string; en: string }) => value[i18n.locale], formatNumber: (value: number) => new Intl.NumberFormat(i18n.locale === 'ja' ? 'ja-JP' : 'en-US').format(value) }) }))

vi.mock('./meo-workspace-api', () => ({
  getMeoWorkspaceSnapshot: api.snapshot,
  listMeoWorkspaceResource: api.list,
  mutateMeoWorkspaceResource: api.mutate,
}))

const storeId = '44444444-4444-4444-8444-444444444444'
const organizationId = '33333333-3333-4333-8333-333333333333'

function workspace(role: MeoWorkspaceRole = 'owner') {
  return {
    authorization: { organizationId, storeId, role, approvalRequired: false },
    organization: { name: 'テスト組織' },
    store: { google_place_id: 'ChIJN1t_tDeuEmsRUsoyG83frY4' },
    profile: {
      businessName: 'クチトル食堂',
      primaryCategory: 'レストラン',
      description: '地域の皆さまに毎日おいしい食事を届けるレストランです。旬の食材を使い、安心して楽しめる料理と丁寧な接客を大切にしています。ご家族でもお一人でもお気軽にご来店ください。',
      phoneNumbers: { primaryPhone: '03-0000-0000', additionalPhones: [] },
      websiteUri: 'https://example.test',
      businessHours: { monday: '10:00-18:00' },
      serviceArea: {}, attributes: { takeout: true }, openingDate: '2025-01-01',
      address: { addressLines: ['東京都新宿区1-1'], locality: '新宿区', administrativeArea: '東京都', postalCode: '100-0001' },
      specialHours: [], moreHours: [], additionalCategories: [], labels: [], languageCode: 'ja',
    },
    counts: {}, generatedAt: '2026-08-13T00:00:00.000Z',
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  i18n.locale = 'ja'
  api.snapshot.mockResolvedValue(workspace())
  api.list.mockImplementation((_storeId: string, resource: string) => {
    if (resource === 'reviews') return Promise.resolve({ items: [{ id: '55555555-5555-4555-8555-555555555555', rating: 2, review_text: '待ち時間が長かった', reviewer_display_name: '田中', language: 'ja', status: 'needs_reply', reply_history: [{ body: '旧返信', language: 'ja', created_at: '2026-08-12T00:00:00Z' }] }], nextCursor: null })
    if (resource === 'review_templates') return Promise.resolve({ items: [], nextCursor: null })
    if (resource === 'posts') return Promise.resolve({ items: [{ id: '66666666-6666-4666-8666-666666666666', topic_type: 'update', summary: '本日も営業しています。', call_to_action: 'learn_more', call_to_action_url: 'https://example.test/menu', details: { language: 'ja', event: null, offer: null }, status: 'ready', latest_revision: { revision: 2, fingerprint: 'a'.repeat(64) } }], nextCursor: null })
    return Promise.resolve({ items: [], nextCursor: null })
  })
  api.mutate.mockResolvedValue({ data: { id: '77777777-7777-4777-8777-777777777777' }, approvalRequired: false, changeRequestId: null })
  vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:test'), revokeObjectURL: vi.fn() })
})

test.each([
  [<PostWorkspacePage />, 'GBP posts', '本日も営業しています。', 'Draft and revision history', '下書き・改訂履歴'],
  [<PerformanceWorkspacePage />, 'Search rankings', 'ChIJN1t_tDeuEmsRUsoyG83frY4', 'CSV columns:', '検索順位'],
])('English locale localizes P0 chrome while preserving Japanese source content', async (page, heading, preserved, localizedChrome, absentChrome) => {
  i18n.locale = 'en'
  renderPage(page)
  expect(await screen.findByRole('heading', { name: heading })).toBeVisible()
  expect(await screen.findByRole('navigation', { name: 'Local SEO workspace' })).toBeVisible()
  expect(await screen.findByDisplayValue(preserved).catch(() => screen.findByText(preserved))).toBeVisible()
  expect(screen.getByText(localizedChrome, { exact: false })).toBeVisible()
  expect(screen.queryByText(absentChrome)).not.toBeInTheDocument()
})

test('English locale hides unknown upstream error text', async () => {
  i18n.locale = 'en'
  api.snapshot.mockRejectedValue(new Error('日本語の内部エラー'))
  renderPage(<PostWorkspacePage />)
  expect(await screen.findByText('The operation could not be completed.')).toBeVisible()
  expect(screen.queryByText('日本語の内部エラー')).not.toBeInTheDocument()
})

test.each([
  ['en', 'Loading Local SEO workspace data', 'Could not load Local SEO workspace data'],
  ['ja', 'MEO管理データを読み込んでいます', 'MEO管理データを読み込めませんでした'],
] as const)('localizes workspace loading and error states in %s', async (locale, loading, error) => {
  i18n.locale = locale
  api.snapshot.mockRejectedValueOnce(new Error('synthetic unavailable'))
  renderPage(<LazyGbpProfileWorkspacePage />)
  expect(screen.getByText(loading)).toBeVisible()
  expect(await screen.findByRole('heading', { name: error })).toBeVisible()
})

function renderPage(page: React.ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/dashboard/stores/${storeId}/meo/workspace`]}>
        <Routes><Route path="/dashboard/stores/:storeId/meo/workspace" element={page} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

test.each([
  [<LazyGbpProfileWorkspacePage />, 'GBP店舗情報'],
  [<LazyReviewInboxWorkspacePage />, '口コミ受信箱'],
])('paused workspace pages avoid profile and review content fetches or exports', async (page, heading) => {
  renderPage(page)
  expect(await screen.findByRole('heading', { name: heading })).toBeVisible()
  expect(screen.queryByText('待ち時間が長かった')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'GPT用JSON' })).not.toBeInTheDocument()
  expect(api.list.mock.calls.every(([, resource]) => resource === 'review_templates')).toBe(true)
  expect(api.mutate).not.toHaveBeenCalled()
})

test('local post drafts remain editable while media and publication readback are paused', async () => {
  renderPage(<PostWorkspacePage />)
  expect(await screen.findByText('本日も営業しています。')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '編集' }))
  expect(screen.queryByRole('button', { name: '公開確認を記録' })).not.toBeInTheDocument()
  expect(screen.queryByLabelText('画像URL')).not.toBeInTheDocument()
  expect(api.list.mock.calls.every(([, resource]) => resource === 'posts')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '改訂を保存' }))
  await waitFor(() => expect(api.mutate).toHaveBeenCalledWith(
    storeId, 'posts', 'update', expect.objectContaining({ summary: '本日も営業しています。' }),
    '66666666-6666-4666-8666-666666666666',
  ))
})

test('manual rankings can be saved and export uses no insights', async () => {
  renderPage(<PerformanceWorkspacePage />)
  expect(await screen.findByRole('heading', { name: '検索順位' })).toBeVisible()
  await screen.findByLabelText('キーワード')
  expect(api.list.mock.calls.every(([, resource]) => resource === 'rank_observations')).toBe(true)
  expect(screen.queryByText('GBPインサイト')).not.toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('キーワード'), { target: { value: '新宿 ランチ' } })
  fireEvent.change(screen.getByLabelText('順位（1〜100、圏外は空欄）'), { target: { value: '3' } })
  fireEvent.change(screen.getByLabelText('検索地点'), { target: { value: '新宿駅東口' } })
  fireEvent.click(screen.getByRole('button', { name: '順位を保存' }))
  await waitFor(() => expect(api.mutate).toHaveBeenCalledWith(storeId, 'rank_observations', 'create', expect.objectContaining({ keyword: '新宿 ランチ', rank: 3, targetPlaceId: 'ChIJN1t_tDeuEmsRUsoyG83frY4', locationLabel: '新宿駅東口', source: 'manual' })))
})

test('Analystは閲覧と出力だけで、編集・公開操作が無効になる', async () => {
  api.snapshot.mockResolvedValue(workspace('analyst'))
  renderPage(<PostWorkspacePage />)
  expect(await screen.findByText('閲覧専用')).toBeVisible()
  expect(screen.getByLabelText('本文（必須）')).toBeDisabled()
  expect(screen.getByRole('button', { name: '下書きを保存' })).toBeDisabled()
  expect(screen.queryByRole('button', { name: '公開確認を記録' })).not.toBeInTheDocument()
})

test.each([
  [<LazyGbpProfileWorkspacePage />, 'GBP profile', 'クチトル食堂'],
  [<LazyReviewInboxWorkspacePage />, 'Review inbox', '待ち時間が長かった'],
])('English workspace keeps protected source strings private while localizing the page', async (page, heading, text) => {
  i18n.locale = 'en'
  renderPage(page)
  expect(await screen.findByRole('heading', { name: heading })).toBeVisible()
  expect(screen.queryByDisplayValue(text)).not.toBeInTheDocument()
  expect(screen.queryByText(text)).not.toBeInTheDocument()
  expect(api.list.mock.calls.every(([, resource]) => resource === 'review_templates')).toBe(true)
})

test('review templates can still be authored while inbox and export are paused', async () => {
  renderPage(<LazyReviewInboxWorkspacePage />)
  expect(await screen.findByRole('heading', { name: '返信テンプレート' })).toBeVisible()
  fireEvent.change(screen.getByLabelText('名前'), { target: { value: '定型文' } })
  fireEvent.change(screen.getByLabelText('本文'), { target: { value: 'ありがとうございます。' } })
  fireEvent.click(screen.getByRole('button', { name: 'テンプレートを追加' }))
  await waitFor(() => expect(api.mutate).toHaveBeenCalledWith(
    storeId, 'review_templates', 'create',
    expect.objectContaining({ name: '定型文', body: 'ありがとうございます。' }), null,
  ))
})
