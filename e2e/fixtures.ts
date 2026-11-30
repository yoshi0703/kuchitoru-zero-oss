import { expect, test as base } from '@playwright/test'

interface GuardFixtures {
  externalRequestAttempts: string[]
  localRuntime: boolean
  runtimeErrors: string[]
}

interface GuardOptions {
  stubLocalRuntime: boolean
}

const loopbackHosts = new Set(['127.0.0.1', '::1', 'localhost'])

const dailyAiLimitPath = /^\/functions\/v1\/owner-api\/v2\/stores\/([0-9a-f-]{36})\/ai-daily-calls$/
const fixtureAiUsage = {
  '22222222-2222-4222-8222-222222222222': {
    utcDay: '2026-08-08', limit: null, admitted: 8, failed: 2, uncertain: 3,
    inputTokens: '1200', outputTokens: null,
  },
  '88888888-8888-4888-8888-888888888888': {
    utcDay: '2026-08-08', limit: 7, admitted: 1, failed: 0, uncertain: 0,
    inputTokens: null, outputTokens: '24',
  },
} as const

function validAiLimit(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100000)
}

function sanitizedRequestTarget(rawUrl: string) {
  const url = new URL(rawUrl)
  return `${url.origin}${url.pathname}`
}

export const test = base.extend<GuardFixtures & GuardOptions>({
  stubLocalRuntime: [true, { option: true }],
  externalRequestAttempts: [
    async ({ context }, use) => {
      const attempts = [] as string[]

      await context.route('**/*', async (route) => {
        const url = new URL(route.request().url())
        if (
          (url.protocol === 'http:' || url.protocol === 'https:') &&
          !loopbackHosts.has(url.hostname)
        ) {
          attempts.push(sanitizedRequestTarget(url.href))
          await route.fulfill({
            body: 'External network access is disabled by the E2E harness',
            contentType: 'text/plain',
            status: 418,
          })
          return
        }

        await route.continue()
      })

      await use(attempts)
      expect(attempts, 'E2E tests must not contact real external services').toEqual(
        [],
      )
    },
    { auto: true },
  ],
  localRuntime: [
    async ({ page, stubLocalRuntime }, use) => {
      if (stubLocalRuntime) {
        await page.route('**/runtime-config.js', async (route) => {
          await route.fulfill({
            body: 'window.__KUCHITORU_RUNTIME_CONFIG__ = {}',
            contentType: 'application/javascript',
            status: 200,
          })
        })
        await page.route('**/functions/v1/meo-api/v1/stores/*/rank/grids/schedule', async (route) => {
          if (route.request().method() !== 'GET') return route.fallback()
          await route.fulfill({ json: { success: true, data: null } })
        })
        await page.route('**/functions/v1/owner-api/v2/stores/*/feature-capabilities', async (route) => {
          await route.fulfill({
            contentType: 'application/json',
            json: {
              success: true,
              data: {
                serverTime: '2026-08-11T00:00:00.000Z',
                features: [],
              },
            },
            status: 200,
          })
        })
        // Keep BYOK settings isolated per test page and per fixture store.
        const dailyLimits = new Map<string, number | null>(
          Object.entries(fixtureAiUsage).map(([storeId, usage]) => [storeId, usage.limit]),
        )
        await page.route(
          (url) => loopbackHosts.has(url.hostname) && dailyAiLimitPath.test(url.pathname),
          async (route) => {
            const request = route.request()
            const storeId = new URL(request.url()).pathname.match(dailyAiLimitPath)?.[1]
            const method = request.method()
            if (!storeId || !Object.hasOwn(fixtureAiUsage, storeId) || (method !== 'GET' && method !== 'PUT')) {
              await route.fallback()
              return
            }
            expect(await request.headerValue('authorization')).toBe('Bearer e2e-owner-access-token')
            if (method === 'PUT') {
              const input = request.postDataJSON() as { limit?: unknown; expectedLimit?: unknown }
              expect(Object.keys(input).sort()).toEqual(['expectedLimit', 'limit'])
              expect(await request.headerValue('idempotency-key')).toMatch(/^[0-9a-f-]{36}$/)
              if (!validAiLimit(input.limit) || input.expectedLimit !== dailyLimits.get(storeId)) {
                throw new Error('Unexpected AI limit mutation for the selected fixture store')
              }
              dailyLimits.set(storeId, input.limit)
            }
            const usage = fixtureAiUsage[storeId as keyof typeof fixtureAiUsage]
            await route.fulfill({ json: { success: true, data: { ...usage, limit: dailyLimits.get(storeId) } } })
          },
        )
        await page.route(
          (url) => loopbackHosts.has(url.hostname) &&
            /^\/functions\/v1\/owner-api\/v2\/stores\/[^/]+\/developer-proposals$/.test(url.pathname),
          async (route) => {
            if (route.request().method() !== 'GET') {
              await route.fallback()
              return
            }
            await route.fulfill({
              json: { success: true, data: { items: [], nextCursor: null } },
              status: 200,
            })
          },
        )
      }

      await use(stubLocalRuntime)
    },
    { auto: true },
  ],
  runtimeErrors: [
    async ({ page }, use) => {
      const errors = [] as string[]
      page.on('console', (message) => {
        if (message.type() === 'error') {
          errors.push(message.text())
        }
      })
      page.on('pageerror', (error) => errors.push(error.message))

      await use(errors)
      expect(errors, 'The browser must not emit runtime errors').toEqual([])
    },
    { auto: true },
  ],
})

export { expect } from '@playwright/test'
