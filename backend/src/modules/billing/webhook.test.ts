import express from 'express'
import { BillingCycle, MembershipRole, Prisma, PrismaClient, SubscriptionStatus, type Plan } from '@prisma/client'
import request from 'supertest'
import Stripe from 'stripe'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStripeWebhookRouter } from './webhook.js'

const webhookSecret = 'whsec_local_signature_test_secret'

function signedPayload(
  stripe: Stripe,
  eventId: string,
  type = 'customer.created',
  object: Record<string, unknown> = { id: 'cus_local', object: 'customer' },
): { payload: string; signature: string } {
  const payload = JSON.stringify({
    id: eventId,
    object: 'event',
    api_version: '2025-09-30.clover',
    created: Math.floor(Date.now() / 1000),
    data: { object },
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type,
  })
  return {
    payload,
    signature: stripe.webhooks.generateTestHeaderString({ payload, secret: webhookSecret }),
  }
}

function knownDuplicateError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Duplicate webhook event', {
    code: 'P2002',
    clientVersion: 'test',
  })
}

function testApplication(database: PrismaClient, stripe: Stripe) {
  const app = express()
  app.use(express.raw({ type: 'application/json' }))
  app.use('/v1/billing/webhooks/stripe', createStripeWebhookRouter(database, () => stripe))
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    response.status(500).json({ error: { message: error instanceof Error ? error.message : 'Unexpected error' } })
  })
  return app
}

afterEach(() => vi.unstubAllEnvs())

describe('Stripe webhook verification and idempotency', () => {
  it('rejects invalid signatures before opening a database transaction', async () => {
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', webhookSecret)
    const stripe = new Stripe('sk_test_local_only_no_network_call')
    const create = vi.fn()
    const database = {
      $transaction: create,
      stripeWebhookEvent: { findUnique: vi.fn() },
    } as unknown as PrismaClient
    const signed = signedPayload(stripe, 'evt_invalid_signature')

    const response = await request(testApplication(database, stripe))
      .post('/v1/billing/webhooks/stripe')
      .set('stripe-signature', `${signed.signature}invalid`)
      .set('Content-Type', 'application/json')
      .send(signed.payload)

    expect(response.status).toBe(400)
    expect(response.body.error.code).toBe('INVALID_STRIPE_SIGNATURE')
    expect(create).not.toHaveBeenCalled()
  })

  it('acknowledges a verified duplicate event without applying it twice', async () => {
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', webhookSecret)
    const stripe = new Stripe('sk_test_local_only_no_network_call')
    const seen = new Set<string>()
    const createEvent = vi.fn(async ({ data }: { data: { id: string } }) => {
      if (seen.has(data.id)) throw knownDuplicateError()
      seen.add(data.id)
      return data
    })
    const transaction = { stripeWebhookEvent: { create: createEvent } }
    const database = {
      $transaction: vi.fn(async (operation: (value: typeof transaction) => Promise<unknown>) => operation(transaction)),
      stripeWebhookEvent: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => seen.has(where.id) ? { id: where.id } : null) },
    } as unknown as PrismaClient
    const app = testApplication(database, stripe)
    const signed = signedPayload(stripe, 'evt_duplicate_test')

    const send = () => request(app)
      .post('/v1/billing/webhooks/stripe')
      .set('stripe-signature', signed.signature)
      .set('Content-Type', 'application/json')
      .send(signed.payload)

    await send().expect(200, { received: true })
    await send().expect(200, { received: true, duplicate: true })
    expect(createEvent).toHaveBeenCalledTimes(2)
    expect(seen.size).toBe(1)
  })

  it('moves a subscription to Past Due for seven days after a failed invoice payment', async () => {
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', webhookSecret)
    const stripe = new Stripe('sk_test_local_only_no_network_call')
    const subscription = {
      id: 'subscription-id',
      status: SubscriptionStatus.ACTIVE,
      graceEndsAt: null,
      organization: { id: 'organization-id', name: 'Organization' },
    }
    const transaction = {
      stripeWebhookEvent: { create: vi.fn() },
      subscription: {
        findUnique: vi.fn().mockResolvedValue(subscription),
        update: vi.fn().mockResolvedValue({ ...subscription, status: SubscriptionStatus.PAST_DUE }),
      },
      auditLog: { create: vi.fn() },
    }
    const database = {
      $transaction: vi.fn(async (operation: (value: typeof transaction) => Promise<unknown>) => operation(transaction)),
      stripeWebhookEvent: { findUnique: vi.fn() },
    } as unknown as PrismaClient
    const app = testApplication(database, stripe)
    const signed = signedPayload(stripe, 'evt_payment_failed', 'invoice.payment_failed', {
      id: 'in_failed',
      object: 'invoice',
      parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_failed' } },
    })

    await request(app).post('/v1/billing/webhooks/stripe')
      .set('stripe-signature', signed.signature).set('Content-Type', 'application/json').send(signed.payload).expect(200)

    const update = transaction.subscription.update.mock.calls[0]?.[0]
    expect(update?.data.status).toBe(SubscriptionStatus.PAST_DUE)
    const grace = update?.data.graceEndsAt as Date
    expect(grace.getTime()).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000)
    expect(grace.getTime()).toBeLessThan(Date.now() + 8 * 24 * 60 * 60 * 1000)
    expect(transaction.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: 'SUBSCRIPTION_STATUS_CHANGED' }),
    }))
  })

  it('applies a verified subscription plan update and writes the actor audit event', async () => {
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', webhookSecret)
    vi.stubEnv('STRIPE_PRICE_STARTER_MONTHLY', 'price_starter_monthly')
    const stripe = new Stripe('sk_test_local_only_no_network_call')
    const previousPlan = { id: 'previous-plan', name: 'Free' } as Plan
    const targetPlan = { id: 'starter-plan', name: 'Starter', monthlyPrice: new Prisma.Decimal(499) } as Plan
    const existing = { id: 'subscription-row', organizationId: 'organization-id', planId: previousPlan.id, status: SubscriptionStatus.ACTIVE }
    const transaction = {
      stripeWebhookEvent: { create: vi.fn() },
      subscription: {
        findUnique: vi.fn().mockResolvedValueOnce({ ...existing, plan: previousPlan, organization: { id: 'organization-id', name: 'Organization' } })
          .mockResolvedValueOnce(existing),
        upsert: vi.fn().mockResolvedValue({ ...existing, planId: targetPlan.id }),
      },
      organization: { findUnique: vi.fn().mockResolvedValue({ id: 'organization-id', name: 'Organization' }) },
      plan: { findMany: vi.fn().mockResolvedValue([
        { ...previousPlan, monthlyPrice: new Prisma.Decimal(0) },
        { ...targetPlan, currency: 'INR', seatLimit: 10, projectLimit: 20, apiRequestsPerMonth: 10_000, features: {}, createdAt: new Date(), updatedAt: new Date() },
      ]) },
      membership: { findUnique: vi.fn().mockResolvedValue({
        id: 'membership-id', userId: 'user-id', user: { id: 'user-id', name: 'Owner', email: 'owner@example.test' },
      }) },
      auditLog: { create: vi.fn() },
    }
    const database = {
      $transaction: vi.fn(async (operation: (value: typeof transaction) => Promise<unknown>) => operation(transaction)),
      stripeWebhookEvent: { findUnique: vi.fn() },
    } as unknown as PrismaClient
    const app = testApplication(database, stripe)
    const signed = signedPayload(stripe, 'evt_subscription_updated', 'customer.subscription.updated', {
      id: 'sub_updated',
      object: 'subscription',
      status: 'active',
      cancel_at_period_end: false,
      metadata: {
        organizationId: 'organization-id',
        planId: targetPlan.id,
        requestedByMembershipId: 'membership-id',
        requestedByUserId: 'user-id',
        requestedByRole: MembershipRole.OWNER,
      },
      items: { object: 'list', data: [{ id: 'si_starter', quantity: 1, current_period_end: 1_800_000_000, price: {
        id: 'price_starter_monthly', currency: 'inr', unit_amount: 49_900,
        recurring: { interval: 'month', interval_count: 1 },
      } }] },
      customer: 'cus_starter',
    })

    await request(app).post('/v1/billing/webhooks/stripe')
      .set('stripe-signature', signed.signature).set('Content-Type', 'application/json').send(signed.payload).expect(200)

    expect(transaction.subscription.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { organizationId: 'organization-id' },
      create: expect.objectContaining({ planId: targetPlan.id, status: SubscriptionStatus.ACTIVE, billingCycle: BillingCycle.MONTHLY }),
    }))
    expect(transaction.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        action: 'SUBSCRIPTION_PLAN_CHANGED',
        actorUserId: 'user-id',
        actorRole: MembershipRole.OWNER,
      }),
    }))
  })
})
