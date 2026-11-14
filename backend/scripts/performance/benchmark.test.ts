import assert from 'node:assert/strict'
import test from 'node:test'
import {
  assertNoConfiguredSecrets,
  createBenchmarkRequests,
  loadLocalConfigurationFrom,
  measureConcurrentEndpoints,
  measureEndpoint,
  sanitizedOutput,
  serializeReportContents,
  validateLocalConfiguration,
  type PersistedReport,
} from './benchmark.js'
import {
  APPLICATION_TABLES,
  assertEmptyApplicationState,
  assertExpectedMigratedCatalog,
  assertFreshDatabaseSnapshot,
} from './fixture-safety.js'
import {
  assertComposeLabels,
  assertDatabaseIdentity,
  assertSafeDatabaseTarget,
  deterministicProjectId,
  expectedDatabaseName,
  percentile,
  summarizeEndpoint,
} from './metrics.js'

const runId = '0123456789abcdef0123456789abcdef'
const databaseName = expectedDatabaseName(runId)
const databaseIdentity = {
  databaseName,
  username: 'flowsuite_benchmark',
  serverIdentity: '741237001',
}

function validConfiguration(): Record<string, string> {
  return {
    BENCHMARK_DB_USER: 'flowsuite_benchmark',
    BENCHMARK_DB_PASSWORD: 'a'.repeat(64),
    BENCHMARK_OWNER_EMAIL: 'benchmark-owner@example.test',
    BENCHMARK_OWNER_PASSWORD: 'B'.repeat(64),
    BENCHMARK_JWT_SECRET: 'c'.repeat(64),
    BENCHMARK_CSRF_SECRET: 'd'.repeat(64),
  }
}

function captureError(operation: () => unknown): string {
  try {
    operation()
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  throw new Error('Expected operation to fail')
}

function assertNoSecretsIn(value: string, secrets: string[]): void {
  for (const secret of secrets) {
    if (secret) assert.equal(value.includes(secret), false)
  }
}

function exampleReport(): PersistedReport {
  return {
    schemaVersion: 2,
    runId,
    composeProject: `flowsuite-perf-${runId}`,
    database: {
      name: databaseName,
      serverIdentitySha256: 'not-a-secret',
      composeContainerLabelsVerified: true,
      runSpecificVolumeVerified: true,
    },
    startedAt: '2026-11-12T00:00:00.000Z',
    finishedAt: '2026-11-12T00:01:00.000Z',
    attemptsPerEndpoint: 100,
    totalAttempts: 700,
    sequential: true,
    concurrency: 1,
    warmupDurationSeconds: 0,
    measurementWindowSeconds: 0,
    retries: 0,
    timing: 'round trip',
    percentileMethod: 'nearest rank',
    endpoints: [],
    prdTarget: {
      latencyMs: 500,
      status: 'NOT_ASSESSED',
      reason: 'Load profile not specified.',
    },
  }
}

test('secret configuration accepts four distinct 64-character hexadecimal values', () => {
  const config = validConfiguration()
  assert.deepEqual(validateLocalConfiguration(config), config)
  const contents = Object.entries(config).map(([key, value]) => `${key}=${value}`).join('\n')
  assert.deepEqual(loadLocalConfigurationFrom(() => contents), config)
})

test('secret configuration rejects missing, malformed, and placeholder values without echoing secrets', () => {
  const config = validConfiguration()
  const secretKeys = [
    'BENCHMARK_DB_PASSWORD',
    'BENCHMARK_OWNER_PASSWORD',
    'BENCHMARK_JWT_SECRET',
    'BENCHMARK_CSRF_SECRET',
  ] as const
  const secrets = secretKeys.map((key) => config[key])

  for (const key of secretKeys) {
    for (const invalid of ['', 'replace-me', 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64)]) {
      const message = captureError(() => validateLocalConfiguration({ ...config, [key]: invalid }))
      assert.match(message, /64 hexadecimal characters/)
      assertNoSecretsIn(message, [...secrets, invalid])
    }
  }
})

test('secret configuration rejects duplicate values without echoing the repeated secret', () => {
  const config = validConfiguration()
  const repeatedSecret = config.BENCHMARK_DB_PASSWORD
  const message = captureError(() => validateLocalConfiguration({
    ...config,
    BENCHMARK_OWNER_PASSWORD: repeatedSecret,
  }))
  assert.match(message, /must all be distinct/)
  assertNoSecretsIn(message, [...new Set(Object.values(config))])
})

test('missing local configuration fails with a generic message without creating or exposing file contents', () => {
  const config = validConfiguration()
  const message = captureError(() => loadLocalConfigurationFrom(() => {
    throw new Error(`ENOENT ${config.BENCHMARK_DB_PASSWORD}`)
  }))
  assert.match(message, /Missing \.env\.performance\.local/)
  assertNoSecretsIn(message, Object.values(config))
})

test('diagnostics and serialized reports never emit configured secrets', () => {
  const config = validConfiguration()
  const secrets = [
    config.BENCHMARK_DB_PASSWORD,
    config.BENCHMARK_OWNER_PASSWORD,
    config.BENCHMARK_JWT_SECRET,
    config.BENCHMARK_CSRF_SECRET,
  ]
  const sanitized = sanitizedOutput(
    `database=${config.BENCHMARK_DB_PASSWORD}; postgres://user:${config.BENCHMARK_OWNER_PASSWORD}@db; ${config.BENCHMARK_JWT_SECRET}`,
    secrets,
  )
  assertNoSecretsIn(sanitized, secrets)

  const contents = serializeReportContents(exampleReport(), secrets)
  assertNoSecretsIn(contents.json, secrets)
  assertNoSecretsIn(contents.markdown, secrets)
  const leakingReport = {
    ...exampleReport(),
    startedAt: config.BENCHMARK_OWNER_PASSWORD,
  }
  const message = captureError(() => serializeReportContents(leakingReport, secrets))
  assertNoSecretsIn(message, secrets)
  assert.throws(() => assertNoConfiguredSecrets(config.BENCHMARK_JWT_SECRET, secrets), /configured secret/)
})

test('database target guard accepts only the run-specific internal PostgreSQL service', () => {
  assert.deepEqual(
    assertSafeDatabaseTarget(
      `postgresql://flowsuite_benchmark:${'a'.repeat(64)}@db:5432/${databaseName}`,
      runId,
      'flowsuite_benchmark',
    ),
    { databaseName, username: 'flowsuite_benchmark' },
  )

  assert.throws(
    () => assertSafeDatabaseTarget(
      `postgresql://flowsuite_benchmark:${'a'.repeat(64)}@localhost:5432/${databaseName}`,
      runId,
      'flowsuite_benchmark',
    ),
    /Refusing/,
  )
  assert.throws(
    () => assertSafeDatabaseTarget(
      `postgresql://flowsuite_benchmark:${'a'.repeat(64)}@db:5432/flowsuite_dev`,
      runId,
      'flowsuite_benchmark',
    ),
    /Refusing/,
  )
  assert.throws(() => assertSafeDatabaseTarget(undefined, runId, 'flowsuite_benchmark'), /required/)
  assert.throws(
    () => assertSafeDatabaseTarget(
      `postgresql://flowsuite_benchmark@db:5432/${databaseName}`,
      runId,
      'flowsuite_benchmark',
    ),
    /Refusing/,
  )
})

test('database identity guard requires the expected database, user, and server identity', () => {
  assert.doesNotThrow(() => assertDatabaseIdentity(databaseIdentity, {
    databaseName,
    username: 'flowsuite_benchmark',
  }))
  assert.throws(
    () => assertDatabaseIdentity({ ...databaseIdentity, databaseName: 'flowsuite_dev' }, {
      databaseName,
      username: 'flowsuite_benchmark',
    }),
    /Refusing/,
  )
  assert.throws(
    () => assertDatabaseIdentity({ ...databaseIdentity, serverIdentity: '' }, {
      databaseName,
      username: 'flowsuite_benchmark',
    }),
    /Refusing/,
  )
})

test('pre-migration freshness guard accepts only a clean PostgreSQL catalog snapshot', () => {
  assert.doesNotThrow(() => assertFreshDatabaseSnapshot({
    unexpectedSchemas: [],
    applicationRelations: [],
    largeObjectCount: '0',
  }))
  assert.throws(() => assertFreshDatabaseSnapshot({
    unexpectedSchemas: ['customer_data'],
    applicationRelations: [],
    largeObjectCount: '0',
  }), /Refusing/)
  assert.throws(() => assertFreshDatabaseSnapshot({
    unexpectedSchemas: [],
    applicationRelations: ['public.projects'],
    largeObjectCount: '0',
  }), /Refusing/)
  assert.throws(() => assertFreshDatabaseSnapshot({
    unexpectedSchemas: [],
    applicationRelations: [],
    largeObjectCount: '1',
  }), /Refusing/)
  assert.throws(() => assertFreshDatabaseSnapshot({
    unexpectedSchemas: [],
    applicationRelations: [],
    largeObjectCount: 'unknown',
  }), /Could not verify/)
})

test('post-migration guard requires every application table to be empty', () => {
  const emptyCounts = Object.fromEntries(APPLICATION_TABLES.map((table) => [table, 0]))
  assert.doesNotThrow(() => assertEmptyApplicationState(emptyCounts))
  assert.throws(() => assertEmptyApplicationState({ ...emptyCounts, projects: 1 }), /non-empty/)
  const incompleteCounts = { ...emptyCounts }
  delete incompleteCounts.users
  assert.throws(() => assertEmptyApplicationState(incompleteCounts), /Could not verify/)
})

test('post-migration catalog guard permits only the expected application tables', () => {
  const snapshot = {
    unexpectedSchemas: [],
    applicationRelations: [
      ...APPLICATION_TABLES.map((table) => `public.${table}`),
      'public._prisma_migrations',
    ],
    largeObjectCount: '0',
  }
  assert.doesNotThrow(() => assertExpectedMigratedCatalog(snapshot))
  assert.throws(() => assertExpectedMigratedCatalog({
    ...snapshot,
    applicationRelations: [...snapshot.applicationRelations, 'public.unexpected'],
  }), /unexpected/)
  assert.throws(() => assertExpectedMigratedCatalog({
    ...snapshot,
    applicationRelations: snapshot.applicationRelations.filter((relation) => relation !== 'public.projects'),
  }), /unexpected/)
})

test('Compose labels must match the unique project, service, and run', () => {
  const expected = { project: `flowsuite-perf-${runId}`, service: 'db', runId }
  assert.doesNotThrow(() => assertComposeLabels({
    'com.docker.compose.project': expected.project,
    'com.docker.compose.service': expected.service,
    'org.flowsuite.performance.run_id': runId,
  }, expected))
  assert.throws(
    () => assertComposeLabels({ 'com.docker.compose.project': 'flowsuite' }, expected),
    /Refusing/,
  )
})

test('nearest-rank percentile validates inputs and returns the documented sample', () => {
  assert.equal(percentile([8, 2, 4, 6], 0.5), 4)
  assert.equal(percentile(Array.from({ length: 100 }, (_, index) => index + 1), 0.95), 95)
  assert.throws(() => percentile([], 0.95), /finite/)
  assert.throws(() => percentile([1, 2], 0), /Percentile/)
})

test('endpoint summary records HTTP and network failures with full request samples', () => {
  const summary = summarizeEndpoint('/v1/projects', [
    { attempt: 1, statusCode: 200, latencyMs: 10, responseBodyBytes: 120 },
    { attempt: 2, statusCode: 401, latencyMs: 20, responseBodyBytes: 48, failureCode: 'HTTP_STATUS' },
    { attempt: 3, statusCode: null, latencyMs: 30, responseBodyBytes: 0, failureCode: 'NETWORK_ERROR' },
  ])

  assert.equal(summary.attempts, 3)
  assert.equal(summary.failedRequests, 2)
  assert.deepEqual(summary.statusCodes, { '200': 1, '401': 1, NO_RESPONSE: 1 })
  assert.equal(summary.latencyMs.maximum, 30)
  assert.deepEqual(summary.failures.map((failure) => failure.code), ['HTTP_STATUS', 'NETWORK_ERROR'])
  assert.equal(summary.responseBodyBytes.maximum, 120)
  assert.equal(summary.requests.length, 3)
})

test('endpoint measurement makes 100 sequential attempts and does not retry failures', async () => {
  let calls = 0
  let activeRequests = 0
  let maximumConcurrentRequests = 0
  const fetcher: typeof fetch = async () => {
    calls += 1
    activeRequests += 1
    maximumConcurrentRequests = Math.max(maximumConcurrentRequests, activeRequests)
    await new Promise((resolve) => setImmediate(resolve))
    activeRequests -= 1
    if (calls === 1) throw new Error('simulated network failure')
    return new Response('ok', { status: calls === 2 ? 503 : 200 })
  }

  const summary = await measureEndpoint('http://api:3000', 'test-token', '/v1/projects', fetcher)
  assert.equal(calls, 100)
  assert.equal(maximumConcurrentRequests, 1)
  assert.equal(summary.attempts, 100)
  assert.equal(summary.failedRequests, 2)
  assert.deepEqual(summary.failures.map((failure) => failure.code), ['NETWORK_ERROR', 'HTTP_STATUS'])
})

test('concurrent measurements keep the configured client bound and summarize every endpoint', async () => {
  let active = 0
  let maximumActive = 0
  let totalCalls = 0
  const fetcher: typeof fetch = async () => {
    active += 1
    totalCalls += 1
    maximumActive = Math.max(maximumActive, active)
    await new Promise((resolve) => setTimeout(resolve, 5))
    active -= 1
    return new Response('ok', { status: 200 })
  }
  const paths = Array.from({ length: 7 }, (_, index) => `/v1/endpoint-${index}`)
  const summaries = await measureConcurrentEndpoints('http://api:3000', 'test-token', paths, {
    concurrency: 3,
    warmupMs: 0,
    durationMs: 1000,
  }, fetcher)

  assert.equal(summaries.length, 7)
  assert.equal(maximumActive, 3)
  assert.ok(totalCalls > 7)
  assert.ok(summaries.every((summary) => summary.attempts > 0 && summary.failedRequests === 0))
  assert.equal(summaries.reduce((sum, summary) => sum + summary.attempts, 0), totalCalls)
  await assert.rejects(measureConcurrentEndpoints('http://api:3000', 'test-token', paths, {
    concurrency: 26,
    warmupMs: 0,
    durationMs: 1000,
  }, fetcher), /profile is invalid/)
})

test('benchmark request URLs paginate all list endpoints but not the dashboard', () => {
  const projectId = 'afa99f30-823a-4b96-a6a9-a28e8f93a69f'
  const requests = createBenchmarkRequests('http://api:3000', projectId)

  assert.deepEqual(requests.map(({ method, url }) => [method, url]), [
    ['GET', 'http://api:3000/v1/projects?page=1&pageSize=100'],
    ['GET', 'http://api:3000/v1/tasks?page=1&pageSize=100'],
    ['GET', `http://api:3000/v1/projects/${projectId}/tasks?page=1&pageSize=100`],
    ['GET', 'http://api:3000/v1/customers?page=1&pageSize=100'],
    ['GET', 'http://api:3000/v1/organization/members?page=1&pageSize=100'],
    ['GET', 'http://api:3000/v1/organization/invitations?page=1&pageSize=100'],
    ['GET', 'http://api:3000/v1/dashboard'],
  ])
  assert.equal(requests.length, 7)
  assert.equal(requests[6].path.includes('?'), false)
})

test('deterministic project identifier is a valid, stable UUID', () => {
  const first = deterministicProjectId(runId)
  assert.equal(first, deterministicProjectId(runId))
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.throws(() => deterministicProjectId('bad-run-id'), /Invalid/)
})
