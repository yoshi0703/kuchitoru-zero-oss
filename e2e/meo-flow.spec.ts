import type { Page } from '@playwright/test'
import type { GridBudget } from '../src/features/meo/local-evidence-api'
import { expect, test } from './fixtures'

const STORE_ID = '22222222-2222-4222-8222-222222222222'
const dashboard = `/dashboard/stores/${STORE_ID}`
const workspace = `${dashboard}/meo/workspace`
const rankEndpoint = `**/functions/v1/meo-api/v1/stores/${STORE_ID}/rank`
const gridsEndpoint = `${rankEndpoint}/grids`

async function waitForLayoutFonts(page: Page) {
  await page.evaluate(async () => {
    // Read the new layout so it can request any additional font subsets before we wait.
    document.documentElement.getBoundingClientRect()
    await document.fonts.ready
  })
}

const capabilities = {
  serverTime: '2026-08-11T00:00:00.000Z',
  features: [
    { key: 'review_reply', title: '口コミ返信', status: 'available', releaseAt: null, executionMode: 'owner_provider', reason: null },
    { key: 'meo_rank', title: '順位チェック', status: 'available', releaseAt: null, executionMode: 'owner_provider', reason: null },
    { key: 'gbp_insights', title: 'Googleマップ分析', status: 'available', releaseAt: null, executionMode: 'native', reason: null },
    { key: 'gbp_health', title: 'プロフィール診断', status: 'available', releaseAt: null, executionMode: 'native', reason: null },
    { key: 'instagram_to_gbp', title: 'Instagram投稿の再利用', status: 'available', releaseAt: null, executionMode: 'native', reason: null },
  ],
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('kuchitoru.locale', 'ja')
  })
  await page.route('**/runtime-config.js', async (route) => {
    await route.fulfill({
      body: 'window.__KUCHITORU_RUNTIME_CONFIG__ = {}',
      contentType: 'application/javascript',
      status: 200,
    })
  })
  await page.route(`**/functions/v1/owner-api/v2/stores/${STORE_ID}/feature-capabilities`, async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      json: { success: true, data: capabilities },
      status: 200,
    })
  })
  await page.route(`**/functions/v1/meo-api/v1/stores/${STORE_ID}/connections`, async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      json: { success: true, data: [] },
      status: 200,
    })
  })
  await page.route(rankEndpoint, async (route) => {
    expect(route.request().method()).toBe('GET')
    expect(route.request().headers().authorization).toBe('Bearer e2e-owner-access-token')
    await route.fulfill({
      contentType: 'application/json',
      json: {
        success: true,
        data: [{
          id: 'rank-e2e',
          keyword: '新宿 焼肉',
          target_place_id: 'ChIJN1t_tDeuEmsRUsoyG83frY4',
          position: 8,
          competitor_positions: [{ place_id: 'ChIJcompetitor123', position: 3 }],
          source: 'owner_provider',
          observed_at: '2026-08-11T02:00:00.000Z',
          result_count: 100,
        }],
      },
      status: 200,
    })
  })
  await page.route(gridsEndpoint, async (route) => {
    expect(route.request().method()).toBe('GET')
    expect(route.request().headers().authorization).toBe('Bearer e2e-owner-access-token')
    await route.fulfill({ status: 200, json: { success: true, data: [] } })
  })
  await page.route(`${gridsEndpoint}/budget`, async (route) => {
    expect(route.request().method()).toBe('GET')
    expect(route.request().headers().authorization).toBe('Bearer e2e-owner-access-token')
    const budget: GridBudget = {
      dailyUsdMicros: null,
      reservedUsdMicros: 0,
      reservedPoints: 0,
      dailyPointLimit: 49,
      canSet: true,
    }
    await route.fulfill({ status: 200, json: { success: true, data: budget } })
  })
  await page.route(`**/functions/v1/meo-api/v1/stores/${STORE_ID}/insights`, async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      json: {
        success: true,
        data: [{
          id: 'insight-e2e',
          period_start: '2026-07-11',
          period_end: '2026-08-10',
          source: 'google_business',
          metrics: { searches: 120, views: 80, calls: 12, websiteClicks: 20, directionRequests: 15 },
          updated_at: '2026-08-11T02:00:00.000Z',
        }],
      },
      status: 200,
    })
  })
})

test('GBP pages stay paused with available rollouts and cannot initiate GBP requests', async ({ page }) => {
  const requested: string[] = []
  page.on('request', (request) => {
    if (/\/meo-api\/.*\/(reviews|review-replies|insights|health|instagram|external-writes)(?:[/?]|$)/.test(request.url())) {
      requested.push(request.url())
    }
  })
  await page.setViewportSize({ width: 1159, height: 863 })
  await page.goto(`${dashboard}/meo/review-reply`)
  for (const name of ['口コミ返信', '順位チェック', 'Googleマップ分析', 'プロフィール診断', 'Instagram投稿の再利用']) {
    await expect(page.getByRole('link').filter({ hasText: name })).toBeVisible()
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1159)
  for (const path of ['insights', 'health']) {
    await page.goto(`${dashboard}/meo/${path}`)
    await expect(page.getByText('この機能は現在利用できません。')).toBeVisible()
  }
  await page.goto(`${dashboard}/connections`)
  await expect(page.getByText('ビジネスプロフィール機能は現在停止しています。')).toBeVisible()
  await expect(page.getByRole('switch', { name: 'Googleへの返信と投稿を許可' })).toHaveCount(0)
  expect(requested).toEqual([])
})

test('Zero MEO workspace keeps every page-level start line aligned on desktop', async ({ page }) => {
  await page.setViewportSize({ width: 1159, height: 863 })
  const pages = [
    { path: 'profile', heading: 'GBP店舗情報' },
    { path: 'reviews', heading: '口コミ受信箱' },
    { path: 'posts', heading: 'GBP投稿' },
    { path: 'performance', heading: '検索順位' },
    { path: 'aio', heading: 'AIO・サイテーション' },
    { path: 'multistore', heading: '多店舗・権限' },
  ] as const

  for (const item of pages) {
    await page.goto(`${workspace}/${item.path}`)
    await expect(page.getByRole('heading', { name: item.heading, exact: true })).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'MEO管理' })).toBeVisible()

    const startLines = await page.locator('.meo-workspace-page > [data-meo-workspace-align="start"]').evaluateAll((elements) => (
      elements.map((element) => Math.round(element.getBoundingClientRect().left))
    ))
    expect(startLines.length).toBeGreaterThanOrEqual(2)
    expect(new Set(startLines).size).toBe(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1159)
  }
})

test('workspace profile and reviews fit mobile without rendering protected content', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 })
  for (const path of ['profile', 'reviews']) {
    await page.goto(`${workspace}/${path}`)
    await expect(page.getByRole('heading', { name: path === 'profile' ? 'GBP店舗情報' : '口コミ受信箱' })).toBeVisible()
    await expect(page.getByLabel('店舗名（必須）')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'GPT用JSON' })).toHaveCount(0)
    await expect(page.getByText('落ち着いて過ごせました。')).toHaveCount(0)
    await waitForLayoutFonts(page)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)

    const startLines = await page.locator('.meo-workspace-page > [data-meo-workspace-align="start"]').evaluateAll((elements) => (
      elements.map((element) => Math.round(element.getBoundingClientRect().left))
    ))
    expect(startLines.length).toBeGreaterThanOrEqual(2)
    expect(new Set(startLines).size).toBe(1)
  }
})

test('review reply flow fits a narrow mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto(`${dashboard}/meo/review-reply`)
  await expect(page.getByRole('heading', { name: '口コミ返信', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test('rank history stays available while GBP insight history stays hidden', async ({ page }) => {
  await page.setViewportSize({ width: 1159, height: 863 })
  const [rankResponses] = await Promise.all([
    Promise.all([rankEndpoint, gridsEndpoint, `${gridsEndpoint}/budget`, `${gridsEndpoint}/schedule`]
      .map((endpoint) => page.waitForResponse(endpoint))),
    page.goto(`${dashboard}/meo/rank`),
  ])
  for (const response of rankResponses) {
    const path = new URL(response.url()).pathname
    expect(response.request().method(), path).toBe('GET')
    expect(response.request().headers().authorization, path).toBe('Bearer e2e-owner-access-token')
    expect(response.status(), path).toBe(200)
  }
  await expect(page.getByLabel('日次予算（米ドル）')).toHaveValue('')
  await expect(page.getByRole('heading', { name: '過去30日の順位' })).toBeVisible()
  await expect(page.getByText('8位')).toBeVisible()
  await expect(page.getByText('3位')).toBeVisible()
  await waitForLayoutFonts(page)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1159)

  await page.setViewportSize({ width: 320, height: 720 })
  await waitForLayoutFonts(page)
  await page.goto(`${dashboard}/meo/insights`)
  await expect(page.getByText('この機能は現在利用できません。')).toBeVisible()
  await expect(page.getByText('120回')).toHaveCount(0)
  await waitForLayoutFonts(page)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test('rating-only reply drafts remain copyable even while Google writes are disabled', async ({ page }) => {
  await page.route(`**/functions/v1/meo-api/v1/stores/${STORE_ID}/review-replies/draft`, async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ generationMode: 'template', reviewComment: '' })
    await route.fulfill({ json: { success: true, data: { reply: 'ご意見ありがとうございます。', source: 'template', requiresReview: true } } })
  })
  await page.goto(`${dashboard}/meo/review-reply`)
  await expect(page.getByLabel('お客様の口コミ')).toHaveCount(0)
  await page.getByLabel('星の数').selectOption('2')
  await page.getByRole('button', { name: '返信案を作る' }).click()
  await expect(page.getByRole('button', { name: '返信案をコピー' })).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Googleへの返信準備をする' })).toHaveCount(0)
})

test('owner can disconnect a legacy Google connection without enabling GBP', async ({ page }) => {
  let connected = true
  await page.route(`**/functions/v1/meo-api/v1/stores/${STORE_ID}/connections`, async (route) => {
    const data = connected ? [{ provider: 'google_business', status: 'active' }] : []
    await route.fulfill({ json: { success: true, data } })
  })
  await page.route(`**/functions/v1/meo-api/v1/stores/${STORE_ID}/connections/google_business`, async (route) => {
    expect(route.request().method()).toBe('DELETE')
    expect(route.request().headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/u)
    connected = false
    await route.fulfill({ json: { success: true, data: { disconnected: true } } })
  })
  await page.goto(`${dashboard}/connections`)
  page.once('dialog', (dialog) => void dialog.accept())
  const disconnect = page.getByRole('button', { name: 'Googleビジネスプロフィールの接続を解除' })
  await expect(disconnect).toBeVisible()
  await disconnect.click()
  await expect(disconnect).toHaveCount(0)
  await expect(page.getByRole('switch')).toHaveCount(0)
})
