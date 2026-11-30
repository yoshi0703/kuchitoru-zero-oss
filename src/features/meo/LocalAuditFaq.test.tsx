import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { expect, test, vi } from 'vitest'
import { I18nProvider } from '../../shared/i18n'
import { LocalAuditPanel } from './LocalAuditPanel'
import { getLocalAudit, saveLocalAudit, type LocalAudit } from './local-evidence-api'

vi.mock('./local-evidence-api', () => ({ getLocalAudit: vi.fn(), saveLocalAudit: vi.fn() }))

const storeId = '44444444-4444-4444-8444-444444444444'
const evaluatedAt = '2026-06-01T03:00:00.000Z'
const faq = {
  sourceUrl: 'https://synthetic.example.test/visit',
  question: 'Where is the entrance?',
  answer: 'Use Oak Street.',
}
const jsonLd = {
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: {
    '@type': 'Question',
    name: faq.question,
    acceptedAnswer: { '@type': 'Answer', text: faq.answer },
  },
}
const initial: LocalAudit = {
  evaluatedAt,
  canEdit: true,
  editor: {
    revision: null, settingsVersion: null, settingsToConfirm: null,
    nap: {}, jsonLd: null, verifySettings: false,
  },
  snapshot: null,
  checks: [],
  faqComparison: { status: 'unknown', provenance: { basis: null, source: null, timestamp: null, unknown: true } },
  externalChecks: [{
    check: 'ai_visibility', status: 'unknown', provenance: { basis: null, source: null, timestamp: null, unknown: true },
  }],
}

test('owner can attest a visible FAQ pair and view a dated comparison while AI visibility stays unknown', async () => {
  localStorage.setItem('kuchitoru.locale', 'en')
  const saved: LocalAudit = {
    ...initial,
    editor: null,
    faqComparison: {
      status: 'match',
      provenance: { basis: 'owner_attestation', source: faq.sourceUrl, timestamp: evaluatedAt, unknown: false },
    },
  }
  vi.mocked(getLocalAudit).mockResolvedValue(initial)
  vi.mocked(saveLocalAudit).mockImplementation(() => {
    vi.mocked(getLocalAudit).mockResolvedValue(saved)
    return Promise.resolve(saved)
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<I18nProvider><QueryClientProvider client={client}><MemoryRouter>
    <LocalAuditPanel storeId={storeId} />
  </MemoryRouter></QueryClientProvider></I18nProvider>)

  expect(await screen.findByRole('heading', { name: 'FAQ page text and JSON-LD · Unknown' })).toBeVisible()
  fireEvent.change(screen.getByLabelText('FAQ page URL'), { target: { value: faq.sourceUrl } })
  fireEvent.change(screen.getByLabelText('Visible question'), { target: { value: faq.question } })
  fireEvent.change(screen.getByLabelText('Visible answer'), { target: { value: faq.answer } })
  fireEvent.change(screen.getByLabelText('Business-owned JSON-LD (optional)'), { target: { value: JSON.stringify(jsonLd) } })

  const save = screen.getByRole('button', { name: 'Save audit inputs' })
  expect(save).toBeDisabled()
  fireEvent.click(screen.getByRole('checkbox', { name: /controls these inputs and JSON-LD/ }))
  fireEvent.click(save)
  await waitFor(() => expect(saveLocalAudit).toHaveBeenCalledWith(storeId, {
    attested: true, expectedRevision: null, expectedSettingsVersion: null, verifySettings: false,
    nap: {}, jsonLd, faq,
  }))
  expect(await screen.findByRole('heading', { name: 'FAQ page text and JSON-LD · Matches' })).toBeVisible()
  const source = screen.getByText(/Owner-attested page/).closest('p')
  expect(source).toHaveTextContent(faq.sourceUrl)
  expect(source?.querySelector('time')).toHaveAttribute('datetime', evaluatedAt)
  expect(screen.getByText('Recommendations in third-party AI answers · Unknown')).toBeVisible()
})
