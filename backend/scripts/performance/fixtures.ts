import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import bcrypt from 'bcrypt'
import {
  BillingCycle,
  InvitationStatus,
  MembershipRole,
  MembershipStatus,
  PrismaClient,
  ProjectStatus,
  SubscriptionStatus,
  TaskStatus,
} from '@prisma/client'
import { spawnSync } from 'node:child_process'
import { createOpaqueToken, hashOpaqueToken, normalizeEmail } from '../../src/auth/security.js'
import {
  assertEmptyApplicationState,
  assertExpectedMigratedCatalog,
  assertFreshDatabaseSnapshot,
  type DatabaseFreshnessSnapshot,
} from './fixture-safety.js'
import {
  assertDatabaseIdentity,
  assertSafeDatabaseTarget,
  deterministicProjectId,
  expectedDatabaseName,
  type DatabaseIdentity,
} from './metrics.js'

const ACTIVE_MEMBERS = 25
const PROJECTS = 24
const TASKS = 288
const CUSTOMERS = 100
const INVITATIONS = 20

function requiredEnvironment(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing required benchmark setting: ${name}`)
  return value
}

function assertBenchmarkEnvironment(): {
  runId: string
  databaseName: string
  databaseUser: string
  ownerEmail: string
  ownerPassword: string
} {
  const runId = requiredEnvironment('BENCHMARK_RUN_ID')
  const expectedProject = `flowsuite-perf-${runId}`
  if (!/^[a-f0-9]{32}$/.test(runId) || process.env.BENCHMARK_COMPOSE_PROJECT !== expectedProject) {
    throw new Error('Refusing to prepare an unverified benchmark Compose project')
  }

  const databaseName = expectedDatabaseName(runId)
  if (process.env.BENCHMARK_DATABASE !== databaseName) {
    throw new Error('Refusing an unexpected benchmark database name')
  }

  const databaseUser = requiredEnvironment('BENCHMARK_DB_USER')
  const databaseUrl = requiredEnvironment('DATABASE_URL')
  assertSafeDatabaseTarget(databaseUrl, runId, databaseUser)
  const expectedServerIdentity = requiredEnvironment('BENCHMARK_EXPECTED_SERVER_ID')
  if (!/^[1-9]\d*$/.test(expectedServerIdentity)) {
    throw new Error('Missing host-verified PostgreSQL server identity')
  }

  const ownerEmail = normalizeEmail(requiredEnvironment('BENCHMARK_OWNER_EMAIL'))
  const ownerPassword = requiredEnvironment('BENCHMARK_OWNER_PASSWORD')
  if (!ownerEmail.endsWith('.test') || !/^[^\s@]+@[^\s@]+$/.test(ownerEmail)) {
    throw new Error('Benchmark owner email must use a reserved .test domain')
  }
  const databasePassword = decodeURIComponent(new URL(databaseUrl).password)
  if (
    !/^[a-fA-F0-9]{64}$/.test(ownerPassword)
    || !/^[a-fA-F0-9]{64}$/.test(databasePassword)
    || ownerPassword === databasePassword
  ) {
    throw new Error('Benchmark database and Owner passwords must be distinct 64-character hexadecimal secrets')
  }
  if (!/^[a-f0-9]{64}$/.test(requiredEnvironment('BENCHMARK_DB_VERIFICATION_ID'))) {
    throw new Error('Missing host-verified benchmark database authorization')
  }

  return { runId, databaseName, databaseUser, ownerEmail, ownerPassword }
}

async function databaseIdentity(database: PrismaClient): Promise<DatabaseIdentity> {
  const rows = await database.$queryRaw<DatabaseIdentity[]>`
    SELECT
      current_database() AS "databaseName",
      current_user AS "username",
      (SELECT system_identifier::text FROM pg_control_system()) AS "serverIdentity"
  `
  if (rows.length !== 1) throw new Error('Could not verify the benchmark database identity')
  return rows[0]
}

function runMigrations(): void {
  const result = spawnSync('npm', ['run', 'db:migrate:deploy'], {
    cwd: process.cwd(),
    env: process.env,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  })
  if (result.error || result.status !== 0) {
    throw new Error(`Benchmark migration deployment failed${result.status === null ? '' : ` (exit ${result.status})`}`)
  }
}

async function databaseCatalogSnapshot(database: PrismaClient): Promise<DatabaseFreshnessSnapshot> {
  const rows = await database.$queryRaw<DatabaseFreshnessSnapshot[]>`
    SELECT
      COALESCE((
        SELECT array_agg(nspname ORDER BY nspname)
        FROM pg_namespace
        WHERE nspname NOT IN ('public', 'pg_catalog', 'information_schema', 'pg_toast')
          AND nspname !~ '^pg_temp_[0-9]+$'
          AND nspname !~ '^pg_toast_temp_[0-9]+$'
      ), ARRAY[]::text[]) AS "unexpectedSchemas",
      COALESCE((
        SELECT array_agg(format('%I.%I', n.nspname, c.relname) ORDER BY c.relname)
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f', 'c')
      ), ARRAY[]::text[]) AS "applicationRelations",
      (SELECT count(*)::text FROM pg_largeobject_metadata) AS "largeObjectCount"
  `
  if (rows.length !== 1) throw new Error('Could not inspect benchmark database objects')
  return rows[0]
}

async function assertDatabaseIsFresh(database: PrismaClient): Promise<void> {
  assertFreshDatabaseSnapshot(await databaseCatalogSnapshot(database))
}

async function assertMigratedCatalog(database: PrismaClient): Promise<void> {
  assertExpectedMigratedCatalog(await databaseCatalogSnapshot(database))
}

async function assertApplicationIsEmpty(database: PrismaClient): Promise<void> {
  const [
    organizations,
    users,
    memberships,
    invitations,
    projects,
    projectAssignments,
    tasks,
    customers,
    plans,
    subscriptions,
    usageCounters,
    auditLogs,
    refreshSessions,
    passwordResetTokens,
    stripeWebhookEvents,
  ] = await Promise.all([
    database.organization.count(),
    database.user.count(),
    database.membership.count(),
    database.invitation.count(),
    database.project.count(),
    database.projectAssignment.count(),
    database.task.count(),
    database.customer.count(),
    database.plan.count(),
    database.subscription.count(),
    database.usageCounter.count(),
    database.auditLog.count(),
    database.refreshSession.count(),
    database.passwordResetToken.count(),
    database.stripeWebhookEvent.count(),
  ])
  assertEmptyApplicationState({
    organizations,
    users,
    memberships,
    invitations,
    projects,
    project_assignments: projectAssignments,
    tasks,
    customers,
    plans,
    subscriptions,
    usage_counters: usageCounters,
    audit_logs: auditLogs,
    refresh_sessions: refreshSessions,
    password_reset_tokens: passwordResetTokens,
    stripe_webhook_events: stripeWebhookEvents,
  })
}

function makeProjectIds(runId: string): string[] {
  return Array.from({ length: PROJECTS }, (_, index) => (
    index === 0 ? deterministicProjectId(runId) : randomUUID()
  ))
}

async function createFixtures(
  database: PrismaClient,
  runId: string,
  ownerEmail: string,
  ownerPassword: string,
): Promise<void> {
  const organizationId = randomUUID()
  const userIds = Array.from({ length: ACTIVE_MEMBERS }, () => randomUUID())
  const membershipIds = Array.from({ length: ACTIVE_MEMBERS }, () => randomUUID())
  const projectIds = makeProjectIds(runId)
  const passwordHash = await bcrypt.hash(ownerPassword, 12)
  const now = new Date()
  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000)

  await database.$transaction(async (transaction) => {
    const plan = await transaction.plan.create({
      data: {
        name: 'Professional',
        monthlyPrice: 999,
        currency: 'INR',
        seatLimit: 50,
        projectLimit: null,
        apiRequestsPerMonth: 100_000,
        features: { advancedAnalytics: true },
      },
    })

    await transaction.organization.create({
      data: { id: organizationId, name: 'FlowSuite Performance Benchmark' },
    })

    await transaction.user.createMany({
      data: userIds.map((id, index) => ({
        id,
        name: index === 0 ? 'Benchmark Owner' : `Benchmark Member ${index.toString().padStart(2, '0')}`,
        email: index === 0 ? ownerEmail : `member-${index.toString().padStart(2, '0')}-${runId}@example.test`,
        passwordHash,
      })),
    })

    await transaction.membership.createMany({
      data: membershipIds.map((id, index) => ({
        id,
        organizationId,
        userId: userIds[index],
        role: index === 0
          ? MembershipRole.OWNER
          : index <= 2
            ? MembershipRole.ADMIN
            : index <= 7
              ? MembershipRole.MANAGER
              : MembershipRole.MEMBER,
        status: MembershipStatus.ACTIVE,
      })),
    })

    await transaction.subscription.create({
      data: {
        organizationId,
        planId: plan.id,
        status: SubscriptionStatus.ACTIVE,
        billingCycle: BillingCycle.MONTHLY,
      },
    })

    await transaction.project.createMany({
      data: projectIds.map((id, index) => ({
        id,
        organizationId,
        name: `Benchmark Project ${String(index + 1).padStart(2, '0')}`,
        description: 'Synthetic data for an isolated local API performance benchmark.',
        status: ProjectStatus.ACTIVE,
      })),
    })

    const taskStatuses = [TaskStatus.TODO, TaskStatus.IN_PROGRESS, TaskStatus.DONE]
    await transaction.task.createMany({
      data: Array.from({ length: TASKS }, (_, index) => ({
        organizationId,
        projectId: projectIds[index % PROJECTS],
        assigneeMembershipId: membershipIds[index % ACTIVE_MEMBERS],
        title: `Benchmark Task ${String(index + 1).padStart(3, '0')}`,
        description: 'Synthetic task for an isolated local API performance benchmark.',
        status: taskStatuses[index % taskStatuses.length],
        dueAt: new Date(now.getTime() + (index % 30) * 24 * 60 * 60 * 1000),
      })),
    })

    await transaction.customer.createMany({
      data: Array.from({ length: CUSTOMERS }, (_, index) => ({
        organizationId,
        name: `Benchmark Customer ${String(index + 1).padStart(3, '0')}`,
        email: `customer-${String(index + 1).padStart(3, '0')}-${runId}@example.test`,
        phone: `+1555${String(index).padStart(7, '0')}`,
      })),
    })

    await transaction.invitation.createMany({
      data: Array.from({ length: INVITATIONS }, (_, index) => ({
        organizationId,
        inviterMembershipId: membershipIds[0],
        email: `invitation-${String(index + 1).padStart(2, '0')}-${runId}@example.test`,
        role: index % 2 === 0 ? MembershipRole.MEMBER : MembershipRole.MANAGER,
        tokenHash: hashOpaqueToken(createOpaqueToken()),
        status: InvitationStatus.PENDING,
        expiresAt,
      })),
    })
  }, { timeout: 60_000 })
}

export async function prepareBenchmarkFixtures(): Promise<void> {
  const config = assertBenchmarkEnvironment()
  const database = new PrismaClient()
  try {
    const identity = await databaseIdentity(database)
    const target = { databaseName: config.databaseName, username: config.databaseUser }
    assertDatabaseIdentity(identity, target)
    if (identity.serverIdentity !== process.env.BENCHMARK_EXPECTED_SERVER_ID) {
      throw new Error('Benchmark database identity did not match the host verification')
    }

    await assertDatabaseIsFresh(database)
    runMigrations()
    await assertMigratedCatalog(database)
    await assertApplicationIsEmpty(database)
    await createFixtures(database, config.runId, config.ownerEmail, config.ownerPassword)
    console.log('Prepared isolated benchmark fixtures: 1 organization, 25 members, 24 projects, 288 tasks, 100 customers, 20 invitations, Professional plan.')
  } finally {
    await database.$disconnect()
  }
}

function sanitizedErrorMessage(error: unknown): string {
  let message = error instanceof Error ? error.message : 'Benchmark fixture preparation failed'
  const sensitiveValues = [
    process.env.DATABASE_URL,
    process.env.BENCHMARK_DB_PASSWORD,
    process.env.BENCHMARK_OWNER_PASSWORD,
    process.env.BENCHMARK_OWNER_EMAIL,
    process.env.JWT_SECRET,
    process.env.CSRF_SECRET,
    process.env.BENCHMARK_DB_VERIFICATION_ID,
  ].filter((value): value is string => Boolean(value))
  for (const value of [...new Set(sensitiveValues)].sort((left, right) => right.length - left.length)) {
    message = message.replaceAll(value, '[REDACTED]')
  }
  return message
    .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, '[REDACTED_CONNECTION_STRING]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\b[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_TOKEN]')
    .slice(0, 500)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  prepareBenchmarkFixtures().catch((error: unknown) => {
    console.error(sanitizedErrorMessage(error))
    process.exitCode = 1
  })
}
