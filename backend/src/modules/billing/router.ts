import { BillingCycle, MembershipRole, MembershipStatus, ProjectStatus, UsageMetric, type Plan, type PrismaClient } from '@prisma/client'
import { Router } from 'express'
import Stripe from 'stripe'
import { prisma } from '../../lib/prisma.js'
import { authenticateWorkspace, requireRoles } from '../../middleware/auth.js'
import {
  bodyRecord,
  context,
  fail,
  pagination,
  validateKeys,
  uuid,
} from '../common.js'
import {
  currentBillingPeriod,
  effectivePlan,
  nextPlanForLimit,
  planHasEntitlement,
} from './limits.js'
import { createStripeClient, stripePriceForPlan, trustedBillingUrl, type StripeFactory } from './stripe.js'

const billingManagers = [MembershipRole.OWNER]
const usageReaders = [MembershipRole.OWNER, MembershipRole.ADMIN]

function publicPlan(plan: Plan, isCurrent = false) {
  return {
    id: plan.id,
    name: plan.name,
    monthlyPrice: plan.monthlyPrice.toNumber(),
    currency: plan.currency.trim(),
    billingCycle: BillingCycle.MONTHLY,
    seatLimit: plan.seatLimit,
    projectLimit: plan.projectLimit,
    apiRequestsPerMonth: plan.apiRequestsPerMonth,
    features: {
      ADVANCED_ANALYTICS: planHasEntitlement(plan, 'ADVANCED_ANALYTICS'),
    },
    isCurrent,
  }
}

function stripeProviderError(error: unknown): never {
  if (error instanceof Stripe.errors.StripeError) {
    fail(502, 'BILLING_PROVIDER_ERROR', 'The billing provider could not complete this request. Please try again.')
  }
  throw error
}

async function stripeRequest<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    return stripeProviderError(error)
  }
}

function stripeActorMetadata(actor: ReturnType<typeof context>, organizationId: string, planId: string) {
  return {
    organizationId,
    planId,
    requestedByMembershipId: actor.membershipId,
    requestedByUserId: actor.userId,
    requestedByName: actor.userName,
    requestedByEmail: actor.userEmail,
    requestedByRole: actor.role,
  }
}

async function createCheckoutSession(
  stripe: Stripe,
  actor: ReturnType<typeof context>,
  plan: Plan,
  priceId: string,
  stripeCustomerId: string | null,
): Promise<string> {
  const metadata = stripeActorMetadata(actor, actor.organizationId, plan.id)
  const session = await stripeRequest(() => stripe.checkout.sessions.create({
    mode: 'subscription',
    line_items: [{ price: priceId, quantity: 1 }],
    ...(stripeCustomerId ? { customer: stripeCustomerId } : {}),
    client_reference_id: actor.organizationId,
    metadata,
    subscription_data: { metadata },
    success_url: trustedBillingUrl('/billing', { checkout: 'success' }),
    cancel_url: trustedBillingUrl('/billing', { checkout: 'cancelled' }),
  }))
  if (!session.url) fail(502, 'BILLING_PROVIDER_ERROR', 'Stripe did not return a checkout URL')
  return session.url
}

async function scheduleDowngrade(
  stripe: Stripe,
  subscription: Stripe.Subscription,
  targetPriceId: string,
  metadata: Stripe.MetadataParam,
): Promise<Date> {
  const item = subscription.items.data[0]
  if (!item || subscription.items.data.length !== 1) {
    fail(409, 'UNSUPPORTED_SUBSCRIPTION', 'This subscription cannot be changed through FlowSuite billing')
  }
  const effectiveAt = new Date(item.current_period_end * 1000)
  if (effectiveAt <= new Date()) {
    fail(409, 'BILLING_PERIOD_ENDED', 'The billing period has ended. Refresh your subscription before changing plans.')
  }
  let schedule: Stripe.SubscriptionSchedule
  if (subscription.schedule) {
    schedule = typeof subscription.schedule === 'string'
      ? await stripeRequest(() => stripe.subscriptionSchedules.retrieve(subscription.schedule as string))
      : subscription.schedule
  } else {
    schedule = await stripeRequest(() => stripe.subscriptionSchedules.create({ from_subscription: subscription.id }))
  }
  const currentPhase = schedule.phases.find((phase) =>
    phase.start_date <= Math.floor(Date.now() / 1000)
    && (phase.end_date === null || phase.end_date > Math.floor(Date.now() / 1000)))
  if (!currentPhase) fail(409, 'UNSUPPORTED_SUBSCRIPTION', 'The current billing phase could not be determined')

  await stripeRequest(() => stripe.subscriptionSchedules.update(schedule.id, {
    end_behavior: 'release',
    phases: [
      {
        start_date: currentPhase.start_date,
        end_date: item.current_period_end,
        items: currentPhase.items.map((phaseItem) => ({
          price: typeof phaseItem.price === 'string' ? phaseItem.price : phaseItem.price.id,
          quantity: phaseItem.quantity ?? 1,
        })),
        proration_behavior: 'none',
      },
      {
        start_date: item.current_period_end,
        iterations: 1,
        items: [{ price: targetPriceId, quantity: item.quantity ?? 1 }],
        proration_behavior: 'none',
        metadata,
      },
    ],
  }))
  return effectiveAt
}

export function createBillingRouter(
  database: PrismaClient = prisma,
  stripeFactory: StripeFactory = createStripeClient,
): Router {
  const router = Router()
  router.use(authenticateWorkspace(database))
  router.use((_request, response, next) => {
    response.setHeader('Cache-Control', 'no-store')
    next()
  })

  router.get('/plans', async (_request, response) => {
    const actor = context(response)
    const [plans, subscription] = await Promise.all([
      database.plan.findMany({
      orderBy: [{ monthlyPrice: 'asc' }, { name: 'asc' }],
      }),
      database.subscription.findUnique({
        where: { organizationId: actor.organizationId },
        include: { plan: true },
      }),
    ])
    const currentPlan = subscription ? await effectivePlan(database, subscription) : null
    response.json({ items: plans.map((plan) => publicPlan(plan, currentPlan?.id === plan.id)) })
  })

  router.get('/subscription', requireRoles(...billingManagers), async (_request, response) => {
    const actor = context(response)
    const subscription = await database.subscription.findUnique({
      where: { organizationId: actor.organizationId },
      include: { plan: true },
    })
    if (!subscription) fail(503, 'SUBSCRIPTION_NOT_CONFIGURED', 'Organization plan is not configured')
    const currentPlan = await effectivePlan(database, subscription)
    response.json({
      item: {
        status: subscription.status,
        billingCycle: subscription.billingCycle,
        renewsAt: subscription.renewsAt,
        graceEndsAt: subscription.graceEndsAt,
        plan: publicPlan(subscription.plan, true),
        effectivePlan: publicPlan(currentPlan, currentPlan.id === subscription.planId),
      },
    })
  })

  router.get('/usage', requireRoles(...usageReaders), async (_request, response) => {
    const actor = context(response)
    const now = new Date()
    const { start } = currentBillingPeriod(now)
    const subscription = await database.subscription.findUnique({
      where: { organizationId: actor.organizationId },
      include: { plan: true },
    })
    if (!subscription) fail(503, 'SUBSCRIPTION_NOT_CONFIGURED', 'Organization plan is not configured')
    const plan = await effectivePlan(database, subscription, now)
    const [activeSeats, pendingInvitations, activeProjects, apiRequests] = await Promise.all([
      database.membership.count({
        where: { organizationId: actor.organizationId, status: MembershipStatus.ACTIVE },
      }),
      database.invitation.count({
        where: { organizationId: actor.organizationId, status: 'PENDING', expiresAt: { gt: now } },
      }),
      database.project.count({
        where: { organizationId: actor.organizationId, status: ProjectStatus.ACTIVE },
      }),
      database.usageCounter.findUnique({
        where: {
          organizationId_metric_periodStart: {
            organizationId: actor.organizationId,
            metric: UsageMetric.API_REQUESTS,
            periodStart: start,
          },
        },
        select: { value: true },
      }),
    ])
    response.json({
      period: { start, end: currentBillingPeriod(now).end },
      subscriptionStatus: subscription.status,
      plan: publicPlan(plan, true),
      seats: {
        used: activeSeats + pendingInvitations,
        limit: plan.seatLimit,
        upgradePlan: await nextPlanForLimit(database, 'seats', plan.seatLimit),
      },
      projects: {
        used: activeProjects,
        limit: plan.projectLimit,
        upgradePlan: await nextPlanForLimit(database, 'projects', plan.projectLimit),
      },
      apiRequests: {
        used: apiRequests?.value ?? 0,
        limit: plan.apiRequestsPerMonth,
        upgradePlan: await nextPlanForLimit(database, 'apiRequests', plan.apiRequestsPerMonth),
      },
    })
  })

  router.get('/invoices', requireRoles(...billingManagers), async (request, response) => {
    const actor = context(response)
    const { pageSize } = pagination(request)
    const startingAfter = request.query.startingAfter
    if (startingAfter !== undefined && (typeof startingAfter !== 'string' || !/^in_[A-Za-z0-9]+$/.test(startingAfter))) {
      fail(400, 'INVALID_INPUT', 'startingAfter must be a valid Stripe invoice ID')
    }
    const subscription = await database.subscription.findUnique({
      where: { organizationId: actor.organizationId },
      select: { stripeCustomerId: true },
    })
    if (!subscription?.stripeCustomerId) {
      response.json({ items: [], hasMore: false, nextCursor: null })
      return
    }
    const invoices = await stripeRequest(() => stripeFactory().invoices.list({
      customer: subscription.stripeCustomerId as string,
      limit: pageSize,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    }))
    response.json({
      items: invoices.data.map((invoice) => ({
        id: invoice.id,
        number: invoice.number,
        status: invoice.status,
        currency: invoice.currency.toUpperCase(),
        amountPaid: invoice.amount_paid / 100,
        amountDue: invoice.amount_due / 100,
        createdAt: new Date(invoice.created * 1000),
        hostedInvoiceUrl: invoice.hosted_invoice_url,
        invoicePdfUrl: invoice.invoice_pdf,
      })),
      hasMore: invoices.has_more,
      nextCursor: invoices.has_more ? invoices.data.at(-1)?.id ?? null : null,
    })
  })

  router.post('/plan-changes', requireRoles(...billingManagers), async (request, response) => {
    const actor = context(response)
    const input = bodyRecord(request)
    validateKeys(input, ['planId'])
    const planId = uuid(input.planId, 'planId')
    const [targetPlan, subscription] = await Promise.all([
      database.plan.findUnique({ where: { id: planId } }),
      database.subscription.findUnique({
        where: { organizationId: actor.organizationId },
        include: { plan: true },
      }),
    ])
    if (!targetPlan) fail(404, 'PLAN_NOT_FOUND', 'Plan not found')
    if (!subscription) fail(503, 'SUBSCRIPTION_NOT_CONFIGURED', 'Organization plan is not configured')
    if (targetPlan.id === subscription.planId) fail(409, 'PLAN_ALREADY_ACTIVE', 'This plan is already active')
    if (targetPlan.currency !== subscription.plan.currency) {
      fail(409, 'CURRENCY_CHANGE_UNSUPPORTED', 'Changing billing currency is not supported')
    }

    const stripe = stripeFactory()
    const targetPriceId = targetPlan.monthlyPrice.toNumber() > 0
      ? await stripePriceForPlan(stripe, targetPlan)
      : null
    const metadata = stripeActorMetadata(actor, actor.organizationId, targetPlan.id)
    const existingStripeSubscription = subscription.stripeSubscriptionId
      ? await stripeRequest(() => stripe.subscriptions.retrieve(subscription.stripeSubscriptionId as string))
      : null
    if (!existingStripeSubscription || ['canceled', 'incomplete_expired'].includes(existingStripeSubscription.status)) {
      if (targetPlan.monthlyPrice.toNumber() <= 0) {
        fail(409, 'PLAN_ALREADY_ACTIVE', 'This organization is already on the Free plan')
      }
      const checkoutUrl = await createCheckoutSession(
        stripe,
        actor,
        targetPlan,
        targetPriceId as string,
        subscription.stripeCustomerId,
      )
      response.status(201).json({ checkoutUrl, planChange: 'checkout' })
      return
    }

    const activeStatus = ['active', 'trialing', 'past_due'].includes(existingStripeSubscription.status)
    if (!activeStatus) fail(409, 'SUBSCRIPTION_NOT_CHANGEABLE', 'The current subscription cannot be changed yet')
    if (targetPlan.monthlyPrice.toNumber() === 0) {
      const cancelled = await stripeRequest(() => stripe.subscriptions.update(existingStripeSubscription.id, {
        cancel_at_period_end: true,
        metadata,
      }))
      const endTimestamp = cancelled.items.data[0]?.current_period_end
      response.json({
        planChange: 'cancellation_scheduled',
        effectiveAt: endTimestamp ? new Date(endTimestamp * 1000) : null,
      })
      return
    }

    if (targetPlan.monthlyPrice.lessThan(subscription.plan.monthlyPrice)) {
      if (!targetPriceId) fail(503, 'BILLING_NOT_CONFIGURED', `Stripe pricing is not configured for the ${targetPlan.name} plan`)
      const effectiveAt = await scheduleDowngrade(stripe, existingStripeSubscription, targetPriceId, metadata)
      response.json({ planChange: 'downgrade_scheduled', effectiveAt })
      return
    }

    const item = existingStripeSubscription.items.data[0]
    if (!item || existingStripeSubscription.items.data.length !== 1) {
      fail(409, 'UNSUPPORTED_SUBSCRIPTION', 'This subscription cannot be changed through FlowSuite billing')
    }
    await stripeRequest(() => stripe.subscriptions.update(existingStripeSubscription.id, {
      items: [{ id: item.id, price: targetPriceId as string }],
      proration_behavior: 'always_invoice',
      payment_behavior: 'pending_if_incomplete',
      metadata,
      cancel_at_period_end: false,
    }))
    response.json({ planChange: 'upgrade_pending_webhook' })
  })

  router.post('/cancel', requireRoles(...billingManagers), async (_request, response) => {
    const actor = context(response)
    const subscription = await database.subscription.findUnique({
      where: { organizationId: actor.organizationId },
      include: { plan: true },
    })
    if (!subscription || !subscription.stripeSubscriptionId) {
      fail(409, 'NO_PAID_SUBSCRIPTION', 'There is no paid subscription to cancel')
    }
    const stripe = stripeFactory()
    const cancelled = await stripeRequest(() => stripe.subscriptions.update(subscription.stripeSubscriptionId as string, {
      cancel_at_period_end: true,
      metadata: stripeActorMetadata(actor, actor.organizationId, subscription.planId),
    }))
    const endTimestamp = cancelled.items.data[0]?.current_period_end
    response.json({
      planChange: 'cancellation_scheduled',
      effectiveAt: endTimestamp ? new Date(endTimestamp * 1000) : null,
    })
  })

  router.delete('/cancellation', requireRoles(...billingManagers), async (_request, response) => {
    const actor = context(response)
    const subscription = await database.subscription.findUnique({
      where: { organizationId: actor.organizationId },
      select: { stripeSubscriptionId: true, planId: true },
    })
    if (!subscription?.stripeSubscriptionId) fail(409, 'NO_PAID_SUBSCRIPTION', 'There is no paid subscription to update')
    const stripe = stripeFactory()
    const updated = await stripeRequest(() => stripe.subscriptions.update(subscription.stripeSubscriptionId as string, {
      cancel_at_period_end: false,
      metadata: stripeActorMetadata(actor, actor.organizationId, subscription.planId),
    }))
    response.json({ planChange: 'cancellation_reversed', status: updated.status })
  })

  return router
}

export function createEntitlementRouter(database: PrismaClient = prisma): Router {
  const router = Router()
  router.use(authenticateWorkspace(database))
  router.get('/summary', async (_request, response) => {
    const actor = context(response)
    const subscription = await database.subscription.findUnique({
      where: { organizationId: actor.organizationId },
      include: { plan: true },
    })
    if (!subscription) fail(503, 'SUBSCRIPTION_NOT_CONFIGURED', 'Organization plan is not configured')
    const plan = await effectivePlan(database, subscription)
    if (!planHasEntitlement(plan, 'ADVANCED_ANALYTICS')) {
      const eligiblePlans = await database.plan.findMany({ orderBy: [{ monthlyPrice: 'asc' }] })
      const upgradePlan = eligiblePlans.find((candidate) =>
        planHasEntitlement(candidate, 'ADVANCED_ANALYTICS'))
      fail(
        403,
        'FEATURE_NOT_AVAILABLE',
        `Advanced analytics is not included in the ${plan.name} plan.${upgradePlan ? ` Upgrade to ${upgradePlan.name} to unlock it.` : ''}`,
        { entitlement: 'ADVANCED_ANALYTICS', currentPlan: plan.name, ...(upgradePlan ? { upgradePlan: upgradePlan.name } : {}) },
      )
    }

    const [projectCount, customerCount, taskCounts] = await Promise.all([
      database.project.count({ where: { organizationId: actor.organizationId, status: ProjectStatus.ACTIVE } }),
      database.customer.count({ where: { organizationId: actor.organizationId, archivedAt: null } }),
      database.task.groupBy({
        by: ['status'],
        where: { organizationId: actor.organizationId },
        _count: { _all: true },
      }),
    ])
    response.json({
      plan: plan.name,
      activeProjects: projectCount,
      activeCustomers: customerCount,
      tasksByStatus: Object.fromEntries(taskCounts.map((entry) => [entry.status, entry._count._all])),
    })
  })
  return router
}
