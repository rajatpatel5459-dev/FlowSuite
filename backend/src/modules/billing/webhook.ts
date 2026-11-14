import { MembershipRole, Prisma, SubscriptionStatus, type PrismaClient } from '@prisma/client'
import { Router } from 'express'
import Stripe from 'stripe'
import { prisma } from '../../lib/prisma.js'
import { billingCycleFromStripeInterval } from './limits.js'
import { createStripeClient, stripeCustomerId, stripePriceId, stripeStatus, type StripeFactory } from './stripe.js'

const GRACE_PERIOD_MS = 7 * 24 * 60 * 60 * 1000

function subscriptionIdFromInvoice(invoice: Stripe.Invoice): string | null {
  const subscription = invoice.parent?.subscription_details?.subscription
  if (!subscription) return null
  return typeof subscription === 'string' ? subscription : subscription.id
}

function dateFromUnix(value: number | null | undefined): Date | null {
  return value ? new Date(value * 1000) : null
}

async function recordSystemAudit(
  transaction: Prisma.TransactionClient,
  organization: { id: string; name: string },
  action: string,
  subscriptionId: string,
  metadata: Prisma.InputJsonValue,
  actor?: { membershipId: string; userId: string; name: string; email: string; role: MembershipRole },
): Promise<void> {
  await transaction.auditLog.create({
    data: {
      organizationId: organization.id,
      organizationName: organization.name,
      actorMembershipId: actor?.membershipId ?? null,
      actorUserId: actor?.userId ?? null,
      actorName: actor?.name ?? 'Stripe billing',
      actorEmail: actor?.email ?? null,
      actorRole: actor?.role ?? null,
      action,
      targetType: 'Subscription',
      targetId: subscriptionId,
      metadata,
    },
  })
}

async function subscriptionRequestActor(
  transaction: Prisma.TransactionClient,
  stripeSubscription: Stripe.Subscription,
  organizationId: string,
) {
  const membershipId = stripeSubscription.metadata.requestedByMembershipId
  const userId = stripeSubscription.metadata.requestedByUserId
  const role = Object.values(MembershipRole).find((candidate) =>
    candidate === stripeSubscription.metadata.requestedByRole)
  if (!membershipId || !userId || !role) return undefined
  const membership = await transaction.membership.findUnique({
    where: { id_organizationId: { id: membershipId, organizationId } },
    include: { user: { select: { id: true, name: true, email: true } } },
  })
  if (!membership || membership.userId !== userId) return undefined
  return {
    membershipId: membership.id,
    userId: membership.user.id,
    name: membership.user.name,
    email: membership.user.email,
    role,
  }
}

async function syncSubscription(
  transaction: Prisma.TransactionClient,
  stripeSubscription: Stripe.Subscription,
  fallbackOrganizationId?: string,
  fallbackPlanId?: string,
): Promise<void> {
  const existing = await transaction.subscription.findUnique({
    where: { stripeSubscriptionId: stripeSubscription.id },
    include: { plan: true, organization: { select: { id: true, name: true } } },
  })
  const organizationId = stripeSubscription.metadata.organizationId
    || existing?.organizationId
    || fallbackOrganizationId
  const requestedPlanId = stripeSubscription.metadata.planId || fallbackPlanId
  if (!organizationId) throw new Error('Stripe subscription is missing its organization reference')
  if (existing && existing.organizationId !== organizationId) {
    throw new Error('Stripe subscription organization does not match its stored owner')
  }

  const organization = await transaction.organization.findUnique({
    where: { id: organizationId },
    select: { id: true, name: true },
  })
  if (!organization) throw new Error('Stripe subscription references an unknown organization')
  const byOrganization = await transaction.subscription.findUnique({
    where: { organizationId },
    include: { plan: true },
  })
  if (byOrganization?.stripeSubscriptionId && byOrganization.stripeSubscriptionId !== stripeSubscription.id) {
    if (byOrganization.status !== SubscriptionStatus.EXPIRED) {
      throw new Error('Organization already has a different active Stripe subscription')
    }
  }

  const mappedStatus = stripeStatus(stripeSubscription.status)
  const cancelledAtPeriodEnd = stripeSubscription.cancel_at_period_end && mappedStatus === 'ACTIVE'
  const status = cancelledAtPeriodEnd ? SubscriptionStatus.CANCELLED : mappedStatus
  const price = stripeSubscription.items.data[0]?.price
  const plans = await transaction.plan.findMany()
  const paidPlan = price
    ? plans.find((plan) => {
      try {
        return stripePriceId(plan) === price.id
      } catch {
        return false
      }
    })
    : undefined
  const freePlan = plans.find((plan) => plan.name === 'Free')
  if (!freePlan) throw new Error('The Free plan is not configured')

  let planId: string
  if (status === SubscriptionStatus.EXPIRED) {
    planId = freePlan.id
  } else if (stripeSubscription.pending_update) {
    planId = existing?.planId ?? byOrganization?.planId ?? freePlan.id
  } else {
    if (!paidPlan || (requestedPlanId && paidPlan.id !== requestedPlanId)) {
      throw new Error('Stripe subscription price does not match the configured plan')
    }
    planId = paidPlan.id
  }

  const periodEnd = price ? dateFromUnix(stripeSubscription.items.data[0]?.current_period_end) : null
  const interval = price?.recurring?.interval
  const graceEndsAt = status === SubscriptionStatus.PAST_DUE
    ? existing?.graceEndsAt
      ? existing.graceEndsAt
      : stripeSubscription.status === 'past_due' ? new Date(Date.now() + GRACE_PERIOD_MS) : null
    : null
  const customerId = stripeCustomerId(stripeSubscription.customer)
  if (!customerId) throw new Error('Stripe subscription is missing its customer')

  const updated = await transaction.subscription.upsert({
    where: { organizationId },
    create: {
      organizationId,
      planId,
      status,
      billingCycle: billingCycleFromStripeInterval(interval),
      renewsAt: periodEnd,
      graceEndsAt,
      stripeCustomerId: customerId,
      stripeSubscriptionId: stripeSubscription.id,
    },
    update: {
      planId,
      status,
      billingCycle: billingCycleFromStripeInterval(interval),
      renewsAt: periodEnd,
      graceEndsAt,
      stripeCustomerId: customerId,
      stripeSubscriptionId: stripeSubscription.id,
    },
  })

  const previousPlan = existing?.planId ?? byOrganization?.planId
  const previousStatus = existing?.status ?? byOrganization?.status
  const requestActor = previousPlan !== planId || status === SubscriptionStatus.CANCELLED
    ? await subscriptionRequestActor(transaction, stripeSubscription, organization.id)
    : undefined
  if (previousPlan !== planId) {
    await recordSystemAudit(transaction, organization, 'SUBSCRIPTION_PLAN_CHANGED', updated.id, {
      previousPlanId: previousPlan ?? null,
      planId,
      source: 'stripe_webhook',
    }, requestActor)
  }
  if (previousStatus !== status) {
    await recordSystemAudit(transaction, organization, 'SUBSCRIPTION_STATUS_CHANGED', updated.id, {
      previousStatus: previousStatus ?? null,
      status,
      source: 'stripe_webhook',
    }, requestActor)
  }
}

async function recordPaymentFailure(
  transaction: Prisma.TransactionClient,
  stripeSubscriptionId: string,
): Promise<void> {
  const subscription = await transaction.subscription.findUnique({
    where: { stripeSubscriptionId },
    include: { organization: { select: { id: true, name: true } } },
  })
  if (!subscription || subscription.status === SubscriptionStatus.EXPIRED) return

  const now = new Date()
  const graceEndsAt = subscription.graceEndsAt && subscription.graceEndsAt > now
    ? subscription.graceEndsAt
    : new Date(now.getTime() + GRACE_PERIOD_MS)
  const changed = subscription.status !== SubscriptionStatus.PAST_DUE
  await transaction.subscription.update({
    where: { id: subscription.id },
    data: { status: SubscriptionStatus.PAST_DUE, graceEndsAt },
  })
  if (changed) {
    await recordSystemAudit(transaction, subscription.organization, 'SUBSCRIPTION_STATUS_CHANGED', subscription.id, {
      previousStatus: subscription.status,
      status: SubscriptionStatus.PAST_DUE,
      graceEndsAt,
      source: 'stripe_webhook',
    })
  }
}

async function processEvent(
  database: PrismaClient,
  stripe: Stripe,
  event: Stripe.Event,
): Promise<void> {
  let retrievedSubscription: Stripe.Subscription | undefined
  let fallbackOrganizationId: string | undefined
  let fallbackPlanId: string | undefined
  if (event.type === 'checkout.session.completed') {
    const session = event.data.object
    if (session.mode === 'subscription' && session.subscription) {
      fallbackOrganizationId = session.metadata?.organizationId
      fallbackPlanId = session.metadata?.planId
      const subscriptionId = typeof session.subscription === 'string'
        ? session.subscription
        : session.subscription.id
      retrievedSubscription = await stripe.subscriptions.retrieve(subscriptionId)
    }
  } else if (event.type === 'invoice.payment_succeeded') {
    const subscriptionId = subscriptionIdFromInvoice(event.data.object)
    if (subscriptionId) retrievedSubscription = await stripe.subscriptions.retrieve(subscriptionId)
  }

  await database.$transaction(async (transaction) => {
    await transaction.stripeWebhookEvent.create({ data: { id: event.id, type: event.type } })

    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object
        if (session.mode !== 'subscription' || !session.subscription) return
        if (!fallbackOrganizationId || !fallbackPlanId || !retrievedSubscription) {
          throw new Error('Stripe checkout session is missing billing metadata')
        }
        await syncSubscription(transaction, retrievedSubscription, fallbackOrganizationId, fallbackPlanId)
        return
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
        await syncSubscription(transaction, event.data.object)
        return
      case 'invoice.payment_failed': {
        const subscriptionId = subscriptionIdFromInvoice(event.data.object)
        if (subscriptionId) await recordPaymentFailure(transaction, subscriptionId)
        return
      }
      case 'invoice.payment_succeeded': {
        if (retrievedSubscription) await syncSubscription(transaction, retrievedSubscription)
        return
      }
      default:
        return
    }
  })
}

export function createStripeWebhookRouter(
  database: PrismaClient = prisma,
  stripeFactory: StripeFactory = createStripeClient,
): Router {
  const router = Router()
  router.post('/', async (request, response) => {
    const secret = process.env.STRIPE_WEBHOOK_SECRET
    if (!secret || !secret.startsWith('whsec_')) {
      response.status(503).json({ error: { code: 'BILLING_NOT_CONFIGURED', message: 'Stripe webhooks are not configured' } })
      return
    }

    const signature = request.get('stripe-signature')
    if (!signature || !Buffer.isBuffer(request.body)) {
      response.status(400).json({ error: { code: 'INVALID_STRIPE_SIGNATURE', message: 'A valid Stripe webhook signature is required' } })
      return
    }

    const stripe = stripeFactory()
    let event: Stripe.Event
    try {
      event = stripe.webhooks.constructEvent(request.body, signature, secret)
    } catch (error) {
      if (error instanceof Stripe.errors.StripeSignatureVerificationError || error instanceof SyntaxError) {
        response.status(400).json({ error: { code: 'INVALID_STRIPE_SIGNATURE', message: 'Stripe webhook signature verification failed' } })
        return
      }
      throw error
    }

    try {
      await processEvent(database, stripe, event)
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const processed = await database.stripeWebhookEvent.findUnique({ where: { id: event.id }, select: { id: true } })
        if (processed) {
          response.status(200).json({ received: true, duplicate: true })
          return
        }
      }
      throw error
    }

    response.status(200).json({ received: true })
  })
  return router
}
