import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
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
