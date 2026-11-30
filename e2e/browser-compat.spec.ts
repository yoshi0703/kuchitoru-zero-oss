import { expect, test } from './fixtures'

const slug = 'browser-compat-synthetic-store'
const localizedSurveys = [
  {
    language: 'en',
    locale: 'en-US',
    title: 'Kuchitoru Zero',
    store: 'Synthetic Demo Store',
    description: 'A survey for a fictional store.',
    questions: ['What stood out on your visit?', 'What could we improve?'],
    questionCount: '2 questions · No account needed',
    heading: 'Tell us about your visit',
    start: 'Answer the survey',
    privacy: 'How your answers are used',
    privacyText: 'Your answers are used to help the store improve',
  },
  {
    language: 'ja',
    locale: 'ja-JP',
    title: 'クチトルZero',
    store: '架空のデモ店舗',
    description: '架空の店舗のアンケートです。',
    questions: ['印象に残ったことは何ですか？', '改善してほしいことはありますか？'],
    questionCount: '2問・登録不要',
    heading: 'ご来店の感想をお聞かせください',
    start: 'アンケートに答える',
    privacy: '回答データの取り扱い',
    privacyText: 'ご回答は店舗の改善と口コミ文の作成に使用します。',
  },
]

for (const survey of localizedSurveys) {
  test.describe(survey.locale, () => {
    test.use({
      locale: survey.locale,
      contextOptions: { reducedMotion: 'reduce' },
      serviceWorkers: 'block',
    })

    test('synthetic survey welcome and privacy details fit the viewport', async ({
      baseURL,
      externalRequestAttempts,
      page,
      runtimeErrors,
    }, testInfo) => {
      if (!baseURL) throw new Error('The compatibility test requires the local Vite origin')
      const endpoint = `${baseURL}/functions/v1/public-interview/stores/${slug}`
      await page.route(`${baseURL}/runtime-config.js`, (route) => route.fulfill({
        contentType: 'application/javascript',
        body: `window.__KUCHITORU_RUNTIME_CONFIG__ = ${JSON.stringify({
          supabaseUrl: baseURL,
          supabasePublishableKey: 'sb_publishable_browser_compat_fixture',
          turnstileSiteKey: '',
        })}`,
      }))
      await page.route(endpoint, async (route) => {
        expect(route.request().method()).toBe('GET')
        await route.fulfill({
          json: {
            success: true,
            data: {
              name: survey.store,
              publicSlug: slug,
              surveyRevision: 1,
              surveyConfig: {
                version: 3,
                presetId: 'restaurant',
                title: survey.heading,
                description: survey.description,
                revision: 1,
                questions: survey.questions.map((label, index) => ({
                  id: `q_${String(index + 1).padStart(12, '0')}`,
                  type: 'short_text',
                  label,
                  required: true,
                  maxLength: 120,
                })),
              },
            },
          },
        })
      })

      const response = await page.goto(`/s/${slug}`)
      expect(response?.ok()).toBe(true)
      await expect(page).toHaveURL(`${baseURL}/s/${slug}`)
      await expect(page).toHaveTitle(survey.title)
      await expect(page.locator('html')).toHaveAttribute('lang', survey.language)
      await expect(page.locator('vite-error-overlay')).toHaveCount(0)
      await expect(page.getByText(survey.store, { exact: true })).toBeInViewport({ ratio: 1 })
      await expect(page.getByText(survey.questionCount, { exact: true })).toBeInViewport({ ratio: 1 })
      await expect(page.getByRole('heading', { name: survey.heading })).toBeInViewport({ ratio: 1 })
      const start = page.getByRole('button', { name: survey.start })
      await expect(start).toBeEnabled()
      await expect(start).toBeInViewport({ ratio: 1 })

      const privacy = page.locator('summary').filter({ hasText: survey.privacy })
      const policy = page.getByText(survey.privacyText, { exact: false })
      await expect(policy).toBeHidden()
      await privacy.click()
      await expect(policy).toBeVisible()
      await privacy.click()
      await expect(policy).toBeHidden()

      const layout = await page.evaluate(async () => {
        await document.fonts.ready
        return {
          viewportWidth: window.innerWidth,
          contentWidth: document.documentElement.scrollWidth,
          touchPoints: navigator.maxTouchPoints,
        }
      })
      expect(layout.viewportWidth).toBe(page.viewportSize()?.width)
      expect(layout.contentWidth).toBeLessThanOrEqual(layout.viewportWidth)
      if (testInfo.project.use.hasTouch) expect(layout.touchPoints).toBeGreaterThan(0)
      expect(externalRequestAttempts).toEqual([])
      expect(runtimeErrors).toEqual([])

      await page.screenshot({
        animations: 'disabled',
        path: testInfo.outputPath(`browser-compat-${testInfo.project.name}-${survey.language}.png`),
        scale: 'css',
      })
    })
  })
}
