import { expect, test } from './fixtures'

const storeId = '22222222-2222-4222-8222-222222222222'
const hub = `/dashboard/stores/${storeId}/meo`
const workspace = `${hub}/workspace/profile`
const features = [
  ['review_reply', 'Review replies'],
  ['meo_rank', 'Rank tracking'],
  ['gbp_insights', 'Google Maps analytics'],
  ['gbp_health', 'Profile health check'],
  ['instagram_to_gbp', 'Reuse Instagram posts'],
] as const

test.use({
  locale: 'en-US',
  viewport: { width: 1280, height: 900 },
  colorScheme: 'light',
  reducedMotion: 'reduce',
  serviceWorkers: 'block',
})

test('English Local SEO workspace links lead to the existing route by keyboard', async ({
  page,
  externalRequestAttempts,
  runtimeErrors,
}, testInfo) => {
  const unexpected: string[] = []
  await page.route('**/functions/v1/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() === 'GET' && url.protocol === 'http:' && url.hostname === '127.0.0.1' &&
      url.pathname === `/functions/v1/owner-api/v2/stores/${storeId}/feature-capabilities`) {
      await route.fulfill({
        json: {
          success: true,
          data: {
            serverTime: '2026-10-15T12:00:00.000Z',
            features: features.map(([key, title]) => ({
              key, title, status: 'hidden', releaseAt: null, executionMode: 'native', reason: null,
            })),
          },
        },
      })
      return
    }
    unexpected.push(`${request.method()} ${url.origin}${url.pathname}`)
    await route.abort()
  })

  await page.goto('/dashboard')
  await page.getByRole('link', { name: 'Manage this store みどりカフェ' }).click()
  const sidebar = page.getByRole('complementary', { name: 'Store management navigation' })
  const growth = sidebar.getByRole('link', { name: 'Google growth', exact: true })
  await growth.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(hub)

  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  const sidebarWorkspace = sidebar.getByRole('link', { name: 'Local SEO workspace', exact: true })
  await expect(sidebarWorkspace).toBeVisible()
  await expect(sidebarWorkspace).toHaveAttribute('href', workspace)
  const hubWorkspace = page.getByRole('main').getByRole('link', { name: /^Local SEO workspace/ })
  await expect(hubWorkspace).toBeVisible()
  await expect(hubWorkspace).toHaveAttribute('href', workspace)
  await expect(hubWorkspace.locator('xpath=ancestor::li[1]')).toHaveCSS('opacity', '1')
  await expect(page.getByRole('link', { name: /MEO management|MEO workspace/ })).toHaveCount(0)

  await page.evaluate(async () => {
    document.documentElement.getBoundingClientRect()
    await document.fonts.ready
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    window.scrollTo(0, 0)
  })
  await page.screenshot({ path: testInfo.outputPath('local-seo-workspace-en.png') })

  await hubWorkspace.focus()
  await expect(hubWorkspace).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(workspace)
  await expect(page.getByRole('navigation', { name: 'Local SEO workspace', exact: true })).toBeVisible()
  expect(unexpected).toEqual([])
  expect(externalRequestAttempts).toEqual([])
  expect(runtimeErrors).toEqual([])
})
