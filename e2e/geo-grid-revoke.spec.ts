import { MEO_FEATURE_KEYS } from '../src/features/meo/feature-registry'
import type { GridSchedule } from '../src/features/meo/local-evidence-api'
import { expect, test } from './fixtures'

const storeId = '22222222-2222-4222-8222-222222222222'
const base = `/dashboard/stores/${storeId}`
const endpoint = `**/functions/v1/meo-api/v1/stores/${storeId}/rank/grids/schedule`
const scheduleId = '11111111-1111-4111-8111-111111111111'

test.use({ locale: 'en-US' })

for (const status of ['paused', 'hidden'] as const) {
  test(`owner can revoke the stored grid grant in Store information while Rank is ${status}`, async ({ page }) => {
    const schedule: GridSchedule = {
      id: scheduleId,
      status: 'stopped',
      stopReason: 'GRID_SCHEDULE_ROLLOUT_CHANGED',
      lastResult: null,
      keyword: 'synthetic search',
      frequency: 'daily',
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString(),
      nextOccurrenceAt: null,
      reservedRuns: 1,
      maxRuns: 5,
      pointsPerRun: 9,
      taskUsdMicros: 1000,
      tariffReference: 'Synthetic tariff',
    }
    let revoked = false
    const receipt = () => ({
      success: true,
      data: revoked ? { ...schedule, stopReason: 'GRID_SCHEDULE_REVOKED' } : schedule,
    })

    await page.route(`**/functions/v1/owner-api/v2/stores/${storeId}/feature-capabilities`, (route) =>
      route.fulfill({
        json: {
          success: true,
          data: {
            serverTime: new Date().toISOString(),
            features: MEO_FEATURE_KEYS.map((key) => ({
              key, title: key, status: key === 'meo_rank' ? status : 'hidden',
              releaseAt: null, executionMode: 'owner_provider', reason: null,
            })),
          },
        },
      }))
    await page.route(endpoint, (route) => {
      expect(route.request().method()).toBe('GET')
      expect(route.request().headers().authorization).toBe('Bearer e2e-owner-access-token')
      return route.fulfill({ json: receipt() })
    })
    await page.route(`${endpoint}/${scheduleId}`, (route) => {
      const request = route.request()
      expect(request.method()).toBe('DELETE')
      expect(request.headers().authorization).toBe('Bearer e2e-owner-access-token')
      expect(request.headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/u)
      revoked = true
      return route.fulfill({ json: receipt() })
    })

    if (status === 'hidden') await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${base}/meo/rank`)
    if (status === 'paused') {
      await expect(page.getByRole('heading', { name: 'Temporarily paused' })).toBeVisible()
    } else {
      await expect(page).toHaveURL(base)
    }
    if (status === 'hidden') {
      await page.getByRole('navigation', { name: 'Primary management menu' })
        .getByRole('link', { name: 'Settings', exact: true }).click()
      await page.getByRole('navigation', { name: 'Settings menu' })
        .getByRole('link', { name: /^Store information/ }).click()
    } else {
      await page.getByRole('complementary', { name: 'Store management navigation' })
        .getByRole('link', { name: 'Store information', exact: true }).click()
    }
    await expect(page).toHaveURL(`${base}/store`)
    const panel = page.getByRole('region', { name: 'Recurring grid measurement' })
    await expect(panel.getByText('Stopped · synthetic search · 1/5 runs reserved')).toBeVisible()
    await expect(panel.getByText('The Rank rollout changed. This authorization will stay stopped when Rank returns.')).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Approve and enable recurrence' })).toHaveCount(0)
    const revoke = panel.getByRole('button', { name: 'Revoke recurring authorization' })
    await revoke.press('Enter')
    await expect(revoke).toHaveCount(0)
    await expect(panel.getByText('Stopped · synthetic search · 1/5 runs reserved')).toBeVisible()
    expect(revoked).toBe(true)
  })
}
