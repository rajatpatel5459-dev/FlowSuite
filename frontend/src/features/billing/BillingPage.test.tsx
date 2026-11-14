import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import BillingPage from './BillingPage'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function jsonResponse(body: object) {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

const plan = {
  id: 'free-plan', name: 'Free', monthlyPrice: 0, currency: 'INR', billingCycle: 'MONTHLY' as const,
  seatLimit: 3, projectLimit: 2, apiRequestsPerMonth: 1000, features: { ADVANCED_ANALYTICS: false }, isCurrent: true,
}
const invoice = (id: string, number: string) => ({
  id, number, status: 'paid', currency: 'INR', amountPaid: 499, amountDue: 0,
  createdAt: '2026-11-01T00:00:00.000Z', hostedInvoiceUrl: null, invoicePdfUrl: null,
})

describe('billing history cursor pagination', () => {
  it('navigates next and previous pages, reuses visited pages, and resets on page-size change', async () => {
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname.endsWith('/billing/plans')) return Promise.resolve(jsonResponse({ items: [plan] }))
      if (url.pathname.endsWith('/billing/usage')) return Promise.resolve(jsonResponse({
        period: { start: '2026-11-01T00:00:00.000Z', end: '2026-12-01T00:00:00.000Z' },
        subscriptionStatus: 'ACTIVE', plan,
        seats: { used: 1, limit: 3, upgradePlan: 'Starter' },
        projects: { used: 1, limit: 2, upgradePlan: 'Starter' },
        apiRequests: { used: 10, limit: 1000, upgradePlan: 'Starter' },
      }))
      if (url.pathname.endsWith('/billing/subscription')) return Promise.resolve(jsonResponse({ item: {
        status: 'ACTIVE', billingCycle: 'MONTHLY', renewsAt: null, graceEndsAt: null, plan, effectivePlan: plan,
      } }))
      if (url.pathname.endsWith('/billing/invoices')) {
        if (url.searchParams.get('startingAfter')) return Promise.resolve(jsonResponse({ items: [invoice('in_page_2', 'INV-2')], hasMore: false, nextCursor: null }))
        return Promise.resolve(jsonResponse({ items: [invoice('in_page_1', 'INV-1')], hasMore: true, nextCursor: 'in_page_1' }))
      }
      throw new Error(`Unexpected API request: ${url.pathname}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<BillingPage accessToken="access" role="OWNER" />)
    expect(await screen.findByText('INV-1')).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Billing history pages' })
    expect(within(nav).getByRole('button', { name: 'Previous' })).toBeDisabled()
    fireEvent.click(within(nav).getByRole('button', { name: 'Next' }))
    expect(await screen.findByText('INV-2')).toBeInTheDocument()
    expect(within(nav).getByText('Page 2')).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('startingAfter=in_page_1'))).toBe(true)

    fireEvent.click(within(nav).getByRole('button', { name: 'Previous' }))
    expect(await screen.findByText('INV-1')).toBeInTheDocument()
    fireEvent.click(within(nav).getByRole('button', { name: 'Next' }))
    expect(await screen.findByText('INV-2')).toBeInTheDocument()

    fireEvent.change(within(nav).getByLabelText('Billing history page size'), { target: { value: '10' } })
    await waitFor(() => expect(within(nav).getByText('Page 1')).toBeInTheDocument())
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('pageSize=10'))).toBe(true)
  })
})
