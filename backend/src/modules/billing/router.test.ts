import express from 'express'
import { BillingCycle, MembershipRole, MembershipStatus, Prisma, SubscriptionStatus, type Plan, type PrismaClient, type Subscription } from '@prisma/client'
import request from 'supertest'
import Stripe from 'stripe'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { signAccessToken } from '../../auth/security.js'
import { createBillingRouter, createEntitlementRouter } from './router.js'

const organizationId = 'f7a0b673-b7dd-44d3-a790-148925410001'
const userId = 'f7a0b673-b7dd-44d3-a790-148925410002'
const membershipId = 'f7a0b673-b7dd-44d3-a790-148925410003'

function makePlan(name: string, price: number, overrides: Partial<Plan> = {}): Plan {
  return {
    id: `f7a0b673-b7dd-44d3-a790-${name === 'Free' ? '148925410010' : name === 'Starter' ? '148925410011' : '148925410012'}`,
    name,
    monthlyPrice: new Prisma.Decimal(price),
    currency: 'INR',
    seatLimit: name === 'Free' ? 3 : name === 'Starter' ? 10 : 50,
    projectLimit: name === 'Professional' ? null : name === 'Starter' ? 20 : 2,
    apiRequestsPerMonth: name === 'Free' ? 1_000 : name === 'Starter' ? 10_000 : 100_000,
    features: { advancedAnalytics: name === 'Professional' },
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  }
}

const freePlan = makePlan('Free', 0)
const starterPlan = makePlan('Starter', 499)
const proPlan = makePlan('Professional', 999)

function makeSubscription(plan: Plan = freePlan, overrides: Partial<Subscription> = {}): Subscription {
  return {
    id: 'f7a0b673-b7dd-44d3-a790-148925410020',
    organizationId,
    planId: plan.id,
    status: SubscriptionStatus.ACTIVE,
    billingCycle: BillingCycle.MONTHLY,
    renewsAt: null,
    graceEndsAt: null,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  }
}

function createHarness(options: {
  role?: MembershipRole
  plan?: Plan
  plans?: Plan[]
  subscription?: Subscription | null
} = {}) {
  vi.stubEnv('JWT_SECRET', 'billing-router-test-jwt-secret-over-32-bytes')
  vi.stubEnv('WEB_ORIGIN', 'http://localhost:5173')
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_billing_router_unit_test')
  vi.stubEnv('STRIPE_PRICE_STARTER_MONTHLY', 'price_starter_monthly')
  vi.stubEnv('STRIPE_PRICE_PROFESSIONAL_MONTHLY', 'price_professional_monthly')
  const plan = options.plan ?? freePlan
  const subscription = options.subscription === undefined ? makeSubscription(plan) : options.subscription
  const plans = options.plans ?? [freePlan, starterPlan, proPlan]
  const database = {
    membership: {
      findUnique: vi.fn().mockResolvedValue({
        id: membershipId,
        organizationId,
        userId,
        role: options.role ?? MembershipRole.OWNER,
        status: MembershipStatus.ACTIVE,
        user: { id: userId, name: 'Billing Owner', email: 'owner@example.test' },
        organization: { id: organizationId, name: 'Billing Test Organization' },
      }),
      count: vi.fn().mockResolvedValue(3),
    },
    plan: {
      findMany: vi.fn().mockResolvedValue(plans),
      findUnique: vi.fn(async ({ where }: { where: { id?: string; name?: string } }) =>
        plans.find((candidate) => candidate.id === where.id || candidate.name === where.name) ?? null),
    },
    subscription: { findUnique: vi.fn().mockResolvedValue(subscription ? { ...subscription, plan } : null) },
    invitation: { count: vi.fn().mockResolvedValue(1) },
    project: { count: vi.fn().mockResolvedValue(2) },
    usageCounter: { findUnique: vi.fn().mockResolvedValue({ value: 400 }) },
    customer: { count: vi.fn().mockResolvedValue(4) },
    task: { groupBy: vi.fn().mockResolvedValue([{ status: 'TODO', _count: { _all: 2 } }]) },
  } as unknown as PrismaClient

  const stripe = new Stripe('sk_test_billing_router_unit_test')
  vi.spyOn(stripe.prices, 'retrieve').mockImplementation(async (id) => ({
    id,
    active: true,
    currency: 'inr',
    unit_amount: id === 'price_starter_monthly' ? 49_900 : 99_900,
    recurring: { interval: 'month', interval_count: 1 },
  } as Stripe.Price))
  const factory = () => stripe
  const app = express()
  app.use(express.json())
  app.use('/v1/billing', createBillingRouter(database, factory))
  app.use('/v1/analytics', createEntitlementRouter(database))
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    const status = typeof error === 'object' && error !== null && 'status' in error ? Number(error.status) : 500
    const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : 'INTERNAL_ERROR'
    response.status(status).json({ error: { code, message: error instanceof Error ? error.message : 'Unexpected error', ...(typeof error === 'object' && error !== null && 'details' in error ? { details: error.details } : {}) } })
  })
  const authorization = `Bearer ${signAccessToken(userId)}`
  return { app, database, stripe, authorization }
}

afterEach(() => vi.unstubAllEnvs())

describe('billing and entitlement APIs', () => {
  it('returns plan, subscription, and usage information with role checks', async () => {
    const { app, authorization } = createHarness()
    const plans = await request(app).get('/v1/billing/plans').set('Authorization', authorization).expect(200)
    expect(plans.body.items).toHaveLength(3)
    expect(plans.body.items[0]).toMatchObject({ name: 'Free', isCurrent: true, features: { ADVANCED_ANALYTICS: false } })

    const subscription = await request(app).get('/v1/billing/subscription').set('Authorization', authorization).expect(200)
    expect(subscription.body.item).toMatchObject({ status: 'ACTIVE', plan: { name: 'Free' }, effectivePlan: { name: 'Free' } })

    const usage = await request(app).get('/v1/billing/usage').set('Authorization', authorization).expect(200)
    expect(usage.body).toMatchObject({
      plan: { name: 'Free' },
      seats: { used: 4, limit: 3, upgradePlan: 'Starter' },
      projects: { used: 2, limit: 2, upgradePlan: 'Starter' },
      apiRequests: { used: 400, limit: 1_000, upgradePlan: 'Starter' },
    })

    const admin = createHarness({ role: MembershipRole.ADMIN })
    await request(admin.app).get('/v1/billing/usage').set('Authorization', admin.authorization).expect(200)
    await request(admin.app).get('/v1/billing/subscription').set('Authorization', admin.authorization).expect(403)
    await request(admin.app).get('/v1/billing/invoices').set('Authorization', admin.authorization).expect(403)
    const manager = createHarness({ role: MembershipRole.MANAGER })
    await request(manager.app).get('/v1/billing/usage').set('Authorization', manager.authorization).expect(403)
  })

  it('paginates Stripe invoice history and validates cursors', async () => {
    const subscription = makeSubscription(proPlan, { stripeCustomerId: 'cus_billing_test' })
    const { app, authorization, stripe } = createHarness({ plan: proPlan, subscription })
    vi.spyOn(stripe.invoices, 'list').mockResolvedValue({
      data: [{
        id: 'in_test_invoice', number: 'INV-100', status: 'paid', currency: 'inr', amount_paid: 99_900,
        amount_due: 99_900, created: 1_794_557_400, hosted_invoice_url: 'https://invoice.example/test', invoice_pdf: null,
      } as Stripe.Invoice],
      has_more: false,
      object: 'list',
      url: '/v1/invoices',
    } as Stripe.ApiList<Stripe.Invoice>)
    const response = await request(app).get('/v1/billing/invoices?pageSize=10&startingAfter=in_cursor')
      .set('Authorization', authorization).expect(200)
    expect(response.body).toMatchObject({
      items: [{ id: 'in_test_invoice', amountPaid: 999, currency: 'INR', hostedInvoiceUrl: 'https://invoice.example/test' }],
      hasMore: false,
      nextCursor: null,
    })
    expect(stripe.invoices.list).toHaveBeenCalledWith({ customer: 'cus_billing_test', limit: 10, starting_after: 'in_cursor' })
    await request(app).get('/v1/billing/invoices?startingAfter=invalid').set('Authorization', authorization).expect(400)

    const noCustomer = createHarness({ subscription: makeSubscription(proPlan) })
    await request(noCustomer.app).get('/v1/billing/invoices').set('Authorization', noCustomer.authorization)
      .expect(200, { items: [], hasMore: false, nextCursor: null })
  })

  it('validates plan changes and creates checkout without changing local subscription state', async () => {
    const { app, authorization, stripe, database } = createHarness()
    vi.spyOn(stripe.checkout.sessions, 'create').mockResolvedValue({
      id: 'cs_test_checkout',
      url: 'https://checkout.stripe.com/c/pay/cs_test_checkout',
    } as Stripe.Response<Stripe.Checkout.Session>)

    await request(app).post('/v1/billing/plan-changes').set('Authorization', authorization).send({ planId: 'bad-id' }).expect(400)
    await request(app).post('/v1/billing/plan-changes').set('Authorization', authorization).send({ planId: starterPlan.id, extra: true }).expect(400)
    const response = await request(app).post('/v1/billing/plan-changes').set('Authorization', authorization)
      .send({ planId: starterPlan.id }).expect(201)
    expect(response.body).toEqual({ checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_checkout', planChange: 'checkout' })
    expect(stripe.checkout.sessions.create).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'subscription',
      client_reference_id: organizationId,
      line_items: [{ price: 'price_starter_monthly', quantity: 1 }],
    }))
    expect(database.subscription.findUnique).toHaveBeenCalled()
  })

  it('enforces the Advanced Analytics entitlement on the server', async () => {
    const free = createHarness()
    const denied = await request(free.app).get('/v1/analytics/summary').set('Authorization', free.authorization).expect(403)
    expect(denied.body.error).toMatchObject({
      code: 'FEATURE_NOT_AVAILABLE',
      details: { entitlement: 'ADVANCED_ANALYTICS', currentPlan: 'Free', upgradePlan: 'Professional' },
    })

    const professional = createHarness({ plan: proPlan, subscription: makeSubscription(proPlan) })
    const allowed = await request(professional.app).get('/v1/analytics/summary')
      .set('Authorization', professional.authorization).expect(200)
    expect(allowed.body).toMatchObject({ plan: 'Professional', activeProjects: 2, activeCustomers: 4 })
    expect(allowed.body.tasksByStatus).toMatchObject({ TODO: 2 })
  })
})
