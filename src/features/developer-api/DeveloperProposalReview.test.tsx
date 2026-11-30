import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import { apiRequest } from '../../shared/api/http'
import { DeveloperProposalReview } from './DeveloperProposalReview'

vi.mock('../../shared/api/http', () => ({ apiRequest: vi.fn() }))
vi.mock('../../shared/i18n', () => ({
  useI18n: () => ({ locale: 'en', text: ({ en }: { en: string }) => en }),
}))

const request = vi.mocked(apiRequest)
const path = '/owner-api/v2/stores/store-a/developer-proposals'
const proposal = {
  id: 'proposal-a',
  title: 'Review first-party evidence',
  summary: 'One dated source record.',
  status: 'proposed',
  evidence: [{
    id: 'evidence-a',
    kind: 'qr_survey',
    observedAt: '2026-11-30T00:00:00Z',
    facts: { rating: 2, text: 'Synthetic shared answer.' },
  }],
}

function show() {
  const client = new QueryClient()
  render(<QueryClientProvider client={client}>
    <DeveloperProposalReview locationId="store-a" memberId="owner-a" />
  </QueryClientProvider>)
}

beforeEach(() => request.mockReset())

it('shows current evidence and changes the UI to the server-recorded human decision', async () => {
  request
    .mockResolvedValueOnce({ items: [proposal], nextCursor: null })
    .mockResolvedValueOnce({ id: proposal.id, status: 'approved' })
    .mockResolvedValueOnce({ items: [{ ...proposal, status: 'approved' }], nextCursor: null })
  show()
  expect(await screen.findByText('Synthetic shared answer.')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Request approval' })).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
  expect(request).toHaveBeenCalledWith(`${path}/proposal-a/decision`, {
    method: 'POST', ownerAuth: true, body: { decision: 'approved' },
  })
  expect(await screen.findByText('Approved')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument()
})

it('clears withdrawn evidence when the server denies a stale decision', async () => {
  request
    .mockResolvedValueOnce({ items: [proposal], nextCursor: null })
    .mockRejectedValueOnce(new Error('Not found'))
    .mockResolvedValueOnce({ items: [], nextCursor: null })
  show()
  await userEvent.click(await screen.findByRole('button', { name: 'Reject' }))
  expect(await screen.findByText('No eligible proposals.')).toBeVisible()
  expect(screen.queryByText('Synthetic shared answer.')).not.toBeInTheDocument()
  await waitFor(() => expect(screen.getByText(/Could not save the decision/)).toBeVisible())
})

it('offers no decisions when location access is denied', async () => {
  request.mockRejectedValueOnce(new Error('Forbidden'))
  show()
  expect(await screen.findByText('Could not load proposals.')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
  expect(request).toHaveBeenCalledTimes(1)
})

it('requires explicit permission for the selected destination and restores a saved request', async () => {
  const endpoint = `${path}/proposal-a/approval-request`
  const localProposal = { ...proposal, evidence: [{
    ...proposal.evidence[0], kind: 'owned_profile', facts: { metric: 'survey_published', state: 'present' },
  }] }
  const destinations = [{ id: 'a', host: 'a.example.test' }, { id: 'b', host: 'b.example.test' }]
  const saved = { requestedAt: '2026-12-01T00:00:00Z', destinations: [] }
  request
    .mockResolvedValueOnce({ items: [localProposal], nextCursor: null })
    .mockResolvedValueOnce({ requestedAt: null, destinations })
    .mockResolvedValueOnce(saved)
    .mockResolvedValueOnce({ items: [localProposal], nextCursor: null })
    .mockResolvedValueOnce(saved)
  show()
  const open = await screen.findByRole('button', { name: 'Request approval' })
  expect(request).toHaveBeenCalledTimes(1)
  await userEvent.click(open)
  const select = await screen.findByRole('combobox', { name: 'Notification destination' })
  const submit = screen.getByRole('button', { name: 'Send approval request' })
  expect(submit).toBeDisabled()
  await userEvent.selectOptions(select, 'a')
  await userEvent.click(screen.getByRole('checkbox'))
  expect(submit).toBeEnabled()
  await userEvent.selectOptions(select, 'b')
  expect(submit).toBeDisabled()
  await userEvent.click(screen.getByRole('checkbox'))
  await userEvent.click(submit)
  expect(await screen.findByText('Approval requested.')).toBeVisible()
  expect(request).toHaveBeenNthCalledWith(3, endpoint, {
    method: 'POST', ownerAuth: true, body: { destinationId: 'b', confirmed: true },
  })
  expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled()
  cleanup()
  show()
  await userEvent.click(await screen.findByRole('button', { name: 'Request approval' }))
  expect(await screen.findByText('Approval requested.')).toBeVisible()
  expect(request).toHaveBeenCalledTimes(5)
})
