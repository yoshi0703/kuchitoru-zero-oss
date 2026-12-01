import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { chromium, expect } from '@playwright/test'

assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
const [phase, source, stateFile, sha] = process.argv.slice(2)
assert.ok(['v1-create', 'v2-verify', 'restored-verify'].includes(phase))
const isUpdated = phase === 'v2-verify'
const bundle = parseEnv(await readFile(join(source, 'deploy/self-hosted/supabase/.env'), 'utf8'))
const web = 'http://127.0.0.1:3000'
const gateway = 'http://127.0.0.1:8000'
assert.equal(bundle.SITE_URL, web)
assert.equal(bundle.SUPABASE_PUBLIC_URL, gateway)
const key = bundle.SUPABASE_PUBLISHABLE_KEY
const adminKey = bundle.SERVICE_ROLE_KEY
assert.ok(key && adminKey)
const ownerApi = '/functions/v1/owner-api'
const publicApi = '/functions/v1/public-interview'
const state = phase === 'v1-create' ? {} : JSON.parse(await readFile(stateFile, 'utf8'))

async function request(path, { token, apiKey = key, visitor, method, body, status = 200, schema = false } = {}) {
  const response = await fetch(gateway + path, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: {
      Origin: web,
      apikey: apiKey,
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(visitor && { 'X-Interview-Token': visitor }),
      ...(schema && { 'Accept-Profile': 'api', 'Content-Profile': 'api' }),
      ...(body && { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }),
    },
    body: body && JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(100_000),
  })
  assert.equal(response.status, status, `${phase}: ${path.split('?')[0].replace(/[0-9a-f-]{36}/gi, '<id>')}`)
  return response.json()
}

async function user() {
  const fixture = { email: `upgrade-${randomUUID()}@example.invalid`, password: randomBytes(32).toString('base64url') }
  await request('/auth/v1/admin/users', {
    apiKey: adminKey, token: adminKey, status: 200, body: { ...fixture, email_confirm: true },
  })
  return fixture
}

const browser = await chromium.launch()
async function pageFor(locale = 'en-US') {
  const page = await browser.newPage({ baseURL: web, locale })
  await page.addInitScript(() => {
    globalThis.turnstile = {
      render(_container, options) {
        queueMicrotask(() => options.callback('compose-local-auth-challenge'))
        return 'compose-local-widget'
      },
      remove() {},
    }
  })
  await page.route('**/*', (route) => {
    const { origin } = new URL(route.request().url())
    if (origin === 'https://challenges.cloudflare.com') {
      return route.fulfill({ body: '', contentType: 'application/javascript' })
    }
    return [web, gateway].includes(origin) ? route.continue() : route.abort()
  })
  return page
}

async function login(fixture) {
  const page = await pageFor()
  await page.goto('/login')
  await page.getByLabel('Email address').fill(fixture.email)
  await page.getByLabel('Password', { exact: true }).fill(fixture.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/, { timeout: 30_000 })
  const token = await page.evaluate(() => {
    const authKey = Object.keys(localStorage).find((value) => value.startsWith('sb-') && value.endsWith('-auth-token'))
    return JSON.parse(localStorage.getItem(authKey) ?? 'null')?.access_token
  })
  assert.ok(token, 'Browser sign-in must issue a real Auth session')
  return { page, token }
}

const stores = '/v2/stores'
const marker = 'Synthetic legacy survey answer'
async function submit(slug, captcha, text, rating, shared = false) {
  const { data: session } = await request(publicApi + '/sessions', {
    status: 201, body: { publicSlug: slug, locale: 'en', turnstileToken: captcha },
  })
  const written = session.surveyConfig.questions.find(({ type }) => type === 'long_text')
  assert.ok(written, 'The published form must contain a written question')
  const answers = Object.fromEntries(session.surveyConfig.questions.flatMap(({ id, required, type, role, options }) => {
    if (!required && role !== 'rating' && id !== written.id) return []
    let value
    if (type === 'rating_5') value = rating
    else if (type === 'single_choice') value = options[0].value
    else if (type === 'multi_choice') value = [options[0].value]
    else if (type === 'short_text' || type === 'long_text') value = id === written.id ? text : 'Synthetic service'
    else throw new Error('Unexpected required question type')
    return [[id, { type, value }]]
  }))
  const { data } = await request(`${publicApi}/sessions/${session.sessionId}/turns`, {
    visitor: session.sessionToken,
    body: {
      kind: 'survey', surveyRevision: session.surveyRevision, answers,
      ...(shared && { developerConsent: { version: 1, allow: true, questionId: written.id, reviewParticipation: false } }),
    },
  })
  return { id: session.sessionId, receipt: data.withdrawalReceipt }
}

async function responses(token, storeId) {
  return request(`/rest/v1/interview_sessions?select=id,store_id,survey_revision,locale,rating,interview_complete,structured_answers_json&store_id=eq.${storeId}&order=id`,
    { token, schema: true })
}

async function openPublicForm(slug) {
  const page = await pageFor()
  try {
    const [store] = await Promise.all([
      page.waitForResponse((response) => response.url() === `${gateway}${publicApi}/stores/${slug}` && response.ok()),
      page.goto('/s/' + slug),
    ])
    assert.ok((await store.json()).data, 'The local Web form must load the store through Functions')
  } finally {
    await page.close()
  }
}

async function history(page, id, expected) {
  await page.goto(`/dashboard/stores/${id}/interviews`)
  await expect(page.getByRole('heading', { name: 'Response history' })).toBeVisible()
  const button = page.getByRole('button', { name: 'Download CSV' })
  await expect(button).toBeEnabled({ timeout: 30_000 })
  const [file] = await Promise.all([page.waitForEvent('download'), button.click()])
  const csv = await readFile(await file.path(), 'utf8')
  assert.ok(expected.every((text) => csv.includes(text)), 'Owner Web export must contain the expected synthetic history')
}

try {
  const deployment = await fetch(web + '/_deployment.json', { signal: AbortSignal.timeout(10000) })
  assert.equal(deployment.status, 200)
  assert.equal((await deployment.json()).buildSha, sha)
  if (phase === 'v1-create') {
    state.owner = await user()
    state.outsider = await user()
  }
  const owner = await login(state.owner)
  const outsider = await login(state.outsider)
  const auth = { token: owner.token }
  const { data: version } = await request(ownerApi + '/version', auth)
  assert.equal(version.version, isUpdated ? '2.0.1' : '1.0.0')
  if (isUpdated) assert.equal(version.gitSha, sha)
  if (phase === 'v1-create') {
    const { data: store } = await request(ownerApi + stores, {
      ...auth, body: {
        name: 'Synthetic Compose upgrade location',
        websiteUrl: 'https://upgrade.example.invalid',
        googleReviewUrl: 'https://search.google.com/local/writereview?placeid=SyntheticFixture',
      },
    })
    state.id = store.id
    state.slug = store.public_slug
    await request(`${ownerApi}${stores}/${state.id}/publish`, { ...auth, body: {} })
    await openPublicForm(state.slug)
    const receipt = await submit(state.slug, process.env.KUCHITORU_INTEGRATION_TURNSTILE_TOKEN, marker, 5)
    state.rows = await responses(owner.token, state.id)
    assert.ok(state.rows.length === 1 && state.rows[0].id === receipt.id && state.rows[0].interview_complete)
    state.form = (await request(`${ownerApi}${stores}/${state.id}/survey-config`, auth)).data
    assert.ok(state.form.questions.length > 0)
    await writeFile(stateFile, JSON.stringify(state), { mode: 0o600, flag: 'wx' })
  }
  const { data: list } = await request(ownerApi + stores, auth)
  assert.ok(list.some(({ id, public_slug, status }) => id === state.id && public_slug === state.slug && status === 'published'))
  assert.deepEqual((await request(`${ownerApi}${stores}/${state.id}/survey-config`, auth)).data, state.form)
  assert.deepEqual(await responses(owner.token, state.id), state.rows)
  assert.deepEqual(await responses(outsider.token, state.id), [])
  const otherList = (await request(ownerApi + stores, { token: outsider.token })).data
  assert.ok(otherList.every(({ id }) => id !== state.id))
  await history(owner.page, state.id, [marker])
  if (phase !== 'v1-create') await openPublicForm(state.slug)
  console.log(`PASS ${phase}: Compose Web build, browser login, Functions version, published form, history export and tenant isolation`)

  if (isUpdated) {
    const { data: capabilities } = await request(ownerApi + '/system-capabilities', auth)
    assert.equal(capabilities.integrations.googleBusiness, false)
    async function aggregate(expectedCount, expectedAverage) {
      const page = await request('/rest/v1/rpc/agency_comparison', { ...auth, schema: true, body: {} })
      const entry = page.items.find(({ id }) => id === state.id)
      assert.deepEqual([entry?.feedbackCount, entry?.ratedCount, entry?.averageRating],
        [expectedCount, expectedCount, expectedAverage])
    }
    await aggregate(0, null)
    const [withdrawToken, retainToken] = process.env.KUCHITORU_INTEGRATION_DEVELOPER_TURNSTILE_TOKENS.split(',')
    const withdrawnText = 'Synthetic share to withdraw'
    const retainedText = 'Synthetic share to retain'
    const withdrawn = await submit(state.slug, withdrawToken, withdrawnText, 2, true)
    const retained = await submit(state.slug, retainToken, retainedText, 4, true)
    assert.ok(withdrawn.receipt && retained.receipt)
    await aggregate(2, 3)
    await request(publicApi + '/feedback-consent/withdraw', { body: { receipt: withdrawn.receipt } })
    await aggregate(1, 4)
    const finalRows = await responses(owner.token, state.id)
    assert.equal(finalRows.length, 3)
    assert.deepEqual(finalRows.filter(({ id }) => id === state.rows[0].id), state.rows)
    assert.deepEqual(await responses(outsider.token, state.id), [])
    const outside = await request('/rest/v1/rpc/agency_comparison', { token: outsider.token, schema: true, body: {} })
    assert.ok(outside.items.every(({ id }) => id !== state.id))
    await history(owner.page, state.id, [marker, withdrawnText, retainedText])
    console.log('PASS upgraded QR writes and consent withdrawal: 0 → 2 → 1 eligible without modifying original answers')
  }
} finally {
  await browser.close()
}
