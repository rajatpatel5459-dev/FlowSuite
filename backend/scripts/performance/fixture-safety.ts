export interface DatabaseFreshnessSnapshot {
  unexpectedSchemas: string[]
  applicationRelations: string[]
  largeObjectCount: string
}

export const APPLICATION_TABLES = [
  'organizations',
  'users',
  'memberships',
  'invitations',
  'projects',
  'project_assignments',
  'tasks',
  'customers',
  'plans',
  'subscriptions',
  'usage_counters',
  'audit_logs',
  'refresh_sessions',
  'password_reset_tokens',
  'stripe_webhook_events',
] as const

function assertValidSnapshot(snapshot: DatabaseFreshnessSnapshot): void {
  if (
    !Array.isArray(snapshot.unexpectedSchemas)
    || !snapshot.unexpectedSchemas.every((schema) => typeof schema === 'string')
    || !Array.isArray(snapshot.applicationRelations)
    || !snapshot.applicationRelations.every((relation) => typeof relation === 'string')
    || !/^(0|[1-9]\d*)$/.test(snapshot.largeObjectCount)
  ) {
    throw new Error('Could not verify that the benchmark database is fresh')
  }
}

export function assertFreshDatabaseSnapshot(snapshot: DatabaseFreshnessSnapshot): void {
  assertValidSnapshot(snapshot)

  if (
    snapshot.unexpectedSchemas.length
    || snapshot.applicationRelations.length
    || snapshot.largeObjectCount !== '0'
  ) {
    throw new Error('Refusing to migrate a benchmark database containing application objects or data')
  }
}

export function assertExpectedMigratedCatalog(snapshot: DatabaseFreshnessSnapshot): void {
  assertValidSnapshot(snapshot)
  const expectedRelations = new Set([
    ...APPLICATION_TABLES.map((table) => `public.${table}`),
    'public._prisma_migrations',
  ])
  if (
    snapshot.unexpectedSchemas.length
    || snapshot.largeObjectCount !== '0'
    || snapshot.applicationRelations.length !== expectedRelations.size
    || snapshot.applicationRelations.some((relation) => !expectedRelations.has(relation))
  ) {
    throw new Error('Refusing an unexpected or non-empty application catalog after migrations')
  }
}

export function assertEmptyApplicationState(counts: Record<string, number>): void {
  const keys = Object.keys(counts)
  if (
    keys.length !== APPLICATION_TABLES.length
    || APPLICATION_TABLES.some((table) => !Object.hasOwn(counts, table))
    || Object.values(counts).some((count) => !Number.isSafeInteger(count) || count < 0)
  ) {
    throw new Error('Could not verify the empty application state after migrations')
  }
  if (Object.values(counts).some((count) => count !== 0)) {
    throw new Error('Refusing to create benchmark fixtures in a non-empty application database')
  }
}
