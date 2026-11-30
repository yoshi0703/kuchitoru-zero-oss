import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import { ApiError, apiRequest } from '../../shared/api/http'
import { I18nProvider } from '../../shared/i18n'
import { LocalAuditRunPanel } from './LocalAuditRunPanel'

vi.mock('../../shared/api/http', async (importOriginal) => {
  const actual = await importOriginal<{ ApiError: typeof ApiError }>()
  return { ...actual, apiRequest: vi.fn() }
})

const storeId = '55555555-5555-4555-8555-555555555555'
const revision = '66666666-6666-4666-8666-666666666666'
const recipientId = '77777777-7777-4777-8777-777777777777'
const settingsVersion = '2026-07-02T00:00:00Z'
const path = `/meo-api/v1/stores/${storeId}/local-audit/runs`
const available = {
  revision,
  settingsVersion,
  receipt: null,
  destinations: [{ id: recipientId, host: 'recipient.example.test' }],
}
const receipt = { id: 'synthetic-receipt', revision, completedAt: settingsVersion, notificationRequested: true }

beforeEach(() => {
  window.localStorage.setItem('kuchitoru.locale', 'en')
  vi.resetAllMocks()
})

function openPanel(actorId = 'fixture-owner', client = new QueryClient()) {
  return render(<I18nProvider>
    <QueryClientProvider client={client}>
      <LocalAuditRunPanel actorId={actorId} storeId={storeId} revision={revision} settingsVersion={settingsVersion} />
    </QueryClientProvider>
  </I18nProvider>)
}

test('audit notification requires a separate owner action and sends only the selected recipient', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce(available).mockResolvedValueOnce(receipt)
  const user = userEvent.setup()
  openPanel()

  expect(apiRequest).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'View or record this audit' }))
  const recipient = await screen.findByRole('combobox', { name: 'Recipient' })
  expect(recipient).toHaveValue('')
  await user.selectOptions(recipient, recipientId)
  const complete = screen.getByRole('button', { name: 'Run and record audit' })
  expect(complete).toBeDisabled()
  await user.click(screen.getByRole('checkbox', { name: /Send one notice/ }))
  await user.click(complete)

  expect(await screen.findByText(/Delivery to the selected recipient was requested/)).toBeVisible()
  expect(apiRequest).toHaveBeenNthCalledWith(2, path, {
    method: 'POST', ownerAuth: true, idempotencyKey: expect.any(String),
    body: { revision, settingsVersion, destinationId: recipientId, confirmed: true },
  })
})

test('a removed recipient cannot be silently resubmitted and the owner can choose an internal record', async () => {
  vi.mocked(apiRequest)
    .mockResolvedValueOnce(available)
    .mockRejectedValueOnce(new ApiError({ code: 'AUDIT_WEBHOOK_DESTINATION_UNAVAILABLE', message: 'fixture invalid', status: 409 }))
    .mockResolvedValueOnce({ ...available, destinations: [] })
    .mockResolvedValueOnce({ ...receipt, notificationRequested: false })
  const user = userEvent.setup()
  openPanel()

  await user.click(screen.getByRole('button', { name: 'View or record this audit' }))
  await user.selectOptions(await screen.findByRole('combobox', { name: 'Recipient' }), recipientId)
  await user.click(screen.getByRole('checkbox', { name: /Send one notice/ }))
  await user.click(screen.getByRole('button', { name: 'Run and record audit' }))

  const reset = await screen.findByRole('button', { name: 'Reset recipient choice' })
  const complete = screen.getByRole('button', { name: 'Run and record audit' })
  expect(complete).toBeDisabled()
  await user.click(reset)
  expect(complete).toBeEnabled()
  await user.click(complete)

  expect(await screen.findByText(/Audit recorded/)).toBeVisible()
  expect(apiRequest).toHaveBeenNthCalledWith(4, path, {
    method: 'POST', ownerAuth: true, idempotencyKey: expect.any(String),
    body: { revision, settingsVersion, destinationId: null, confirmed: false },
  })
})

test('a different signed-in actor does not render a receipt or destinations from an earlier owner', async () => {
  vi.mocked(apiRequest)
    .mockResolvedValueOnce({ ...available, receipt })
    .mockRejectedValueOnce(new ApiError({ code: 'AUDIT_OWNER_REQUIRED', message: 'fixture denied', status: 403 }))
  const user = userEvent.setup()
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000 } } })
  const owner = openPanel('prior-owner', client)
  await user.click(screen.getByRole('button', { name: 'View or record this audit' }))
  expect(await screen.findByText(/Audit recorded/)).toBeVisible()
  owner.unmount()

  openPanel('current-actor', client)
  await user.click(screen.getByRole('button', { name: 'View or record this audit' }))
  await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2))
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the audit record.')
  expect(screen.queryByText(/Audit recorded/)).not.toBeInTheDocument()
  expect(screen.queryByText(/recipient.example.test/)).not.toBeInTheDocument()
})
