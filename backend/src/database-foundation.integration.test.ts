import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MembershipRole, PrismaClient } from '@prisma/client'
import { seedDefaultPlans } from '../prisma/seed-plans.js'

const testDatabaseUrl = process.env.TEST_DATABASE_URL

if (process.env.CI === 'true' && !testDatabaseUrl) {
  throw new Error('Refusing to skip database foundation integration tests in CI without TEST_DATABASE_URL')
}
if (testDatabaseUrl) {
  const testDatabaseName = decodeURIComponent(new URL(testDatabaseUrl).pathname.slice(1))
  if (!testDatabaseName.endsWith('_test')) {
    throw new Error('Refusing database integration tests unless TEST_DATABASE_URL database name ends in _test')
  }
  if (process.env.DATABASE_URL === testDatabaseUrl) {
    throw new Error('Refusing database integration tests when TEST_DATABASE_URL matches DATABASE_URL')
  }
}

const integration = testDatabaseUrl ? describe : describe.skip
const prisma = new PrismaClient({
  datasources: { db: { url: testDatabaseUrl ?? 'postgresql://test:test@localhost:5432/flowsuite_test' } },
})

async function createAuditFixture() {
  const organizationId = randomUUID()
  const userId = randomUUID()
  const organization = await prisma.organization.create({
    data: { id: organizationId, name: `Audit Org ${organizationId}` },
  })
  const user = await prisma.user.create({
    data: {
      id: userId,
      name: `Audit Actor ${userId}`,
      email: `${userId}@example.test`,
      passwordHash: 'test-hash',
    },
  })
  const membership = await prisma.membership.create({
    data: {
      organizationId,
      userId,
      role: MembershipRole.MANAGER,
    },
  })
  const auditLog = await prisma.auditLog.create({
    data: {
      organizationId,
      organizationName: organization.name,
      actorMembershipId: membership.id,
      actorUserId: user.id,
      actorName: user.name,
      actorEmail: user.email,
      actorRole: membership.role,
      action: 'TEST_EVENT',
    },
  })

  return { organization, user, membership, auditLog }
}

integration('database foundation integration', () => {
  beforeAll(async () => {
    await prisma.$connect()
  })

  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('preserves audit history after its organization is deleted', async () => {
    const { organization, auditLog } = await createAuditFixture()

    await prisma.organization.delete({ where: { id: organization.id } })

    await expect(prisma.organization.findUnique({ where: { id: organization.id } })).resolves.toBeNull()
    await expect(prisma.auditLog.findUnique({ where: { id: auditLog.id } })).resolves.toMatchObject({
      organizationId: organization.id,
      organizationName: organization.name,
      actorName: expect.stringContaining('Audit Actor'),
      actorRole: MembershipRole.MANAGER,
    })
    await expect(prisma.auditLog.findMany({ where: { organizationId: organization.id } })).resolves.toHaveLength(1)
  })

  it('preserves audit history after membership and user deletion', async () => {
    const { membership, user, auditLog } = await createAuditFixture()

    await prisma.membership.delete({ where: { id: membership.id } })
    await prisma.user.delete({ where: { id: user.id } })

    await expect(prisma.auditLog.findUnique({ where: { id: auditLog.id } })).resolves.toMatchObject({
      actorMembershipId: membership.id,
      actorUserId: user.id,
      actorName: user.name,
      actorEmail: user.email,
      actorRole: MembershipRole.MANAGER,
    })
  })

  it('rejects audit UPDATE, DELETE and TRUNCATE at the database level', async () => {
    const { auditLog } = await createAuditFixture()

    await expect(
      prisma.$executeRaw`UPDATE "audit_logs" SET "action" = 'MUTATED' WHERE "id" = ${auditLog.id}::uuid`,
    ).rejects.toThrow(/append-only/i)
    await expect(
      prisma.$executeRaw`DELETE FROM "audit_logs" WHERE "id" = ${auditLog.id}::uuid`,
    ).rejects.toThrow(/append-only/i)

    await expect(prisma.auditLog.findUnique({ where: { id: auditLog.id } })).resolves.toMatchObject({ id: auditLog.id })
    await expect(prisma.$executeRaw`TRUNCATE TABLE "audit_logs"`).rejects.toThrow(/append-only/i)
    await expect(prisma.auditLog.findUnique({ where: { id: auditLog.id } })).resolves.toMatchObject({ id: auditLog.id })
  })

  it('seeds all default plans with approved limits and remains idempotent', async () => {
    await seedDefaultPlans(prisma)
    await seedDefaultPlans(prisma)

    const plans = await prisma.plan.findMany({
      where: { name: { in: ['Free', 'Starter', 'Professional'] } },
      orderBy: { name: 'asc' },
    })

    expect(plans).toHaveLength(3)
    expect(
      plans.map((plan) => ({
        ...plan,
        monthlyPrice: plan.monthlyPrice.toNumber(),
      })),
    ).toMatchObject([
      {
        name: 'Free',
        monthlyPrice: 0,
        currency: 'INR',
        seatLimit: 3,
        projectLimit: 2,
        apiRequestsPerMonth: 1_000,
        features: { advancedAnalytics: false },
      },
      {
        name: 'Professional',
        monthlyPrice: 999,
        currency: 'INR',
        seatLimit: 50,
        projectLimit: null,
        apiRequestsPerMonth: 100_000,
        features: { advancedAnalytics: true },
      },
      {
        name: 'Starter',
        monthlyPrice: 499,
        currency: 'INR',
        seatLimit: 10,
        projectLimit: 20,
        apiRequestsPerMonth: 10_000,
        features: { advancedAnalytics: false },
      },
    ])
    await expect(prisma.plan.count({ where: { name: { in: ['Free', 'Starter', 'Professional'] } } })).resolves.toBe(3)

    await prisma.plan.update({ where: { name: 'Free' }, data: { seatLimit: 7 } })
    await seedDefaultPlans(prisma)
    await expect(prisma.plan.findUnique({ where: { name: 'Free' } })).resolves.toMatchObject({ seatLimit: 7 })
    await prisma.plan.update({ where: { name: 'Free' }, data: { seatLimit: 3 } })
  })
})
