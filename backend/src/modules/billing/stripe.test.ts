import { Prisma, type Plan } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import Stripe from 'stripe'
import { createStripeClient, stripeCustomerId, stripePriceForPlan, stripePriceId, stripeStatus, trustedBillingUrl } from './stripe.js'

function makePlan(overrides: Partial<Plan> = {}): Plan {
  return {
    id: 'plan-professional',
    name: 'Professional',
    monthlyPrice: new Prisma.Decimal(999),
    currency: 'INR',
    seatLimit: 50,
    projectLimit: null,
    apiRequestsPerMonth: 100_000,
    features: { advancedAnalytics: true },
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  }
}

describe('Stripe configuration and plan mapping', () => {
  it('requires a test-mode secret and a configured monthly price', () => {
    vi.stubEnv('STRIPE_SECRET_KEY', '')
    expect(() => createStripeClient()).toThrow(/test-mode/)
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_live_not-allowed')
    expect(() => createStripeClient()).toThrow(/test-mode/)
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_local_unit_test_key')
    expect(createStripeClient()).toBeInstanceOf(Stripe)

    vi.stubEnv('STRIPE_PRICE_PROFESSIONAL_MONTHLY', '')
    expect(() => stripePriceId(makePlan())).toThrow(/pricing is not configured/)
    vi.stubEnv('STRIPE_PRICE_PROFESSIONAL_MONTHLY', 'price_professional_monthly')
    expect(stripePriceId(makePlan())).toBe('price_professional_monthly')
  })

  it('accepts only active matching monthly prices and maps provider errors safely', async () => {
    const plan = makePlan()
    vi.stubEnv('STRIPE_PRICE_PROFESSIONAL_MONTHLY', 'price_professional_monthly')
    const stripe = {
      prices: {
        retrieve: vi.fn().mockResolvedValue({
          active: true,
          currency: 'inr',
          unit_amount: 99_900,
          recurring: { interval: 'month', interval_count: 1 },
        }),
      },
    } as unknown as Stripe
    await expect(stripePriceForPlan(stripe, plan)).resolves.toBe('price_professional_monthly')

    vi.mocked(stripe.prices.retrieve).mockResolvedValue({
      active: false,
      currency: 'inr',
      unit_amount: 99_900,
      recurring: { interval: 'month', interval_count: 1 },
    } as Stripe.Price)
    await expect(stripePriceForPlan(stripe, plan)).rejects.toMatchObject({ code: 'BILLING_PRICE_MISMATCH', status: 503 })

    vi.mocked(stripe.prices.retrieve).mockRejectedValue(new Error('unexpected local failure'))
    await expect(stripePriceForPlan(stripe, plan)).rejects.toThrow('unexpected local failure')
  })

  it('builds exact trusted return URLs and maps subscription status and customer references', () => {
    vi.stubEnv('WEB_ORIGIN', 'https://workspace.example,https://ignored.example')
    expect(trustedBillingUrl('/billing', { checkout: 'success' })).toBe('https://workspace.example/billing?checkout=success')
    vi.stubEnv('WEB_ORIGIN', 'https://workspace.example/path')
    expect(() => trustedBillingUrl('/billing')).toThrow(/exact origins/)
    vi.stubEnv('WEB_ORIGIN', '')
    expect(() => trustedBillingUrl('/billing')).toThrow(/trusted frontend origins/)

    expect(stripeStatus('trialing')).toBe('TRIALING')
    expect(stripeStatus('active')).toBe('ACTIVE')
    expect(stripeStatus('past_due')).toBe('PAST_DUE')
    expect(stripeStatus('unpaid')).toBe('PAST_DUE')
    expect(stripeStatus('canceled')).toBe('EXPIRED')
    expect(stripeCustomerId('cus_string')).toBe('cus_string')
    expect(stripeCustomerId({ id: 'cus_object', object: 'customer' } as Stripe.Customer)).toBe('cus_object')
    expect(stripeCustomerId(null)).toBeNull()
  })
})
