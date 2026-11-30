import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { installPublicInterviewMock } from './mock-api'

const store = '22222222-2222-4222-8222-222222222222'
const complaint = 'fc000000-0000-4000-8000-000000000051'
const member = 'fc000000-0000-4000-8000-000000000005'
const endpoint = `**/functions/v1/owner-api/v2/stores/${store}/feedback-complaints`
const history = `/dashboard/stores/${store}/interviews`

const labels = {
  en: { title: 'Complaint follow-up', theme: 'Wait time', assignee: 'Assignee', save: 'Save assignment', saved: 'Assignment updated.' },
  ja: { title: 'ご意見への対応', theme: '待ち時間', assignee: '担当者', save: '担当者を保存', saved: '担当者を更新しました。' },
}

async function openSurvey(page: Page) {
  await page.goto('/s/e2e-store')
  await page.getByTestId('interview-start').click()
  await page.getByLabel('初めて', { exact: true }).click()
  await page.getByTestId('question-next').click()
  await page.getByTestId('rating-4').click()
  await page.getByTestId('question-next').click()
  await page.getByLabel(/利用したメニュー・サービス/).fill('架空のお茶セット')
  await page.getByTestId('question-next').click()
  await page.getByLabel(/今回、特に印象に残ったこと/).fill('丁寧な説明でした。')
  await page.getByTestId('question-next').click()
  await page.getByRole('textbox', { name: /改善してほしいこと/ }).fill('待ち時間が長かったです。')
}

for (const locale of ['en', 'ja'] as const) {
  test(`store manager assigns and clears a synthetic complaint (${locale})`, async ({ page }) => {
    const copy = labels[locale]
    if (locale === 'ja') await page.setViewportSize({ width: 390, height: 844 })
    await page.addInitScript((language) => localStorage.setItem('kuchitoru.locale', language), locale)
    const original = locale === 'en' ? 'We waited too long for our fictional tea.' : '架空のお茶の待ち時間が長かったです。'
    let assignee: string | null = null
    const saved: unknown[] = []
    await page.route(endpoint, async (route) => {
      expect(route.request().method()).toBe('GET')
      await route.fulfill({ json: { success: true, data: {
        complaints: [{ id: complaint, receivedAt: '2026-12-01T05:00:00+00:00', answer: original, theme: 'wait_time', assigneeId: assignee }],
        members: [{ id: member, label: 'team-fixture@example.test' }],
        nextCursor: null,
      } } })
    })
    await page.route(`${endpoint}/${complaint}/assignment`, async (route) => {
      expect(route.request().method()).toBe('PUT')
      expect(route.request().headers().authorization).toBe('Bearer e2e-owner-access-token')
      expect(route.request().headers()['idempotency-key']).toBeTruthy()
      const payload = route.request().postDataJSON()
      saved.push(payload)
      assignee = payload.assigneeId
      await route.fulfill({ json: { success: true, data: { assigneeId: assignee } } })
    })

    await page.goto(history)
    await page.getByRole('link', { name: copy.title }).focus()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(`${history}/complaints`)
    await expect(page.locator('.owner-topbar')).toContainText(copy.title)
    await expect(page.getByRole('heading', { name: copy.title })).toBeVisible()
    await expect(page.getByRole('heading', { name: copy.theme })).toBeVisible()
    await expect(page.getByText(original)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      await page.evaluate(() => document.documentElement.clientWidth),
    )
    const select = page.getByLabel(copy.assignee, { exact: true })
    const save = page.getByRole('button', { name: copy.save })
    await expect(select.getByRole('option')).toHaveCount(2)
    await expect(save).toBeDisabled()
    await select.selectOption(member)
    await save.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByText(copy.saved)).toBeVisible()
    await expect(select).toHaveValue(member)
    await expect(save).toBeDisabled()
    await select.selectOption('')
    await save.click()
    await expect(select).toHaveValue('')
    await expect(save).toBeDisabled()
    expect(saved).toEqual([
      { assigneeId: member, expectedAssigneeId: null },
      { assigneeId: null, expectedAssigneeId: member },
    ])
  })
}

test('visitor can decline internal follow-up while giving Developer API permission', async ({ page }) => {
  const fixture = await installPublicInterviewMock(page)
  await openSurvey(page)
  const improvement = page.getByRole('group', { name: '店舗内での改善への利用（任意）' })
  await improvement.getByRole('combobox').selectOption('q_000000000005')
  await expect(improvement.getByRole('checkbox')).not.toBeChecked()
  await page.getByRole('checkbox', { name: /開発者API利用者に/ }).check()
  await page.getByTestId('profile-submit').click()
  await expect(page.getByTestId('review-editor')).toBeVisible()
  expect(fixture.survey).toHaveProperty('developerConsent', { version: 1, allow: true })
  expect(fixture.survey).not.toHaveProperty('complaintConsent')
})

test('visitor can agree to internal follow-up independently and review their choice', async ({ page }) => {
  await installPublicInterviewMock(page)
  const receipt = 'a'.repeat(64)
  let submitted: unknown
  await page.route('**/functions/v1/public-interview/sessions/*/turns', async (route) => {
    submitted = route.request().postDataJSON()
    await route.fulfill({ json: { success: true, data: {
      answerSaved: true, maxTurns: 8, next: { kind: 'ready_for_review' }, turnCount: 0,
      complaintWithdrawalReceipt: receipt,
    } } })
  })
  await page.route('**/functions/v1/public-interview/complaint-consent/withdraw', async (route) => {
    expect(route.request().postDataJSON()).toEqual({ receipt })
    await route.fulfill({ json: { success: true, data: { withdrawn: true } } })
  })
  await openSurvey(page)
  const improvement = page.getByRole('group', { name: '店舗内での改善への利用（任意）' })
  const selector = improvement.getByRole('combobox')
  await selector.selectOption('q_000000000004')
  await improvement.getByRole('checkbox').check()
  await selector.selectOption('q_000000000005')
  await expect(improvement.getByRole('checkbox')).not.toBeChecked()
  await improvement.getByRole('checkbox').check()
  await page.getByRole('textbox', { name: /改善してほしいこと/ }).fill('待ち時間が長く、案内も遅かったです。')
  await expect(improvement.getByRole('checkbox')).not.toBeChecked()
  await improvement.getByRole('checkbox').check()
  await expect(page.getByRole('checkbox', { name: /開発者API利用者に/ })).not.toBeChecked()
  await page.getByTestId('profile-submit').click()
  await expect(page.getByTestId('review-editor')).toBeVisible()
  expect(submitted).toHaveProperty('complaintConsent', { version: 1, allow: true, questionId: 'q_000000000005' })
  expect(submitted).not.toHaveProperty('developerConsent')
  await page.getByRole('link', { name: '店舗改善への回答利用を停止する' }).click()
  await page.getByRole('button', { name: '店舗改善への回答利用を停止', exact: true }).click()
  await expect(page.getByText('店舗改善への回答利用を停止しました。')).toBeVisible()
})
