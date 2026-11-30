import { MembershipStatus, UsageMetric, type PrismaClient } from '@prisma/client'
import type { NextFunction, Request, Response } from 'express'
import { verifyAccessToken } from '../auth/security.js'
import { prisma } from '../lib/prisma.js'
import { currentBillingPeriod, effectivePlan, nextPlanForLimit } from '../modules/billing/limits.js'
import { ApiError, fail, withOrganizationLock } from '../modules/common.js'

function isUnmeteredPath(path: string): boolean {
  return path.startsWith('/v1/auth/')
    || path === '/v1/billing/webhooks/razorpay'
}

export function createApiUsageMiddleware(database: PrismaClient = prisma) {
  return async (request: Request, _response: Response, next: NextFunction): Promise<void> => {
    if (isUnmeteredPath(request.originalUrl.split('?')[0] ?? '')) {
      next()
      return
    }

    const authorization = request.get('authorization')
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : ''
    const userId = token ? verifyAccessToken(token) : null
    if (!userId) {
      next()
      return
    }

    try {
      const membership = await database.membership.findUnique({
        where: { userId },
        select: { organizationId: true, status: true },
      })
      if (!membership || membership.status !== MembershipStatus.ACTIVE) {
        next()
        return
      }

      const now = new Date()
      const { start, end } = currentBillingPeriod(now)
      await database.$transaction(async (transaction) => withOrganizationLock(
        transaction,
        membership.organizationId,
        async () => {
          const subscription = await transaction.subscription.findUnique({
            where: { organizationId: membership.organizationId },
            include: { plan: true },
          })
          if (!subscription) fail(503, 'SUBSCRIPTION_NOT_CONFIGURED', 'Organization plan is not configured')
          const plan = await effectivePlan(transaction, subscription, now)
          const usage = await transaction.usageCounter.findUnique({
            where: {
              organizationId_metric_periodStart: {
                organizationId: membership.organizationId,
                metric: UsageMetric.API_REQUESTS,
                periodStart: start,
              },
            },
            select: { id: true, value: true },
          })
          const currentUsage = usage?.value ?? 0
          const limit = plan.apiRequestsPerMonth
          if (currentUsage >= limit) {
            const upgradePlan = await nextPlanForLimit(transaction, 'apiRequests', limit)
            const details = { currentPlan: plan.name, usage: currentUsage, limit, ...(upgradePlan ? { upgradePlan } : {}) }
            const guidance = upgradePlan ? ` Upgrade to ${upgradePlan} to increase this limit.` : ''
            throw new ApiError(
              429,
              'API_REQUEST_LIMIT_REACHED',
              `The ${plan.name} plan's monthly API request limit has been reached (${currentUsage}/${limit}).${guidance}`,
              details,
            )
          }

          if (usage) {
            await transaction.usageCounter.update({ where: { id: usage.id }, data: { value: { increment: 1 } } })
          } else {
            await transaction.usageCounter.create({
              data: {
                organizationId: membership.organizationId,
                metric: UsageMetric.API_REQUESTS,
                periodStart: start,
                periodEnd: end,
                value: 1,
              },
            })
          }
        },
      ))
      next()
    } catch (error) {
      next(error)
    }
  }
}
