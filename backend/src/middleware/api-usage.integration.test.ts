import { randomUUID } from 'node:crypto'
import express from 'express'
import { MembershipRole, MembershipStatus, PrismaClient, UsageMetric } from '@prisma/client'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { seedDefaultPlans } from '../../prisma/seed-plans.js'
import { signAccessToken } from '../auth/security.js'
import { currentBillingPeriod } from '../modules/billing/limits.js'
import { createApiUsageMiddleware } from './api-usage.js'

const testDatabaseUrl = process.env.TEST_DATABASE_URL

if (process.env.CI === 'true' && !testDatabaseUrl) {
  throw new Error('Refusing to skip API usage integration tests in CI without TEST_DATABASE_URL')
}
if (testDatabaseUrl) {
  const databaseName = decodeURIComponent(new URL(testDatabaseUrl).pathname.slice(1))
  if (!databaseName.endsWith('_test')) {
    throw new Error('Refusing API usage integration tests unless TEST_DATABASE_URL database name ends in _test')
  }
  if (process.env.DATABASE_URL === testDatabaseUrl) {
    throw new Error('Refusing API usage integration tests when TEST_DATABASE_URL matches DATABASE_URL')
  }
}

const integration = testDatabaseUrl ? describe : describe.skip
const database = new PrismaClient({
  datasources: { db: { url: testDatabaseUrl ?? 'postgresql://test:test@localhost:5432/flowsuite_test' } },
})
const previousJwtSecret = process.env.JWT_SECRET
const jwtSecret = 'phase3-usage-integration-secret-with-at-least-32-bytes'

async function createUsageFixture(initialUsage = 23) {
  const suffix = randomUUID()
  const organization = await database.organization.create({ data: { name: `Usage exclusion ${suffix}` } })
  const user = await database.user.create({
    data: { name: 'Usage exclusion actor', email: `${suffix}@example.test`, passwordHash: 'not-used-by-bearer-tests' },
  })
  await database.membership.create({
    data: { organizationId: organization.id, userId: user.id, role: MembershipRole.OWNER, status: MembershipStatus.ACTIVE },
  })
  const plan = await database.plan.findUniqueOrThrow({ where: { name: 'Free' } })
  await database.subscription.create({ data: { organizationId: organization.id, planId: plan.id } })
  const { start, end } = currentBillingPeriod()
  await database.usageCounter.create({
    data: {
      organizationId: organization.id,
      metric: UsageMetric.API_REQUESTS,
      periodStart: start,
      periodEnd: end,
      value: initialUsage,
    },
  })

  return {
    organizationId: organization.id,
    authorization: `Bearer ${signAccessToken(user.id)}`,
    periodStart: start,
    initialUsage,
    async cleanup() {
      await database.organization.delete({ where: { id: organization.id } })
      await database.user.delete({ where: { id: user.id } })
    },
  }
}

async function readUsage(organizationId: string, periodStart: Date): Promise<number> {
  const usage = await database.usageCounter.findUnique({
    where: { organizationId_metric_periodStart: { organizationId, metric: UsageMetric.API_REQUESTS, periodStart } },
    select: { value: true },
  })
  return usage?.value ?? 0
}

integration('monthly API request limits', () => {
  let app: express.Express

  beforeAll(async () => {
    process.env.JWT_SECRET = jwtSecret
    await database.$connect()
    await seedDefaultPlans(database)
    app = express()
    app.use('/v1', createApiUsageMiddleware(database))
    app.get('/health', (_request, response) => response.json({ status: 'ok', service: 'flowsuite-api' }))
    app.post('/v1/auth/login', (_request, response) => response.json({ ok: true }))
    app.post('/v1/billing/webhooks/razorpay', (_request, response) => response.json({ received: true }))
    app.get('/v1/usage-test', (_request, response) => response.json({ ok: true }))
    app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
      const status = typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number'
        ? error.status
        : 500
      const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
        ? error.code
        : 'INTERNAL_ERROR'
      const details = typeof error === 'object' && error !== null && 'details' in error ? error.details : undefined
      response.status(status).json({ error: { code, message: error instanceof Error ? error.message : 'Unexpected error', ...(details ? { details } : {}) } })
    })
  })

  afterAll(async () => {
    await database.$disconnect()
    if (previousJwtSecret === undefined) delete process.env.JWT_SECRET
    else process.env.JWT_SECRET = previousJwtSecret
  })

  it('does not count authenticated health checks toward monthly API usage', async () => {
    const fixture = await createUsageFixture()
    try {
      const before = await readUsage(fixture.organizationId, fixture.periodStart)
      expect(before).toBe(fixture.initialUsage)

      await request(app).get('/health').set('Authorization', fixture.authorization).expect(200)

      const after = await readUsage(fixture.organizationId, fixture.periodStart)
      expect(after).toBe(before)
    } finally {
      await fixture.cleanup()
    }
  })

  it('does not count authentication endpoints toward monthly API usage', async () => {
    const fixture = await createUsageFixture()
    try {
      const before = await readUsage(fixture.organizationId, fixture.periodStart)
      expect(before).toBe(fixture.initialUsage)

      await request(app).post('/v1/auth/login')
        .set('Authorization', fixture.authorization)
        .send({ email: 'usage-exclusion@example.test', password: 'unused-by-test-route' })
        .expect(200)

      const after = await readUsage(fixture.organizationId, fixture.periodStart)
      expect(after).toBe(before)
    } finally {
      await fixture.cleanup()
    }
  })

  it('does not count the Razorpay webhook endpoint toward monthly API usage', async () => {
    const fixture = await createUsageFixture()
    try {
      const before = await readUsage(fixture.organizationId, fixture.periodStart)
      expect(before).toBe(fixture.initialUsage)

      await request(app).post('/v1/billing/webhooks/razorpay')
        .set('Authorization', fixture.authorization)
        .send({ type: 'test' })
        .expect(200)

      const after = await readUsage(fixture.organizationId, fixture.periodStart)
      expect(after).toBe(before)
    } finally {
      await fixture.cleanup()
    }
  })

  it('serializes concurrent requests and does not count rejected over-limit calls', async () => {
    const suffix = randomUUID()
    const organization = await database.organization.create({ data: { name: `Usage ${suffix}` } })
    const user = await database.user.create({
      data: { name: 'Usage actor', email: `${suffix}@example.test`, passwordHash: 'not-used-by-bearer-tests' },
    })
    await database.membership.create({
      data: { organizationId: organization.id, userId: user.id, role: MembershipRole.OWNER, status: MembershipStatus.ACTIVE },
    })
    const plan = await database.plan.findUniqueOrThrow({ where: { name: 'Free' } })
    await database.subscription.create({ data: { organizationId: organization.id, planId: plan.id } })
    const { start, end } = currentBillingPeriod()
    await database.usageCounter.create({
      data: {
        organizationId: organization.id,
        metric: UsageMetric.API_REQUESTS,
        periodStart: start,
        periodEnd: end,
        value: plan.apiRequestsPerMonth - 1,
      },
    })
    const authorization = `Bearer ${signAccessToken(user.id)}`

    try {
      const results = await Promise.all([
        request(app).get('/v1/usage-test').set('Authorization', authorization),
        request(app).get('/v1/usage-test').set('Authorization', authorization),
      ])
      expect(results.map((result) => result.status).sort()).toEqual([200, 429])
      const rejected = results.find((result) => result.status === 429)
      expect(rejected?.body.error).toMatchObject({
        code: 'API_REQUEST_LIMIT_REACHED',
        details: { currentPlan: 'Free', usage: plan.apiRequestsPerMonth, limit: plan.apiRequestsPerMonth, upgradePlan: 'Starter' },
      })
      await expect(database.usageCounter.findUnique({
        where: {
          organizationId_metric_periodStart: {
            organizationId: organization.id,
            metric: UsageMetric.API_REQUESTS,
            periodStart: start,
          },
        },
        select: { value: true },
      })).resolves.toEqual({ value: plan.apiRequestsPerMonth })
    } finally {
      await database.organization.delete({ where: { id: organization.id } })
      await database.user.delete({ where: { id: user.id } })
    }
  })
})
