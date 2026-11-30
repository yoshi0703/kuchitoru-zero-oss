import { expect, test } from './fixtures'

const store = '22222222-2222-4222-8222-222222222222'
const revision = 'aa000000-0000-4000-8000-000000000001'
const destination = 'aa000000-0000-4000-8000-000000000002'
const receiptId = 'aa000000-0000-4000-8000-000000000003'
const settingsVersion = '2026-11-30T11:22:33.123456+00:00'
const endpoint = `**/functions/v1/meo-api/v1/stores/${store}/local-audit`

for (const locale of ['ja', 'en'] as const) {
  test(`owner explicitly records and reopens a synthetic local audit (${locale})`, async ({ page, externalRequestAttempts, runtimeErrors }, testInfo) => {
    const japanese = locale === 'ja'
    await page.setViewportSize(japanese ? { width: 390, height: 844 } : { width: 1280, height: 900 })
    await page.addInitScript((language) => localStorage.setItem('kuchitoru.locale', language), locale)
    let recorded = false
    let posts = 0
    const consent = japanese
    const receipt = { id: receiptId, completedAt: settingsVersion, revision, notificationRequested: consent }
    await page.route(endpoint, (route) => route.fulfill({ json: { success: true, data: {
      canEdit: true, evaluatedAt: settingsVersion, editor: { revision, settingsVersion, settingsToConfirm: null,
        nap: {}, jsonLd: null, verifySettings: false }, snapshot: null, checks: [], externalChecks: [{ check: 'ai_visibility', status: 'unknown' }],
    } } }))
    await page.route(`${endpoint}/runs`, async (route) => {
      const request = route.request()
      expect(request.headers().authorization).toBe('Bearer e2e-owner-access-token')
      if (request.method() === 'GET') {
        await route.fulfill({ json: { success: true, data: {
          revision, settingsVersion, receipt: recorded ? receipt : null,
          destinations: recorded ? [] : [{ id: destination, host: 'recipient.example.test' }],
        } } })
      } else {
        expect(request.method()).toBe('POST')
        expect(request.headers()['idempotency-key']).toBeTruthy()
        expect(request.postDataJSON()).toEqual({ revision, settingsVersion, confirmed: consent, destinationId: consent ? destination : null })
        posts += 1
        recorded = true
        await route.fulfill({ json: { success: true, data: receipt } })
      }
    })
    const open = page.getByRole('button', { name: japanese ? '記録を確認・作成' : 'View or record this audit' })
    const submit = page.getByRole('button', { name: japanese ? '診断を実行して記録' : 'Run and record audit' })
    const section = page.getByRole('region', { name: japanese ? '診断の記録' : 'Audit record' })
    await page.goto(`/dashboard/stores/${store}/meo/local-audit`)
    await open.click()
    const dropdown = section.getByRole('combobox')
    await expect(dropdown).toHaveValue('')
    await expect(section.getByRole('checkbox')).toHaveCount(0)
    if (consent) {
      await dropdown.selectOption(destination)
      await expect(submit).toBeDisabled()
      await section.getByRole('checkbox').check()
    }
    await expect(submit).toBeEnabled()
    expect(posts).toBe(0)
    await section.screenshot({ path: testInfo.outputPath(`record-audit-${locale}.png`) })
    await submit.click()
    await expect(section.getByRole('status')).toContainText(japanese ? '診断の記録日時' : 'Audit recorded')
    await page.reload()
    await open.click()
    await expect(section.getByRole('status')).toContainText(japanese ? '配信を依頼しました' : 'Audit recorded')
    await expect(submit).toHaveCount(0)
    expect(posts).toBe(1)
    expect(externalRequestAttempts).toEqual([])
    expect(runtimeErrors).toEqual([])
  })
}
