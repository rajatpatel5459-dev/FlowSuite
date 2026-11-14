import { BillingCycle, SubscriptionStatus, type Plan, type Prisma, type PrismaClient } from '@prisma/client'
import { fail } from '../common.js'

export type BillingDatabase = PrismaClient | Prisma.TransactionClient
export type LimitMetric = 'seats' | 'projects' | 'apiRequests'

export const entitlementFields = {
  ADVANCED_ANALYTICS: 'advancedAnalytics',
} as const

export type Entitlement = keyof typeof entitlementFields

export function planHasEntitlement(plan: Plan, entitlement: Entitlement): boolean {
  const features: Prisma.JsonObject | null =
    typeof plan.features === 'object' && plan.features !== null && !Array.isArray(plan.features)
      ? plan.features as Prisma.JsonObject
      : null
  return features?.[entitlementFields[entitlement]] === true
}

export async function effectivePlan(
  database: BillingDatabase,
  subscription: { plan: Plan; status: SubscriptionStatus; renewsAt: Date | null; graceEndsAt: Date | null },
  now = new Date(),
): Promise<Plan> {
  const paidAccess =
    subscription.status === SubscriptionStatus.ACTIVE
    || subscription.status === SubscriptionStatus.TRIALING
    || (subscription.status === SubscriptionStatus.PAST_DUE
      && subscription.graceEndsAt !== null
      && subscription.graceEndsAt > now)
    || (subscription.status === SubscriptionStatus.CANCELLED
      && subscription.renewsAt !== null
      && subscription.renewsAt > now)
  if (paidAccess) return subscription.plan

  const freePlan = await database.plan.findUnique({ where: { name: 'Free' } })
  if (!freePlan) fail(503, 'SUBSCRIPTION_NOT_CONFIGURED', 'The Free plan is not configured')
  return freePlan
}

export function planLimit(plan: Plan, metric: LimitMetric): number | null {
  if (metric === 'seats') return plan.seatLimit
  if (metric === 'projects') return plan.projectLimit
  return plan.apiRequestsPerMonth
}

export async function nextPlanForLimit(
  database: BillingDatabase,
  metric: LimitMetric,
  currentLimit: number | null,
): Promise<string | null> {
  const plans = await database.plan.findMany({ orderBy: [{ monthlyPrice: 'asc' }, { name: 'asc' }] })
  const next = plans.find((plan) => {
    const limit = planLimit(plan, metric)
    return limit !== null && (currentLimit === null || limit > currentLimit)
  })
  return next?.name ?? null
}

export function usageLimitErrorDetails(
  currentPlan: string,
  usage: number,
  limit: number,
  upgradePlan: string | null,
): Prisma.InputJsonObject {
  return {
    currentPlan,
    usage,
    limit,
    ...(upgradePlan ? { upgradePlan } : {}),
  }
}

export function currentBillingPeriod(now = new Date()): { start: Date; end: Date } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
  return { start, end }
}

export function billingCycleFromStripeInterval(interval: string | undefined): BillingCycle {
  return interval === 'year' ? BillingCycle.YEARLY : BillingCycle.MONTHLY
}
