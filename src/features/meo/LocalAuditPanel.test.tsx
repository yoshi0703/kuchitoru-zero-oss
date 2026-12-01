import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { beforeEach, expect, test, vi } from 'vitest'
import { router } from '../../app/router'
import { I18nProvider } from '../../shared/i18n'
import { getLocalAudit, saveLocalAudit, type LocalAudit } from './local-evidence-api'

const actor = vi.hoisted(() => ({ id: 'synthetic-audit-owner' }))
vi.mock('../auth/auth-context', () => ({ useAuth: () => ({ user: { id: actor.id } }) }))

vi.mock('../../app/RequireAuth', () => ({ RequireAuth: Outlet }))
vi.mock('../owner/OwnerLayout', () => ({ OwnerLayout: Outlet }))
vi.mock('../meo-workspace/meo-workspace-availability', () => ({ isMeoWorkspaceEnabled: false }))
vi.mock('./local-evidence-api', () => ({ getLocalAudit: vi.fn(), saveLocalAudit: vi.fn() }))
vi.mock('./meo-api', () => ({
  meoFeatureCapabilitiesQueryOptions: () => ({
    queryKey: ['synthetic-meo-capabilities'], queryFn: async () => ({ features: [] }),
  }),
}))

const storeId = '55555555-5555-4555-8555-555555555555'
const hub = `/dashboard/stores/${storeId}/meo`
const date = '2026-08-01T01:00:00Z'
const unknown: LocalAudit = {
  evaluatedAt: date, canEdit: true, editor: { revision: null, settingsVersion: date, settingsToConfirm: null, nap: {}, jsonLd: null, verifySettings: false },
  snapshot: null, checks: [{ field: 'name', owned: null, jsonLdValue: null, status: 'unknown' }],
  externalChecks: [{ check: 'ai_visibility', status: 'unknown', provenance: { basis: null, source: null, timestamp: null, unknown: true } }],
}
const saved: LocalAudit = {
  ...unknown,
  editor: { revision: storeId, settingsVersion: date, settingsToConfirm: null, nap: { name: 'Synthetic owner name' }, jsonLd: { name: 'Synthetic owner name' }, verifySettings: false },
  checks: [{ field: 'name', owned: { value: 'Synthetic owner name', provenance: { basis: 'owner_attestation', source: 'owner_entered_nap', timestamp: date, unknown: false } }, jsonLdValue: 'Synthetic owner name', status: 'match' }],
}

beforeEach(() => {
  actor.id = 'synthetic-audit-owner'
  localStorage.setItem('kuchitoru.locale', 'en')
  vi.resetAllMocks()
})

function openRoute(path: string, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(<I18nProvider><QueryClientProvider client={client}>
    <RouterProvider router={createMemoryRouter(router.routes, { initialEntries: [path] })} />
  </QueryClientProvider></I18nProvider>)
}

test('opens from the normal owner menu with the experimental workspace disabled and requires attestation', async () => {
  vi.mocked(getLocalAudit).mockResolvedValueOnce(unknown).mockResolvedValue(saved)
  vi.mocked(saveLocalAudit).mockResolvedValue(saved)
  const view = openRoute(hub)
  fireEvent.click(await screen.findByRole('link', { name: /Local SEO and AIO audit/ }))
  expect(await screen.findByRole('heading', { name: 'Local SEO and AIO audit' })).toBeVisible()
  expect(await screen.findByText('Business name · Unknown')).toBeVisible()
  expect(screen.getByText('Visibility in AI answers · Unknown')).toBeVisible()

  fireEvent.change(screen.getByLabelText('Business name'), { target: { value: 'Synthetic owner name' } })
  fireEvent.change(screen.getByLabelText('Business-owned JSON-LD (optional)'), { target: { value: '{"name":"Synthetic owner name"}' } })
  const save = screen.getByRole('button', { name: 'Save audit inputs' })
  expect(save).toBeDisabled()
  fireEvent.click(screen.getByRole('checkbox', { name: /I attest/ }))
  fireEvent.click(save)
  await waitFor(() => expect(saveLocalAudit).toHaveBeenCalledWith(storeId, {
    nap: { name: 'Synthetic owner name' }, jsonLd: { name: 'Synthetic owner name' },
    expectedRevision: null, attested: true, verifySettings: false, expectedSettingsVersion: null,
  }))
  expect(await screen.findByText(/Owner-attested details/)).toBeVisible()
  view.unmount()

  openRoute(`${hub}/local-audit`)
  expect(await screen.findByText('Business name · Matches')).toBeVisible()
  expect(screen.getByRole('textbox', { name: 'Business name' })).toHaveValue('Synthetic owner name')
})

test('scoped readers receive findings without the owner input form', async () => {
  vi.mocked(getLocalAudit).mockResolvedValue({ ...saved, canEdit: false, editor: null })
  openRoute(`${hub}/local-audit`)
  expect(await screen.findByText('Business name · Matches')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Save audit inputs' })).not.toBeInTheDocument()
})

test('shows exact store settings and saves consent for that version', async () => {
  const editor = {
    revision: null, settingsVersion: date,
    settingsToConfirm: {
      name: 'Synthetic registered name', address: 'Unit  2\nSynthetic street', website: 'https://synthetic.example.test/Location?q=1',
    },
    nap: {}, jsonLd: null, verifySettings: false,
  }
  vi.mocked(getLocalAudit).mockResolvedValue({ ...unknown, editor })
  vi.mocked(saveLocalAudit).mockResolvedValue(saved)
  openRoute(`${hub}/local-audit`)

  expect(await screen.findByText('Synthetic registered name')).toBeVisible()
  expect(screen.getByText((_, element) => element?.tagName === 'DD' && element.textContent === editor.settingsToConfirm.address)).toBeVisible()
  expect(screen.getByText(editor.settingsToConfirm.website)).toBeVisible()
  const confirm = screen.getByRole('checkbox', { name: /controls the values shown above/ })
  expect(confirm).not.toBeChecked()
  fireEvent.click(confirm)
  fireEvent.click(screen.getByRole('checkbox', { name: /controls these inputs and JSON-LD/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Save audit inputs' }))
  await waitFor(() => expect(saveLocalAudit).toHaveBeenCalledWith(storeId, {
    nap: {}, jsonLd: null, verifySettings: true, attested: true,
    expectedRevision: null, expectedSettingsVersion: date,
  }))
})

test('newly loaded settings require renewed attestation', async () => {
  const editor = {
    revision: null, settingsVersion: date,
    settingsToConfirm: { name: 'Original synthetic setting', address: null, website: null },
    nap: {}, jsonLd: null, verifySettings: false,
  }
  vi.mocked(getLocalAudit).mockResolvedValue({ ...unknown, editor })
  const client = new QueryClient()
  openRoute(`${hub}/local-audit`, client)

  const confirm = await screen.findByRole('checkbox', { name: /controls the values shown above/ })
  fireEvent.click(confirm)
  expect(confirm).toBeChecked()
  await act(async () => {
    client.setQueryData(['local-seo-audit', storeId, actor.id], {
      ...unknown, editor: {
        ...editor, settingsVersion: '2026-08-01T02:00:00Z',
        settingsToConfirm: { ...editor.settingsToConfirm, name: 'Changed synthetic setting' },
      },
    })
  })
  expect(await screen.findByText('Changed synthetic setting')).toBeVisible()
  expect(screen.getByRole('checkbox', { name: /controls the values shown above/ })).not.toBeChecked()
})

test('a second account cannot reuse the first owner’s scoped evidence or audit controls', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  vi.mocked(getLocalAudit).mockResolvedValue(saved)
  const first = openRoute(`${hub}/local-audit`, client)
  expect(await screen.findByRole('textbox', { name: 'Business name' })).toHaveValue('Synthetic owner name')
  first.unmount()
  actor.id = 'synthetic-other-reader'
  vi.mocked(getLocalAudit).mockResolvedValue({ ...unknown, canEdit: false, editor: null })
  openRoute(`${hub}/local-audit`, client)
  expect(screen.queryByDisplayValue('Synthetic owner name')).toBeNull()
  expect(await screen.findByText('Business name · Unknown')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'View or record this audit' })).toBeNull()
})
