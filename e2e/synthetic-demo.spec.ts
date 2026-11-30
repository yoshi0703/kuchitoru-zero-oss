import { expect, test } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

const locales = {
  en: {
    link: 'Try the synthetic demo',
    title: 'Explore the synthetic demo',
    rating: 'Rating',
    frequency: 'Visit frequency',
    preview: 'Preview sample draft',
    draft: 'Preview the sample draft',
    wording: 'Use shorter wording',
    shorter: 'I had tea and a lemon biscuit.',
    back: 'Back to survey',
    finish: 'Finish without posting',
    done: 'Sample survey complete',
    history: 'Sample response history',
    response: 'Occasional visit',
    again: 'Try another response',
    reset: 'Reset demo',
    rankingLink: 'Ranking grid',
    ranking: '3×3 ranking grid',
    unmeasured: 'Unmeasured',
    fabricated: 'Fabricated · no measurements',
    seo: 'Local SEO example',
    snapshotDate: 'October 15, 2026',
    hoursFinding: 'Saturday hours disagree',
    pickupFinding: 'Pickup directions are missing',
    pickupEvidence: 'The sample staff guide says pickup is at the counter by the entrance.',
  },
  ja: {
    link: 'サンプルデータで試す',
    title: 'サンプルデータで操作を試す',
    rating: '評価',
    frequency: '来店頻度',
    preview: 'サンプルの文案を表示',
    draft: '口コミ文案のサンプルを確認',
    wording: '短い文面を使う',
    shorter: '紅茶の案内がわかりやすかったです。',
    back: 'アンケートに戻る',
    finish: '投稿せずに終了',
    done: 'サンプルの回答が完了しました',
    history: 'サンプルの回答履歴',
    response: 'ときどき利用する',
    again: '別の回答を試す',
    reset: 'デモをリセット',
    rankingLink: '順位グリッド',
    ranking: '3×3 の順位グリッド',
    unmeasured: '未計測',
    fabricated: '架空のデータ・実測なし',
    seo: 'ローカル SEO の例',
    snapshotDate: '2026年10月15日',
    hoursFinding: '土曜日の営業時間が一致していない',
    pickupFinding: '受け取り場所の案内がない',
    pickupEvidence: 'スタッフ向けの案内例では、入口横のカウンターが受け取り場所です。',
  },
}

for (const [locale, copy] of Object.entries(locales)) {
  test(`synthetic demo stays isolated from services in ${locale}`, async ({ page, context }) => {
    await page.addInitScript((language) => {
      if (location.pathname === '/') localStorage.setItem('kuchitoru.locale', language)
      if (location.pathname === '/demo/index.html') {
        window.__KUCHITORU_RUNTIME_CONFIG__ = {
          supabaseUrl: 'https://demo-network-sentinel.invalid',
          supabasePublishableKey: 'sb_publishable_test_only',
        }
        const fail = () => { throw new Error('The demo must not access browser storage') }
        for (const property of ['localStorage', 'sessionStorage', 'indexedDB']) {
          Object.defineProperty(window, property, { get: fail })
        }
      }
    }, locale)

    await page.goto('/')
    const link = page.getByRole('link', { name: copy.link })
    await expect(link).toHaveAttribute('href', `/demo/index.html?lang=${locale}`)

    const origin = new URL(page.url()).origin
    const demoPaths = ['/demo/index.html', '/demo/demo.css', '/demo/demo.js']
    const requested = new Set<string>()
    const blocked: string[] = []
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    await context.route('**/*', async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin === origin && demoPaths.includes(url.pathname) && request.method() === 'GET') {
        requested.add(url.pathname)
        await route.continue()
      } else {
        blocked.push(`${request.method()} ${url.href}`)
        await route.abort()
      }
    })

    await link.click()
    await expect(page).toHaveURL(`${origin}/demo/index.html?lang=${locale}`)
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    await expect(page.getByRole('heading', { name: copy.title })).toBeVisible()
    await expect(page.getByRole('textbox')).toHaveCount(0)
    expect([...requested].sort()).toEqual([...demoPaths].sort())
    requested.clear()

    await test.step('Read the fictional ranking grid and Local SEO evidence without requests', async () => {
      await page.getByRole('link', { name: copy.rankingLink, exact: true }).click()
      await expect(page).toHaveURL(/#ranking-example$/)
      const ranking = page.getByRole('region', { name: copy.ranking })
      await expect(ranking.getByText(copy.fabricated, { exact: true })).toBeVisible()
      const table = ranking.getByRole('table')
      await expect(table.locator('tbody tr')).toHaveCount(3)
      await expect(table.locator('tbody td')).toHaveText([
        '8', '5', copy.unmeasured, '4', '2', '6', copy.unmeasured, '7', '10',
      ])

      await page.getByRole('link', { name: copy.seo, exact: true }).click()
      await expect(page).toHaveURL(/#local-seo-example$/)
      const seo = page.getByRole('region', { name: copy.seo })
      await expect(seo.getByText(copy.fabricated, { exact: true })).toBeVisible()
      await expect(seo.locator('time')).toHaveAttribute('datetime', '2026-10-15')
      await expect(seo.locator('time')).toHaveText(copy.snapshotDate)
      await expect(seo.getByRole('region', { name: copy.hoursFinding })).toContainText(/10:00.*09:00/)
      await expect(seo.getByRole('region', { name: copy.pickupFinding })).toContainText(copy.pickupEvidence)
      expect([...requested]).toEqual([])
      expect(blocked).toEqual([])
    })

    await page.getByLabel(copy.rating).selectOption('1')
    await page.getByLabel(copy.frequency).selectOption('sometimes')
    await page.getByRole('button', { name: copy.preview }).click()
    await expect(page.getByRole('heading', { name: copy.draft })).toBeFocused()
    await page.getByRole('button', { name: copy.wording }).click()
    await expect(page.locator('blockquote')).toContainText(copy.shorter)
    await page.getByRole('button', { name: copy.back }).click()
    await expect(page.getByLabel(copy.rating)).toHaveValue('1')
    await page.getByRole('button', { name: copy.preview }).click()
    await page.getByRole('button', { name: copy.finish }).click()
    await expect(page.getByRole('heading', { name: copy.done })).toBeFocused()
    const history = page.getByRole('complementary', { name: copy.history })
    await expect(history).toContainText('1 / 5')
    await expect(history).toContainText(copy.response)

    const otherLocale = locale === 'en' ? 'ja' : 'en'
    await page.getByRole('button', { name: otherLocale === 'ja' ? '日本語' : 'English' }).click()
    await expect(page.locator('html')).toHaveAttribute('lang', otherLocale)
    await expect(page.getByRole('complementary', { name: locales[otherLocale].history }))
      .toContainText(locales[otherLocale].response)
    await page.getByRole('button', { name: locale === 'ja' ? '日本語' : 'English' }).click()

    await page.getByRole('button', { name: copy.again }).click()
    await expect(page.getByLabel(copy.rating)).toHaveValue('4')
    await expect(history).toContainText('1 / 5')
    await page.getByRole('button', { name: copy.reset }).click()
    await expect(history).not.toContainText(copy.response)
    await page.getByRole('button', { name: copy.preview }).click()
    await page.getByRole('button', { name: copy.finish }).click()
    await expect(history).toContainText('4 / 5')
    expect([...requested]).toEqual([])

    await page.reload()
    await expect(page.getByLabel(copy.rating)).toHaveValue('4')
    await expect(history).not.toContainText('4 / 5')
    expect(blocked).toEqual([])
    expect(errors).toEqual([])
  })
}
