import { createHmac, timingSafeEqual } from 'node:crypto'
import { Prisma, SubscriptionStatus, type PrismaClient } from '@prisma/client'
import { Router } from 'express'
import { prisma } from '../../lib/prisma.js'

type Entity = {
  id: string; plan_id?: string; status?: string; current_end?: number; ended_at?: number
  customer_id?: string; notes?: Record<string, string>
}
type EventPayload = { event?: string; payload?: { subscription?: { entity?: Entity } } }

function verifySignature(raw: Buffer, signature: string, secret: string): boolean {
  const expected = createHmac('sha256', secret).update(raw).digest('hex')
  const supplied = Buffer.from(signature, 'hex')
  const expectedBytes = Buffer.from(expected, 'hex')
  return supplied.length === expectedBytes.length && timingSafeEqual(supplied, expectedBytes)
}

function subscriptionState(status: string | undefined): SubscriptionStatus {
  if (status === 'active' || status === 'authenticated') return SubscriptionStatus.ACTIVE
  if (status === 'pending' || status === 'halted') return SubscriptionStatus.PAST_DUE
  if (status === 'cancelled' || status === 'completed' || status === 'expired') return SubscriptionStatus.EXPIRED
  return SubscriptionStatus.TRIALING
}

async function processSubscriptionEvent(database: PrismaClient, event: EventPayload, eventId: string) {
  const entity = event.payload?.subscription?.entity
  if (!entity?.id) return
  const plans = await database.plan.findMany()
  const plan = plans.find((candidate) => {
    const name = candidate.name.toUpperCase().replace(/[^A-Z0-9]+/g, '_')
    return process.env[`RAZORPAY_PLAN_${name}_MONTHLY`] === entity.plan_id
  })
  const freePlan = plans.find((candidate) => candidate.name === 'Free')
  const organizationId = entity.notes?.organizationId
  const status = subscriptionState(entity.status)
  await database.$transaction(async (transaction) => {
    await transaction.razorpayWebhookEvent.create({ data: { id: eventId, type: event.event ?? 'unknown' } })
    const current = await transaction.subscription.findUnique({ where: { razorpaySubscriptionId: entity.id } })
    const orgId = organizationId ?? current?.organizationId
    if (!orgId) return
    const existing = current ?? await transaction.subscription.findUnique({ where: { organizationId: orgId } })
    if (existing?.legacyStripeSubscriptionId) throw new Error('Cannot attach Razorpay subscription to an organization with a legacy Stripe subscription')
    const pendingPlanChange = event.event === 'subscription.updated'
      && existing !== null
      && plan !== undefined
      && plan.id !== existing.planId
    const terminal = status === SubscriptionStatus.EXPIRED
    const mappedPlan = terminal ? freePlan : plan
    if (!mappedPlan && !terminal) throw new Error('Razorpay subscription references an unknown plan')
    if (!freePlan) throw new Error('The Free plan is not configured')
    const currentEnd = entity.current_end ? new Date(entity.current_end * 1000) : null
    const effectiveStatus = (event.event === 'subscription.cancelled' || existing?.status === SubscriptionStatus.CANCELLED)
      && currentEnd && currentEnd > new Date()
      ? SubscriptionStatus.CANCELLED
      : status
    const finalPlan = effectiveStatus === SubscriptionStatus.EXPIRED
      ? freePlan
      : pendingPlanChange ? existing?.planId : (mappedPlan ?? existing?.planId)
    if (!finalPlan) throw new Error('Razorpay event cannot be mapped to a configured plan')
    const graceEndsAt = effectiveStatus === SubscriptionStatus.PAST_DUE
      ? existing?.graceEndsAt ?? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
      : null
    const updated = await transaction.subscription.upsert({
      where: { organizationId: orgId },
      create: {
        organizationId: orgId, planId: typeof finalPlan === 'string' ? finalPlan : finalPlan.id,
        status: effectiveStatus, billingCycle: 'MONTHLY', renewsAt: currentEnd,
        graceEndsAt, razorpayCustomerId: entity.customer_id ?? null, razorpaySubscriptionId: entity.id,
      },
      update: {
        planId: typeof finalPlan === 'string' ? finalPlan : finalPlan.id,
        status: effectiveStatus, billingCycle: 'MONTHLY', renewsAt: currentEnd,
        graceEndsAt, razorpayCustomerId: entity.customer_id ?? undefined, razorpaySubscriptionId: entity.id,
      },
    })
    if (!existing || existing.planId !== updated.planId || existing.status !== updated.status) {
      const organization = await transaction.organization.findUnique({ where: { id: orgId }, select: { name: true } })
      if (organization) {
        await transaction.auditLog.create({
          data: {
            organizationId: orgId,
            organizationName: organization.name,
            actorName: 'Razorpay billing',
            action: existing?.planId !== updated.planId ? 'SUBSCRIPTION_PLAN_CHANGED' : 'SUBSCRIPTION_STATUS_CHANGED',
            targetType: 'Subscription',
            targetId: updated.id,
            metadata: {
              previousPlanId: existing?.planId ?? null,
              planId: updated.planId,
              previousStatus: existing?.status ?? null,
              status: updated.status,
              source: 'razorpay_webhook',
            },
          },
        })
      }
    }
  })
}

export function createRazorpayWebhookRouter(database: PrismaClient = prisma): Router {
  const router = Router()
  router.post('/', async (request, response) => {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET
    if (!secret) {
      response.status(503).json({ error: { code: 'BILLING_NOT_CONFIGURED', message: 'Razorpay webhooks are not configured' } })
      return
    }
    const signature = request.get('x-razorpay-signature')
    const eventId = request.get('x-razorpay-event-id')
    if (!signature || !/^[a-f0-9]{64}$/i.test(signature) || !eventId || !Buffer.isBuffer(request.body) || !verifySignature(request.body, signature, secret)) {
      response.status(400).json({ error: { code: 'INVALID_RAZORPAY_SIGNATURE', message: 'A valid Razorpay webhook signature and event ID are required' } })
      return
    }
    let event: EventPayload
    try { event = JSON.parse(request.body.toString('utf8')) as EventPayload } catch {
      response.status(400).json({ error: { code: 'INVALID_WEBHOOK_PAYLOAD', message: 'Razorpay webhook payload is invalid' } })
      return
    }
    try {
      if (!event.event) throw new Error('Razorpay webhook event is missing its type')
      if (['subscription.activated', 'subscription.charged', 'subscription.updated', 'subscription.pending', 'subscription.halted', 'subscription.cancelled', 'subscription.completed'].includes(event.event)) {
        await processSubscriptionEvent(database, event, eventId)
      }
      else await database.razorpayWebhookEvent.create({ data: { id: eventId, type: event.event } })
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const duplicate = await database.razorpayWebhookEvent.findUnique({ where: { id: eventId }, select: { id: true } })
        if (duplicate) { response.status(200).json({ received: true, duplicate: true }); return }
      }
      throw error
    }
    response.status(200).json({ received: true })
  })
  return router
}
