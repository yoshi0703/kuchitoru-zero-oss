import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { beforeEach, expect, test, vi } from 'vitest'
import { router } from '../../app/router'
import { I18nProvider } from '../../shared/i18n'
import { getLocalAudit, saveLocalAudit, type LocalAudit } from './local-evidence-api'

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
  evaluatedAt: date, canEdit: true, editor: { revision: null, settingsVersion: date, nap: {}, jsonLd: null, verifySettings: false },
  snapshot: null, checks: [{ field: 'name', owned: null, jsonLdValue: null, status: 'unknown' }],
  externalChecks: [{ check: 'ai_visibility', status: 'unknown', provenance: { firstParty: false, source: null, timestamp: null, unknown: true } }],
}
const saved: LocalAudit = {
  ...unknown,
  editor: { revision: storeId, settingsVersion: date, nap: { name: 'Synthetic owner name' }, jsonLd: { name: 'Synthetic owner name' }, verifySettings: false },
  checks: [{ field: 'name', owned: { value: 'Synthetic owner name', provenance: { firstParty: true, source: 'owner_entered_nap', timestamp: date, unknown: false } }, jsonLdValue: 'Synthetic owner name', status: 'match' }],
}

beforeEach(() => {
  localStorage.setItem('kuchitoru.locale', 'en')
  vi.resetAllMocks()
})

function openRoute(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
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
  expect(await screen.findByText(/Owner-entered details/)).toBeVisible()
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
