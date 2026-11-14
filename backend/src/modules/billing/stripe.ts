import Stripe from 'stripe'
import type { Plan } from '@prisma/client'
import { fail } from '../common.js'

export type StripeFactory = () => Stripe

export function createStripeClient(): Stripe {
  const secretKey = process.env.STRIPE_SECRET_KEY
  if (!secretKey || !secretKey.startsWith('sk_test_')) {
    fail(503, 'BILLING_NOT_CONFIGURED', 'Stripe test-mode billing is not configured')
  }
  return new Stripe(secretKey)
}

export function stripePriceId(plan: Plan): string {
  const key = `STRIPE_PRICE_${plan.name.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_MONTHLY`
  const priceId = process.env[key]
  if (!priceId || !priceId.startsWith('price_')) {
    fail(503, 'BILLING_NOT_CONFIGURED', `Stripe monthly pricing is not configured for the ${plan.name} plan`)
  }
  return priceId
}

export async function stripePriceForPlan(stripe: Stripe, plan: Plan): Promise<string> {
  const priceId = stripePriceId(plan)
  let price: Stripe.Price
  try {
    price = await stripe.prices.retrieve(priceId)
  } catch (error) {
    if (error instanceof Stripe.errors.StripeError) {
      fail(502, 'BILLING_PROVIDER_ERROR', 'The billing provider could not verify the configured plan price.')
    }
    throw error
  }
  const expectedAmount = Math.round(plan.monthlyPrice.toNumber() * 100)
  if (
    !price.active
    || price.currency !== plan.currency.trim().toLowerCase()
    || price.unit_amount !== expectedAmount
    || price.recurring?.interval !== 'month'
    || price.recurring.interval_count !== 1
  ) {
    fail(503, 'BILLING_PRICE_MISMATCH', `The Stripe price configured for ${plan.name} does not match the plan configuration`)
  }
  return priceId
}

export function trustedBillingUrl(path: string, query?: Record<string, string>): string {
  const origin = process.env.WEB_ORIGIN?.split(',')[0].trim()
  if (!origin) throw new Error('WEB_ORIGIN must configure the trusted frontend origins')
  const parsed = new URL(origin)
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin) {
    throw new Error('WEB_ORIGIN must contain exact origins without paths')
  }
  const url = new URL(path, origin)
  if (query) {
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)
  }
  return url.toString()
}

export function stripeStatus(status: Stripe.Subscription.Status): 'TRIALING' | 'ACTIVE' | 'PAST_DUE' | 'EXPIRED' {
  if (status === 'trialing') return 'TRIALING'
  if (status === 'active') return 'ACTIVE'
  if (status === 'past_due' || status === 'unpaid' || status === 'paused') return 'PAST_DUE'
  return 'EXPIRED'
}

export function stripeCustomerId(customer: string | Stripe.Customer | Stripe.DeletedCustomer | null): string | null {
  if (!customer) return null
  return typeof customer === 'string' ? customer : customer.id
}
