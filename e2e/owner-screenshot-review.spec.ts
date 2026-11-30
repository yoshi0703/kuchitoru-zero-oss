import { writeFile } from 'node:fs/promises'
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'

const storeId = '22222222-2222-4222-8222-222222222222'
const store = 'みどりカフェ'
const dashboard = `/dashboard/stores/${storeId}`
const ownerApi = '/functions/v1/owner-api/v2'
const meoApi = `/functions/v1/meo-api/v1/stores/${storeId}`
const sampleDate = '2026-10-15T12:00:00.000Z'
const sampleWebsite = 'https://midori-cafe.example.test'
const gridRunId = 'cafe-grid-sample'
const tariff = { usdMicros: 1000, totalUsdMicros: 9000, reference: 'Synthetic test tariff' }
const grid = {
  id: gridRunId,
  spec: {
    keyword: 'sample café', size: 3, spacingM: 500, latitude: 10, longitude: -20,
    source: 'dataforseo_google_maps_organic', depth: 100,
  },
  targetPlaceId: 'SyntheticCafePlace',
  pointCount: 9,
  observedCount: 7,
  pendingCount: 0,
  createdAt: sampleDate,
  expiresAt: '2026-10-15T13:00:00.000Z',
  tariff,
}
const provenance = { basis: 'owner_attestation', timestamp: sampleDate, unknown: false }
const ownSource = { ...provenance, source: 'owner_entered_nap' }
const schemaSource = { ...provenance, source: 'owner_supplied_jsonld' }
const nap = { name: store, website: sampleWebsite }
const cases = [
  {
    id: 'en-desktop', locale: 'en-US', lang: 'en', width: 1280, height: 900, mobile: false,
    survey: 'Survey heading', saveSurvey: 'Save',
    gridHeading: 'Geo-grid rank tracking', gridLabel: 'Grid measurement points',
    gridUnknown: '3, 3 · Submission unknown', gridNotFound: '1, 3 · Not observed',
    audit: 'Local SEO and AIO audit', auditFindings: 'Audit findings',
    evidence: 'Developer API evidence', evidenceKind: 'Evidence type',
    tokens: 'Developer API tokens', manageTokens: 'Manage tokens', tokenLabel: 'Token label',
    issueToken: 'Create token', noTokens: 'No tokens issued.',
  },
  {
    id: 'ja-mobile', locale: 'ja-JP', lang: 'ja', width: 390, height: 844, mobile: true,
    survey: 'アンケートの見出し', saveSurvey: '保存する',
    gridHeading: '検索順位のジオグリッド', gridLabel: 'グリッド計測地点',
    gridUnknown: '3, 3 · 送信結果不明', gridNotFound: '1, 3 · 結果内に未確認',
    audit: 'ローカル SEO・AIO 監査', auditFindings: '監査結果',
    evidence: '開発者APIの根拠データ', evidenceKind: '根拠の種類',
    tokens: '開発者APIトークン', manageTokens: 'トークンを管理', tokenLabel: 'トークン名',
    issueToken: 'トークンを発行', noTokens: '発行済みのトークンはありません。',
  },
] as const

function apiFixtures() {
  const values = [8, 5, null, 4, 2, 6, null, 7, null]
  const points = values.map((position, i) => {
    const observed = i !== 6 && i !== 8
    return {
      row: Math.floor(i / 3), column: i % 3,
      latitude: 10 + (1 - Math.floor(i / 3)) * 0.0045,
      longitude: -20 + (i % 3 - 1) * 0.0045,
      status: observed ? 'completed' : i === 8 ? 'attention_required' : 'failed',
      errorCode: null, position, observedAt: observed ? sampleDate : null,
      providerTaskId: observed ? `synthetic-grid-point-${i + 1}` : null,
      organicResults: observed ? 12 : null, previousPosition: null,
      previousObservedAt: null, previousProviderTaskId: null, previousOrganicResults: null,
      change: null,
    }
  })
  return new Map<string, unknown>([
    [`${ownerApi}/stores/${storeId}/feature-capabilities`, {
      serverTime: sampleDate,
      features: [
        { key: 'meo_rank', title: '順位チェック', status: 'available', releaseAt: null, executionMode: 'owner_provider', reason: null },
        ...['review_reply', 'gbp_insights', 'gbp_health', 'instagram_to_gbp'].map((key) => ({
          key, title: key, status: 'hidden', releaseAt: null, executionMode: 'native', reason: null,
        })),
      ],
    }],
    [`${meoApi}/rank`, [{
      id: 'synthetic-rank-observation', keyword: 'sample café', target_place_id: 'SyntheticCafePlace',
      position: 5, competitor_positions: [], source: 'manual', observed_at: sampleDate, result_count: 12,
    }]],
    [`${meoApi}/rank/grids/budget`, {
      dailyUsdMicros: 25000, reservedUsdMicros: 9000, reservedPoints: 9, dailyPointLimit: 49, canSet: true,
    }],
    [`${meoApi}/rank/grids`, [grid]],
    [`${meoApi}/rank/grids/${gridRunId}`, { ...grid, previousRun: null, points }],
    [`${meoApi}/local-audit`, {
      evaluatedAt: sampleDate,
      canEdit: true,
      editor: {
        revision: 'synthetic-audit-revision', settingsVersion: 'synthetic-settings-v1',
        settingsToConfirm: { name: store, address: null, website: sampleWebsite },
        nap, jsonLd: { '@context': 'https://schema.org', '@type': 'CafeOrCoffeeShop', name: store, url: sampleWebsite },
        verifySettings: false,
      },
      snapshot: { recordId: 'synthetic-audit-revision', schemaType: 'CafeOrCoffeeShop', provenance: schemaSource },
      checks: [
        { field: 'name', owned: { value: store, provenance: ownSource }, jsonLdValue: store, status: 'match' },
        { field: 'address', owned: null, jsonLdValue: null, status: 'unknown' },
        { field: 'phone', owned: null, jsonLdValue: null, status: 'unknown' },
        { field: 'website', owned: { value: sampleWebsite, provenance: ownSource }, jsonLdValue: sampleWebsite, status: 'match' },
      ],
      externalChecks: ['live_website_jsonld', 'search_indexing', 'external_citations', 'ai_visibility'].map((check) => ({
        check, status: 'unknown', provenance: { basis: null, source: null, timestamp: null, unknown: true },
      })),
    }],
    [`${ownerApi}/developer-tokens`, { locations: [{ id: storeId, name: store }], tokens: [] }],
    [`${ownerApi}/stores/${storeId}/developer-evidence`, [{
      id: '11111111-1111-4111-8111-111111111111', kind: 'owned_website',
      sourceUrl: `${sampleWebsite}/about`, observedAt: sampleDate,
      facts: { metric: 'hours', state: 'present' }, eligible: true,
    }]],
  ])
}

async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible()
  for (let step = 0; step < 100; step += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return
    await page.keyboard.press('Tab')
  }
  await expect(target).toBeFocused()
}

async function followLink(page: Page, path: string, link = page.locator(`a[href="${path}"]:visible`).first()) {
  await tabTo(page, link)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL((url) => url.pathname === path)
}

for (const copy of cases) {
  test.describe(copy.id, () => {
    test.use({
      locale: copy.locale, viewport: { width: copy.width, height: copy.height },
      deviceScaleFactor: 1, isMobile: copy.mobile, hasTouch: copy.mobile,
      serviceWorkers: 'block', colorScheme: 'light', reducedMotion: 'reduce',
      timezoneId: copy.mobile ? 'Asia/Tokyo' : 'UTC',
    })
    test('captures owner routes with a read-only synthetic API and keyboard checks', async ({
      page, context, baseURL, externalRequestAttempts, runtimeErrors,
    }, testInfo) => {
      test.setTimeout(120_000)
      if (!baseURL) throw new Error('Expected a local Vite base URL')
      const origin = new URL(baseURL).origin
      const unexpected: string[] = []
      const requested = new Set<string>()
      const responses = apiFixtures()
      const screenshots = []

      await context.route('**/*', async (route) => {
        const url = new URL(route.request().url())
        if (url.origin === origin) return route.fallback()
        unexpected.push(`${route.request().method()} ${url.origin}${url.pathname}`)
        await route.abort()
      })
      await context.routeWebSocket('**', (socket) => {
        const url = new URL(socket.url())
        if (url.origin.replace(/^ws/, 'http') === origin) socket.connectToServer()
        else {
          unexpected.push(`WebSocket ${url.origin}${url.pathname}`)
          void socket.close()
        }
      })
      await page.route('**/functions/v1/**', async (route) => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.origin === origin && request.method() === 'GET' && responses.has(url.pathname)) {
          requested.add(url.pathname)
          await route.fulfill({ json: { success: true, data: responses.get(url.pathname) } })
          return
        }
        unexpected.push(`${request.method()} ${url.origin}${url.pathname}`)
        await route.abort()
      })

      async function capture(id: string, keyboard: string) {
        await expect(page.locator('html')).toHaveAttribute('lang', copy.lang)
        await expect(page.locator('vite-error-overlay')).toHaveCount(0)
        const size = await page.evaluate(async () => {
          document.documentElement.getBoundingClientRect()
          await document.fonts.ready
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
          window.scrollTo(0, 0)
          return { viewport: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }
        })
        expect(size.scroll, `Horizontal overflow on ${id}`).toBeLessThanOrEqual(size.viewport)
        const file = `owner-review-${copy.id}-${id}.png`
        await page.screenshot({ path: testInfo.outputPath(file), fullPage: true, animations: 'disabled' })
        screenshots.push({ file, route: new URL(page.url()).pathname, keyboard, ...size })
      }

      await page.goto('/dashboard')
      await followLink(page, dashboard)
      const main = page.getByRole('main')
      await followLink(page, `${dashboard}/survey`, main.locator(`a[href="${dashboard}/survey"]:visible`))
      const survey = page.getByRole('textbox', { name: copy.survey })
      await survey.fill(copy.lang === 'en' ? 'Sample café survey' : 'サンプルのカフェアンケート')
      await tabTo(page, main.getByRole('button', { name: copy.saveSurvey, exact: true }))
      await page.keyboard.press('Enter')
      await followLink(page, dashboard)
      await expect(main.getByRole('heading', { name: store })).toBeVisible()
      await expect(main.locator('.metrics-row')).toBeVisible()
      await capture('dashboard', 'Tab and Enter selected the store, saved the in-memory survey setup, and returned home')

      await followLink(page, `${dashboard}/meo`)
      await followLink(page, `${dashboard}/meo/rank`, page.getByTestId('owner-hub-meo_rank'))
      await expect(main.getByRole('heading', { name: copy.gridHeading })).toBeVisible()
      const gridGroup = main.getByRole('group', { name: copy.gridLabel })
      await expect(gridGroup.getByRole('button')).toHaveCount(9)
      const unknown = gridGroup.getByRole('button', { name: copy.gridUnknown })
      await tabTo(page, unknown)
      await page.keyboard.press('Space')
      await expect(unknown).toHaveAttribute('aria-pressed', 'true')
      const notFound = gridGroup.getByRole('button', { name: copy.gridNotFound })
      await tabTo(page, notFound)
      await page.keyboard.press('Enter')
      await expect(notFound).toHaveAttribute('aria-pressed', 'true')
      await capture('rank-grid', 'Tab, Space, and Enter selected distinct unknown and measured-not-observed cells')

      await followLink(page, `${dashboard}/meo`)
      await followLink(page, `${dashboard}/meo/local-audit`, page.getByTestId('owner-hub-local-audit'))
      await expect(main.getByRole('heading', { name: copy.audit, exact: true })).toBeVisible()
      await expect(main.getByRole('heading', { name: copy.auditFindings })).toBeVisible()
      const attest = main.locator('input[name="attested"]')
      await tabTo(page, attest)
      await page.keyboard.press('Space')
      await expect(attest).toBeChecked()
      await page.keyboard.press('Space')
      await expect(attest).not.toBeChecked()
      await capture('local-seo-audit', 'Tab and Space toggled the owner attestation without submitting it')

      await followLink(page, `${dashboard}/settings`)
      await followLink(page, `${dashboard}/developer-evidence`, page.getByTestId('owner-hub-developer-evidence'))
      await expect(main.getByRole('heading', { name: copy.evidence, exact: true })).toBeVisible()
      await expect(main.getByText(`${sampleWebsite}/about`, { exact: true })).toBeVisible()
      const evidenceKind = main.getByRole('combobox', { name: copy.evidenceKind })
      await tabTo(page, evidenceKind)
      await page.keyboard.press('End')
      await expect(evidenceKind).toHaveValue('manual_first_party')
      await page.keyboard.press('Home')
      await expect(evidenceKind).toHaveValue('owned_website')
      await capture('developer-evidence', 'Tab, End, and Home changed the evidence type without saving')

      await followLink(page, `${dashboard}/settings`)
      await followLink(page, '/account', page.getByTestId('owner-hub-account'))
      await followLink(page, '/account/developer-tokens', main.getByRole('link', { name: copy.manageTokens }))
      await expect(main.getByRole('heading', { name: copy.tokens })).toBeVisible()
      await expect(main.getByText(copy.noTokens)).toBeVisible()
      const location = main.getByRole('checkbox', { name: store, exact: true })
      await tabTo(page, main.getByRole('textbox', { name: copy.tokenLabel }))
      await page.keyboard.press('Tab')
      await expect(location).toBeFocused()
      await page.keyboard.press('Space')
      await expect(location).toBeChecked()
      await page.keyboard.press('Space')
      await expect(location).not.toBeChecked()
      await expect(main.getByRole('button', { name: copy.issueToken })).toBeDisabled()
      await capture('developer-tokens', 'Tab and Space toggled the allowed location without issuing a token')

      expect([...requested].sort()).toEqual([...responses.keys()].sort())
      expect(unexpected).toEqual([])
      expect(externalRequestAttempts).toEqual([])
      expect(runtimeErrors).toEqual([])
      await writeFile(testInfo.outputPath(`owner-review-${copy.id}-checks.json`), JSON.stringify({
        baseCommit: '8a383d34b52d6911473809d804ea9e8e2e6fead3',
        browser: page.context().browser()?.version(),
        viewport: page.viewportSize(),
        role: 'Synthetic owner', store, locale: copy.locale,
        screenshots, mockedGetRoutes: [...requested].sort(),
        unexpectedRequests: unexpected, externalRequestAttempts, runtimeErrors,
      }, null, 2) + '\n')
    })
  })
}
