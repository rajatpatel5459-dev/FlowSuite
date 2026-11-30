import type { Plan } from '@prisma/client'
import { fail } from '../common.js'

export type RazorpaySubscription = {
  id: string; plan_id: string; status: string; short_url?: string; current_end?: number
  payment_method?: string; customer_id?: string; notes?: Record<string, string>
  has_scheduled_changes?: boolean; ended_at?: number
}
export type RazorpayInvoice = {
  id: string; invoice_number?: string | null; status: string; currency: string
  amount_paid: number; amount_due: number; issued_at?: number; created_at: number
  short_url?: string | null
}

function credentials() {
  const keyId = process.env.RAZORPAY_KEY_ID
  const keySecret = process.env.RAZORPAY_KEY_SECRET
  if (!keyId || !keySecret) fail(503, 'BILLING_NOT_CONFIGURED', 'Razorpay billing credentials are not configured')
  return { keyId, keySecret }
}

export async function razorpayRequest<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const { keyId, keySecret } = credentials()
  let response: Response
  try {
    response = await fetch(`https://api.razorpay.com/v1${path}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(12_000),
    })
  } catch {
    fail(502, 'BILLING_PROVIDER_ERROR', 'Razorpay could not be reached. Please try again.')
  }
  const data = await response.json().catch(() => ({})) as { error?: unknown } & T
  if (!response.ok) fail(502, 'BILLING_PROVIDER_ERROR', 'Razorpay could not complete the request. Check the billing configuration and try again.')
  return data
}

export async function razorpayPlanId(plan: Plan): Promise<string> {
  const name = plan.name.toUpperCase().replace(/[^A-Z0-9]+/g, '_')
  const id = process.env[`RAZORPAY_PLAN_${name}_MONTHLY`]
  if (!id) fail(503, 'BILLING_NOT_CONFIGURED', `Razorpay monthly plan is not configured for ${plan.name}`)
  const remote = await razorpayRequest<{ id: string; period: string; interval: number; item: { amount: number; currency: string } }>(`/plans/${encodeURIComponent(id)}`)
  if (remote.period !== 'monthly' || remote.interval !== 1 || remote.item.amount !== Math.round(plan.monthlyPrice.toNumber() * 100) || remote.item.currency.toUpperCase() !== plan.currency.trim().toUpperCase()) {
    fail(503, 'BILLING_PRICE_MISMATCH', `The Razorpay plan configured for ${plan.name} does not match FlowSuite pricing`)
  }
  return id
}

