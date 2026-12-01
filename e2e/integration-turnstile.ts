import type { Page } from '@playwright/test'

export async function installIntegrationTurnstile(page: Page, token: string) {
  await page.addInitScript((fixtureToken) => {
    if (window.location.hostname !== '127.0.0.1') return

    Object.assign(window, {
      turnstile: {
        render(_container: HTMLElement, options: { callback: (token: string) => void }) {
          queueMicrotask(() => options.callback(fixtureToken))
          return 'integration-turnstile'
        },
        remove() {},
      },
    })
  }, token)

  // The app waits for the script's load event before rendering the widget.
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', (route) =>
    route.fulfill({ body: '', contentType: 'application/javascript' }),
  )
}
