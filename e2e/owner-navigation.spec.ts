import { expect, test } from './fixtures'

const storeId = '22222222-2222-4222-8222-222222222222'
const secondStoreId = '88888888-8888-4888-8888-888888888888'
const dashboard = `/dashboard/stores/${storeId}`
const storeName = 'みどりカフェ'
const cases = [
  {
    locale: 'ja',
    browserLocale: 'ja-JP',
    pageTitle: 'クチトルZero',
    chooseStore: '店舗を選択',
    manage: 'この店舗を管理',
    add: '店舗を追加',
    name: '店舗名',
    cancel: 'キャンセル',
    skip: '本文へ移動',
    stores: '店舗一覧',
    switchStore: '管理する店舗',
    setup: '初期設定を完了してください',
    progress: '2項目中1項目が完了',
    optional: '任意の設定',
    survey: 'アンケート編集',
    next: '次に設定',
    ai: 'AI接続',
    aiPage: 'AI接続',
    home: 'ホーム',
    editTitle: 'アンケートの見出し',
    save: '保存する',
    saved: 'アンケート設定を保存しました。公開ページにも反映されます。',
    quick: 'よく使う操作',
    share: 'QR・共有リンク',
  },
  {
    locale: 'en',
    browserLocale: 'en-US',
    pageTitle: 'Kuchitoru Zero',
    chooseStore: 'Select a store',
    manage: 'Manage this store',
    add: 'Add store',
    name: 'Store name',
    cancel: 'Cancel',
    skip: 'Skip to content',
    stores: 'Store list',
    switchStore: 'Store to manage',
    setup: 'Complete your initial setup',
    progress: '1 of 2 complete',
    optional: 'Optional setup',
    survey: 'Edit survey',
    next: 'Next step',
    ai: 'AI connection',
    aiPage: 'AI connections',
    home: 'Home',
    editTitle: 'Survey heading',
    save: 'Save',
    saved: 'Survey settings saved and published to the public page.',
    quick: 'Quick actions',
    share: 'QR & share link',
  },
] as const

test.use({ colorScheme: 'light' })

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
})

for (const copy of cases) {
  test.describe(copy.locale, () => {
    test.use({ locale: copy.browserLocale })

    test('desktop keyboard navigation opens store creation and completes the existing survey step', async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 1280, height: 900 })
      await page.goto('/dashboard')
      await expect(page).toHaveTitle(copy.pageTitle)
      await expect(page.locator('html')).toHaveAttribute('lang', copy.locale)
      await expect(page.getByRole('heading', { name: copy.chooseStore })).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      await page.screenshot({ path: testInfo.outputPath(`stores-desktop-${copy.locale}.png`) })

      await page.keyboard.press('Tab')
      await expect(page.getByRole('link', { name: copy.skip })).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(page.getByRole('main')).toBeFocused()
      await page.keyboard.press('Tab')
      const add = page.getByRole('button', { name: copy.add })
      await expect(add).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(add).toHaveAttribute('aria-expanded', 'true')
      const name = page.getByRole('textbox', { name: copy.name })
      await expect(name).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(add).toBeFocused()
      await expect(add).toHaveAttribute('aria-expanded', 'false')

      await page.keyboard.press('Tab')
      const manage = page.getByRole('link', { name: `${copy.manage} ${storeName}`, exact: true })
      await expect(manage).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(page).toHaveURL(dashboard)
      const main = page.getByRole('main')
      await expect(main.getByRole('heading', { name: copy.setup })).toBeVisible()
      await expect(main.getByText(copy.progress)).toBeVisible()
      const survey = main.getByRole('link', { name: new RegExp(`^${copy.survey}`) })
      await expect(survey).toContainText(copy.next)
      const optional = main.getByRole('region', { name: copy.optional })
      await expect(optional.getByRole('link', { name: new RegExp(`^${copy.ai}`) })).toHaveAttribute('href', `${dashboard}/ai`)
      await expect(main.locator('.owner-content__route')).toHaveCSS('opacity', '1')
      await page.evaluate(() => document.fonts.ready)
      await page.screenshot({ path: testInfo.outputPath(`setup-desktop-${copy.locale}.png`) })

      await page.getByRole('link', { name: copy.skip }).press('Enter')
      await expect(main).toBeFocused()
      await survey.click()
      await expect(page).toHaveURL(`${dashboard}/survey`)
      await page.getByLabel(copy.editTitle).fill('Stream G demo')
      await page.getByRole('button', { name: copy.save, exact: true }).click()
      await expect(page.getByText(copy.saved)).toBeVisible()
      await page.getByRole('link', { name: copy.home, exact: true }).click()

      const actions = page.getByRole('navigation', { name: copy.quick })
      await expect(main.getByRole('heading', { name: storeName })).toBeVisible()
      await expect(actions.getByRole('link', { name: new RegExp(`^${copy.survey}`) })).toHaveAttribute('href', `${dashboard}/survey`)
      await expect(actions.getByRole('link', { name: new RegExp(`^${copy.ai}`) })).toHaveAttribute('href', `${dashboard}/ai`)
      await expect(main.locator('.owner-content__route')).toHaveCSS('animation-name', 'none')
      await expect(main.locator('.owner-content__route')).toHaveCSS('opacity', '1')
      await page.evaluate(() => document.fonts.ready)
      await actions.screenshot({ path: testInfo.outputPath(`quick-actions-desktop-${copy.locale}.png`) })
      await actions.getByRole('link', { name: new RegExp(`^${copy.share}`) }).click()
      await expect(page).toHaveURL(`${dashboard}/qr`)
    })

    test('mobile keeps store list, scoped switching, and optional AI reachable', async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto('/dashboard')
      await expect(page.locator('html')).toHaveAttribute('lang', copy.locale)
      await expect(page.getByRole('heading', { name: copy.chooseStore })).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      await page.screenshot({ path: testInfo.outputPath(`stores-mobile-${copy.locale}.png`) })
      await page.getByRole('button', { name: copy.add }).click()
      await expect(page.getByRole('textbox', { name: copy.name })).toBeFocused()
      await page.getByRole('button', { name: copy.cancel }).click()
      await expect(page.getByRole('button', { name: copy.add })).toBeFocused()
      await page.getByRole('link', { name: `${copy.manage} ${storeName}`, exact: true }).click()

      const main = page.getByRole('main')
      await expect(main.getByRole('heading', { name: copy.setup })).toBeVisible()
      await expect(main.locator('.owner-content__route')).toHaveCSS('opacity', '1')
      await page.evaluate(() => document.fonts.ready)
      await page.screenshot({ path: testInfo.outputPath(`setup-mobile-${copy.locale}.png`) })
      const optional = main.getByRole('region', { name: copy.optional })
      await optional.getByRole('link', { name: new RegExp(`^${copy.ai}`) }).click()
      await expect(page).toHaveURL(`${dashboard}/ai`)
      await expect(main.getByRole('heading', { name: copy.aiPage, exact: true })).toBeVisible()

      const storeList = page.getByRole('banner').getByRole('link', { name: copy.stores, exact: true })
      await expect(storeList).toBeVisible()
      const box = await storeList.boundingBox()
      expect(box?.height).toBeGreaterThanOrEqual(44)
      const switcher = page.getByRole('combobox', { name: copy.switchStore })
      await switcher.selectOption(secondStoreId)
      await expect(page).toHaveURL(`/dashboard/stores/${secondStoreId}/ai`)
      await expect(switcher).toHaveValue(secondStoreId)

      await page.setViewportSize({ width: 280, height: 653 })
      await expect(storeList).toBeInViewport()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(280)
      await storeList.click()
      await expect(page).toHaveURL('/dashboard')
      await expect(page.getByRole('heading', { name: copy.chooseStore })).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(280)
    })
  })
}

test('the existing account language setting carries through the store list and after reload', async ({ page }) => {
  await page.goto('/dashboard')
  await page.getByRole('link', { name: 'アカウント', exact: true }).click()
  await page.getByRole('button', { name: 'English', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await page.getByRole('link', { name: 'Store list', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Select a store' })).toBeVisible()
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page.getByRole('heading', { name: 'Select a store' })).toBeVisible()
})
