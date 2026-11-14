import { Prisma, SubscriptionStatus, type Plan, type PrismaClient } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { currentBillingPeriod, effectivePlan, planHasEntitlement } from './limits.js'

function plan(features: Prisma.JsonObject): Plan {
  return {
    id: 'plan-id',
    name: 'Test',
    monthlyPrice: new Prisma.Decimal(999),
    currency: 'INR',
    seatLimit: 10,
    projectLimit: 20,
    apiRequestsPerMonth: 10_000,
    features,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  }
}

describe('billing limits', () => {
  it('uses UTC calendar-month periods at month and year boundaries', () => {
    expect(currentBillingPeriod(new Date('2026-12-31T23:59:59-05:00'))).toEqual({
      start: new Date('2027-01-01T00:00:00Z'),
      end: new Date('2027-02-01T00:00:00Z'),
    })
  })

  it('resolves named feature entitlements from plan configuration', () => {
    expect(planHasEntitlement(plan({ advancedAnalytics: true }), 'ADVANCED_ANALYTICS')).toBe(true)
    expect(planHasEntitlement(plan({ advancedAnalytics: false }), 'ADVANCED_ANALYTICS')).toBe(false)
    expect(planHasEntitlement(plan({}), 'ADVANCED_ANALYTICS')).toBe(false)
  })

  it('applies paid access during the grace and cancellation periods, then falls back to Free', async () => {
    const free = { ...plan({}), id: 'free-plan', name: 'Free' }
    const paid = { ...plan({ advancedAnalytics: true }), id: 'paid-plan', name: 'Professional' }
    const now = new Date('2026-11-13T12:00:00Z')
    const database = {
      plan: { findUnique: vi.fn().mockResolvedValue(free) },
    } as unknown as PrismaClient

    await expect(effectivePlan(database, {
      plan: paid,
      status: SubscriptionStatus.PAST_DUE,
      renewsAt: null,
      graceEndsAt: new Date('2026-11-20T12:00:00Z'),
    }, now)).resolves.toBe(paid)
    await expect(effectivePlan(database, {
      plan: paid,
      status: SubscriptionStatus.PAST_DUE,
      renewsAt: null,
      graceEndsAt: now,
    }, now)).resolves.toBe(free)
    await expect(effectivePlan(database, {
      plan: paid,
      status: SubscriptionStatus.CANCELLED,
      renewsAt: new Date('2026-12-01T00:00:00Z'),
      graceEndsAt: null,
    }, now)).resolves.toBe(paid)
    await expect(effectivePlan(database, {
      plan: paid,
      status: SubscriptionStatus.CANCELLED,
      renewsAt: now,
      graceEndsAt: null,
    }, now)).resolves.toBe(free)
    await expect(effectivePlan(database, {
      plan: paid,
      status: SubscriptionStatus.ACTIVE,
      renewsAt: null,
      graceEndsAt: null,
    }, now)).resolves.toBe(paid)
  })
})
