import { expect, test } from './fixtures'

const firstStoreId = '22222222-2222-4222-8222-222222222222'
const secondStoreId = '88888888-8888-4888-8888-888888888888'
const endpoint = `/functions/v1/owner-api/v2/stores/${firstStoreId}/ai-daily-calls`

const cases = [
  {
    locale: 'ja-JP', heading: 'AIの利用上限と利用状況', limit: '1日の上限（回）',
    save: '上限を保存', saved: '上限を保存しました。', switcher: '管理する店舗',
    admitted: '受け付けた件数', failed: '失敗', unconfirmed: '結果未確定',
    input: '報告された入力トークン', output: '報告された出力トークン', unreported: '報告なし',
  },
  {
    locale: 'en-US', heading: 'AI call limit and usage', limit: 'Daily limit (calls)',
    save: 'Save limit', saved: 'Limit saved.', switcher: 'Store to manage',
    admitted: 'Accepted calls', failed: 'Failed', unconfirmed: 'Unconfirmed',
    input: 'Reported input tokens', output: 'Reported output tokens', unreported: 'Unreported',
  },
]

for (const copy of cases) {
  test.describe(copy.locale, () => {
    test.use({ locale: copy.locale })

    test('sets, revisits, and removes the AI daily call limit for the current store', async ({ page }) => {
      await page.goto(`/dashboard/stores/${firstStoreId}/ai`)
      await expect(page.getByRole('heading', { name: copy.heading })).toBeVisible()
      const field = page.getByRole('spinbutton', { name: copy.limit })
      const save = page.getByRole('button', { name: copy.save })
      const value = (label: string) => page.locator('dl > div').filter({
        has: page.getByText(label, { exact: true }),
      }).getByRole('definition')

      await expect(field).toHaveValue('')
      await expect(page.locator('time[datetime="2026-08-08"]')).toHaveText('2026-08-08')
      await expect(value(copy.admitted)).toHaveText('8')
      await expect(value(copy.failed)).toHaveText('2')
      await expect(value(copy.unconfirmed)).toHaveText('3')
      await expect(value(copy.input)).toHaveText('1,200')
      await expect(value(copy.output)).toHaveText(copy.unreported)

      const mutation = () => page.waitForRequest((request) =>
        request.method() === 'PUT' && new URL(request.url()).pathname === endpoint)
      await field.fill('0')
      const pause = mutation()
      await save.click()
      expect((await pause).postDataJSON()).toEqual({ limit: 0, expectedLimit: null })
      await expect(page.getByText(copy.saved, { exact: true })).toBeVisible()

      const switcher = page.getByRole('combobox', { name: copy.switcher })
      await switcher.selectOption(secondStoreId)
      await expect(page).toHaveURL(`/dashboard/stores/${secondStoreId}/ai`)
      await expect(field).toHaveValue('7')
      await expect(value(copy.admitted)).toHaveText('1')
      await expect(value(copy.input)).toHaveText(copy.unreported)
      await expect(value(copy.output)).toHaveText('24')

      await switcher.selectOption(firstStoreId)
      await expect(page).toHaveURL(`/dashboard/stores/${firstStoreId}/ai`)
      await expect(field).toHaveValue('0')
      await field.fill('')
      const remove = mutation()
      await save.click()
      expect((await remove).postDataJSON()).toEqual({ limit: null, expectedLimit: 0 })
      await expect(page.getByText(copy.saved, { exact: true })).toBeVisible()
      await page.reload()
      await expect(field).toHaveValue('')
      await expect(value(copy.unconfirmed)).toHaveText('3')
    })
  })
}
