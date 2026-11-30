import { BillingCycle, MembershipRole, MembershipStatus, ProjectStatus, UsageMetric, type Plan, type PrismaClient } from '@prisma/client'
import { Router } from 'express'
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
import { razorpayPlanId, razorpayRequest, type RazorpayInvoice, type RazorpaySubscription } from './razorpay.js'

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

export function createBillingRouter(
  database: PrismaClient = prisma,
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
    if (startingAfter !== undefined && (typeof startingAfter !== 'string' || !/^skip_\d+$/.test(startingAfter))) {
      fail(400, 'INVALID_INPUT', 'startingAfter must be a valid Razorpay invoice cursor')
    }
    const subscription = await database.subscription.findUnique({
      where: { organizationId: actor.organizationId },
      select: { razorpaySubscriptionId: true },
    })
    if (!subscription?.razorpaySubscriptionId) {
      response.json({ items: [], hasMore: false, nextCursor: null })
      return
    }
    const skip = startingAfter ? Number(String(startingAfter).slice(5)) : 0
    const invoices = await razorpayRequest<{ items: RazorpayInvoice[]; count: number }>(
      `/invoices?subscription_id=${encodeURIComponent(subscription.razorpaySubscriptionId)}&count=${pageSize}&skip=${skip}`,
    )
    const hasMore = invoices.items.length === pageSize && skip + invoices.items.length < invoices.count
    response.json({
      items: invoices.items.map((invoice) => ({
        id: invoice.id,
        number: invoice.invoice_number ?? invoice.id,
        status: invoice.status,
        currency: invoice.currency.toUpperCase(),
        amountPaid: invoice.amount_paid / 100,
        amountDue: invoice.amount_due / 100,
        createdAt: new Date((invoice.issued_at ?? invoice.created_at) * 1000),
        hostedInvoiceUrl: invoice.short_url ?? null,
        invoicePdfUrl: null,
      })),
      hasMore,
      nextCursor: hasMore ? `skip_${skip + invoices.items.length}` : null,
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

    if (subscription.legacyStripeSubscriptionId) {
      fail(409, 'LEGACY_BILLING_SUBSCRIPTION', 'This organization has an older Stripe subscription. Resolve it before starting Razorpay billing.')
    }
    const existing = subscription.razorpaySubscriptionId
      ? await razorpayRequest<RazorpaySubscription>(`/subscriptions/${encodeURIComponent(subscription.razorpaySubscriptionId)}`)
      : null
    if (existing?.status === 'created' && existing.short_url) {
      if (targetPlan.monthlyPrice.toNumber() <= 0) {
        fail(409, 'CHECKOUT_ALREADY_PENDING', 'Finish or cancel the pending Razorpay checkout before changing to the Free plan')
      }
      const pendingPlanId = await razorpayPlanId(targetPlan)
      if (existing.plan_id !== pendingPlanId) {
        fail(409, 'CHECKOUT_ALREADY_PENDING', 'A Razorpay checkout for another plan is already pending')
      }
      response.status(200).json({ checkoutUrl: existing.short_url, planChange: 'checkout' })
      return
    }
    if (!existing || ['cancelled', 'completed', 'expired'].includes(existing.status)) {
      if (targetPlan.monthlyPrice.toNumber() <= 0) {
        fail(409, 'PLAN_ALREADY_ACTIVE', 'This organization is already on the Free plan')
      }
      const gatewayPlanId = await razorpayPlanId(targetPlan)
      const created = await razorpayRequest<RazorpaySubscription>('/subscriptions', 'POST', {
        plan_id: gatewayPlanId,
        total_count: 1200,
        quantity: 1,
        customer_notify: true,
        notes: { organizationId: actor.organizationId, planId: targetPlan.id },
      })
      if (!created.short_url) fail(502, 'BILLING_PROVIDER_ERROR', 'Razorpay did not return a subscription checkout URL')
      await database.subscription.update({ where: { id: subscription.id }, data: { razorpaySubscriptionId: created.id } })
      response.status(201).json({ checkoutUrl: created.short_url, planChange: 'checkout' })
      return
    }

    const activeStatus = ['active', 'authenticated', 'pending', 'halted'].includes(existing.status)
    if (!activeStatus) fail(409, 'SUBSCRIPTION_NOT_CHANGEABLE', 'The current subscription cannot be changed yet')
    if (targetPlan.monthlyPrice.toNumber() === 0) {
      const cancelled = await razorpayRequest<RazorpaySubscription>(`/subscriptions/${existing.id}/cancel`, 'POST', { cancel_at_cycle_end: true })
      const endTimestamp = cancelled.current_end ?? existing.current_end
      await database.subscription.update({ where: { id: subscription.id }, data: { status: 'CANCELLED', renewsAt: endTimestamp ? new Date(endTimestamp * 1000) : null } })
      response.json({
        planChange: 'cancellation_scheduled',
        effectiveAt: endTimestamp ? new Date(endTimestamp * 1000) : null,
      })
      return
    }

    if (existing.payment_method && existing.payment_method !== 'card') {
      fail(409, 'PLAN_CHANGE_UNSUPPORTED_PAYMENT_METHOD', 'Razorpay allows in-place plan changes only for card subscriptions. Cancel at period end and create a new subscription to change plans.')
    }
    const gatewayPlanId = await razorpayPlanId(targetPlan)
    const downgrade = targetPlan.monthlyPrice.lessThan(subscription.plan.monthlyPrice)
    const changed = await razorpayRequest<RazorpaySubscription>(`/subscriptions/${existing.id}`, 'PATCH', {
      plan_id: gatewayPlanId,
      schedule_change_at: downgrade ? 'cycle_end' : 'now',
      customer_notify: true,
    })
    response.json(downgrade
      ? { planChange: 'downgrade_scheduled', effectiveAt: changed.current_end ? new Date(changed.current_end * 1000) : null }
      : { planChange: 'upgrade_pending_webhook' })
  })

  router.post('/cancel', requireRoles(...billingManagers), async (_request, response) => {
    const actor = context(response)
    const subscription = await database.subscription.findUnique({
      where: { organizationId: actor.organizationId },
      include: { plan: true },
    })
    if (!subscription || !subscription.razorpaySubscriptionId) {
      fail(409, 'NO_PAID_SUBSCRIPTION', 'There is no paid subscription to cancel')
    }
    const cancelled = await razorpayRequest<RazorpaySubscription>(`/subscriptions/${subscription.razorpaySubscriptionId}/cancel`, 'POST', { cancel_at_cycle_end: true })
    const endTimestamp = cancelled.current_end
    await database.subscription.update({ where: { id: subscription.id }, data: { status: 'CANCELLED', renewsAt: endTimestamp ? new Date(endTimestamp * 1000) : subscription.renewsAt } })
    response.json({
      planChange: 'cancellation_scheduled',
      effectiveAt: endTimestamp ? new Date(endTimestamp * 1000) : null,
    })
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
