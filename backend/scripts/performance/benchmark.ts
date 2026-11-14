import { createHash, randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parse as parseEnv } from 'dotenv'
import {
  assertComposeLabels,
  assertDatabaseIdentity,
  assertSafeDatabaseTarget,
  deterministicProjectId,
  expectedDatabaseName,
  summarizeEndpoint,
  type DatabaseIdentity,
  type EndpointSummary,
  type RequestSample,
} from './metrics.js'

const REQUESTS_PER_ENDPOINT = 100
const TOTAL_ENDPOINTS = 7
const TOTAL_ATTEMPTS = REQUESTS_PER_ENDPOINT * TOTAL_ENDPOINTS
const CONCURRENT_CLIENTS = 10
const CONCURRENT_WARMUP_MS = 10_000
const CONCURRENT_MEASUREMENT_MS = 60_000
const DATABASE_USER = 'flowsuite_benchmark'
const RUN_ID_PATTERN = /^[a-f0-9]{32}$/
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const COMPOSE_FILE = resolve(ROOT, 'docker-compose.performance.yml')
const ENV_FILE = resolve(ROOT, '.env.performance.local')
const RESULTS_DIRECTORY = resolve(ROOT, 'docs/performance/results')
const ENVIRONMENT_KEYS = [
  'BENCHMARK_DB_USER',
  'BENCHMARK_DB_PASSWORD',
  'BENCHMARK_OWNER_EMAIL',
  'BENCHMARK_OWNER_PASSWORD',
  'BENCHMARK_JWT_SECRET',
  'BENCHMARK_CSRF_SECRET',
]
const SECRET_KEYS = [
  'BENCHMARK_DB_PASSWORD',
  'BENCHMARK_OWNER_PASSWORD',
  'BENCHMARK_JWT_SECRET',
  'BENCHMARK_CSRF_SECRET',
] as const
const SECRET_PATTERN = /^[a-fA-F0-9]{64}$/
let diagnosticSecrets: string[] = []

interface MeasurementResult {
  startedAt: string
  finishedAt: string
  attemptsPerEndpoint: number | null
  totalAttempts: number
  sequential: boolean
  concurrency: number
  warmupDurationSeconds: number
  measurementWindowSeconds: number
  retries: 0
  timing: string
  percentileMethod: string
  endpoints: EndpointSummary[]
}

export interface PersistedReport extends MeasurementResult {
  schemaVersion: 2
  runId: string
  composeProject: string
  database: {
    name: string
    serverIdentitySha256: string
    composeContainerLabelsVerified: true
    runSpecificVolumeVerified: true
  }
  prdTarget: {
    latencyMs: 500
    status: 'NOT_ASSESSED'
    reason: string
  }
}

export interface LocalConfiguration {
  BENCHMARK_DB_USER: string
  BENCHMARK_DB_PASSWORD: string
  BENCHMARK_OWNER_EMAIL: string
  BENCHMARK_OWNER_PASSWORD: string
  BENCHMARK_JWT_SECRET: string
  BENCHMARK_CSRF_SECRET: string
}

export interface BenchmarkRequest {
  method: 'GET'
  url: string
  path: string
}

export function createBenchmarkRequests(baseUrl: string, projectId: string): BenchmarkRequest[] {
  const pageQuery = '?page=1&pageSize=100'
  const paths = [
    `/v1/projects${pageQuery}`,
    `/v1/tasks${pageQuery}`,
    `/v1/projects/${projectId}/tasks${pageQuery}`,
    `/v1/customers${pageQuery}`,
    `/v1/organization/members${pageQuery}`,
    `/v1/organization/invitations${pageQuery}`,
    '/v1/dashboard',
  ]
  return paths.map((path) => ({
    method: 'GET',
    url: new URL(path, baseUrl).toString(),
    path,
  }))
}

function assertRunId(value: string | undefined): string {
  if (!value || !RUN_ID_PATTERN.test(value)) throw new Error('Invalid benchmark run identifier')
  return value
}

export function validateLocalConfiguration(values: Record<string, string>): LocalConfiguration {
  const unexpected = Object.keys(values).find((key) => !ENVIRONMENT_KEYS.includes(key))
  if (unexpected) throw new Error(`Unsupported setting in ${relative(ROOT, ENV_FILE)}: ${unexpected}`)

  const config: LocalConfiguration = {
    BENCHMARK_DB_USER: values.BENCHMARK_DB_USER ?? '',
    BENCHMARK_DB_PASSWORD: values.BENCHMARK_DB_PASSWORD ?? '',
    BENCHMARK_OWNER_EMAIL: values.BENCHMARK_OWNER_EMAIL ?? '',
    BENCHMARK_OWNER_PASSWORD: values.BENCHMARK_OWNER_PASSWORD ?? '',
    BENCHMARK_JWT_SECRET: values.BENCHMARK_JWT_SECRET ?? '',
    BENCHMARK_CSRF_SECRET: values.BENCHMARK_CSRF_SECRET ?? '',
  }
  if (config.BENCHMARK_DB_USER !== DATABASE_USER) {
    throw new Error(`BENCHMARK_DB_USER must be ${DATABASE_USER}`)
  }
  for (const key of SECRET_KEYS) {
    if (!SECRET_PATTERN.test(config[key])) {
      throw new Error(`${key} must be exactly 64 hexadecimal characters`)
    }
  }
  if (!/^[^\s@]+@[^\s@]+\.test$/.test(config.BENCHMARK_OWNER_EMAIL)) {
    throw new Error('BENCHMARK_OWNER_EMAIL must use a reserved .test domain')
  }
  const secretValues = SECRET_KEYS.map((key) => config[key])
  if (new Set(secretValues).size !== secretValues.length) {
    throw new Error('Benchmark database, Owner, JWT, and CSRF secrets must all be distinct')
  }
  return config
}

export function loadLocalConfigurationFrom(read: () => string): LocalConfiguration {
  let contents: string
  try {
    contents = read()
  } catch {
    throw new Error('Missing .env.performance.local; copy .env.performance.example and set local-only secrets')
  }
  return validateLocalConfiguration(parseEnv(contents))
}

function loadLocalConfiguration(): LocalConfiguration {
  return loadLocalConfigurationFrom(() => readFileSync(ENV_FILE, 'utf8'))
}

export function sanitizedOutput(value: string, secrets: string[]): string {
  let output = value
  for (const secret of secrets) {
    if (secret) output = output.replaceAll(secret, '[REDACTED]')
  }
  return output
    .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, '[REDACTED_CONNECTION_STRING]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\b[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_TOKEN]')
}

export function assertNoConfiguredSecrets(value: string, secrets: string[]): void {
  if (secrets.some((secret) => secret.length > 0 && value.includes(secret))) {
    throw new Error('Refusing to emit output containing a configured secret')
  }
}

function logSafe(value: string, secrets: string[]): void {
  assertNoConfiguredSecrets(value, secrets)
  console.log(value)
}

function docker(
  args: string[],
  environment: NodeJS.ProcessEnv,
  secrets: string[],
): string {
  const result = spawnSync('docker', args, {
    cwd: ROOT,
    env: environment,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  })
  if (result.error) throw new Error('Could not start the Docker CLI')
  if (result.status !== 0) {
    const detail = sanitizedOutput(result.stderr ?? '', secrets).trim()
    throw new Error(`Docker command failed${result.status === null ? '' : ` (exit ${result.status})`}${detail ? `: ${detail}` : ''}`)
  }
  return (result.stdout ?? '').trim()
}

function composePrefix(project: string): string[] {
  return ['compose', '--env-file', ENV_FILE, '-f', COMPOSE_FILE, '-p', project]
}

function compose(
  prefix: string[],
  args: string[],
  environment: NodeJS.ProcessEnv,
  secrets: string[],
): string {
  return docker([...prefix, ...args], environment, secrets)
}

function parseJson<T>(value: string, description: string): T {
  try {
    return JSON.parse(value) as T
  } catch {
    throw new Error(`Could not verify ${description}`)
  }
}

function verifyServiceContainer(
  prefix: string[],
  service: string,
  project: string,
  runId: string,
  environment: NodeJS.ProcessEnv,
  secrets: string[],
): string {
  const id = compose(prefix, ['ps', '--all', '--quiet', service], environment, secrets).split(/\r?\n/)[0]
  if (!id) throw new Error(`Compose did not create the ${service} service`)
  const labels = parseJson<Record<string, string | undefined>>(
    docker(['inspect', `--format={{json .Config.Labels}}`, id], environment, secrets),
    `${service} container labels`,
  )
  assertComposeLabels(labels, { project, service, runId })
  return id
}

function waitForHealthyContainer(
  containerId: string,
  service: string,
  environment: NodeJS.ProcessEnv,
  secrets: string[],
): void {
  const deadline = Date.now() + 180_000
  while (Date.now() < deadline) {
    const health = docker(
      ['inspect', '--format={{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}', containerId],
      environment,
      secrets,
    )
    if (health === 'healthy') return
    const state = docker(['inspect', '--format={{.State.Status}}', containerId], environment, secrets)
    if (state === 'exited' || state === 'dead') {
      throw new Error(`Benchmark ${service} container exited before becoming healthy`)
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000)
  }
  throw new Error(`Benchmark ${service} did not become healthy within three minutes`)
}

function verifyFreshProject(
  project: string,
  environment: NodeJS.ProcessEnv,
  secrets: string[],
): void {
  const resources: Array<[string, string[]]> = [
    ['containers', ['ps', '--all', '--quiet', '--filter', `label=com.docker.compose.project=${project}`]],
    ['volumes', ['volume', 'ls', '--quiet', '--filter', `label=com.docker.compose.project=${project}`]],
    ['networks', ['network', 'ls', '--quiet', '--filter', `label=com.docker.compose.project=${project}`]],
    ['unlabeled volumes', ['volume', 'ls', '--quiet', '--filter', `name=${project}_benchmark_data`]],
    ['unlabeled networks', ['network', 'ls', '--quiet', '--filter', `name=${project}`]],
  ]
  for (const [description, args] of resources) {
    if (docker(args, environment, secrets)) {
      throw new Error(`Refusing to reuse a Compose project with existing ${description}`)
    }
  }
}

function verifyDatabaseVolume(
  databaseContainerId: string,
  project: string,
  runId: string,
  environment: NodeJS.ProcessEnv,
  secrets: string[],
): string {
  const mounts = parseJson<Array<{
    Type: string
    Name?: string
    Destination: string
  }>>(
    docker(['inspect', '--format={{json .Mounts}}', databaseContainerId], environment, secrets),
    'database container mounts',
  )
  const dataMounts = mounts.filter((mount) => mount.Destination === '/var/lib/postgresql/data')
  const expectedVolume = `${project}_benchmark_data`
  if (
    dataMounts.length !== 1
    || dataMounts[0].Type !== 'volume'
    || dataMounts[0].Name !== expectedVolume
  ) {
    throw new Error('Refusing a database without its run-specific Compose volume')
  }

  const labels = parseJson<Record<string, string | undefined>>(
    docker(['volume', 'inspect', `--format={{json .Labels}}`, expectedVolume], environment, secrets),
    'database volume labels',
  )
  if (
    labels['com.docker.compose.project'] !== project
    || labels['com.docker.compose.volume'] !== 'benchmark_data'
    || labels['org.flowsuite.performance.run_id'] !== runId
  ) {
    throw new Error('Refusing an unverified run-specific database volume')
  }
  return expectedVolume
}

function queryDatabaseIdentity(
  prefix: string[],
  environment: NodeJS.ProcessEnv,
  secrets: string[],
): DatabaseIdentity {
  const query = 'psql -v ON_ERROR_STOP=1 -At -F "|" -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT current_database(), current_user, (SELECT system_identifier::text FROM pg_control_system())"'
  const value = compose(prefix, ['exec', '-T', 'db', 'sh', '-lc', query], environment, secrets)
  const fields = value.split('|')
  if (fields.length !== 3) throw new Error('Could not verify the PostgreSQL server identity')
  return { databaseName: fields[0], username: fields[1], serverIdentity: fields[2] }
}

function markdownReport(report: PersistedReport): string {
  const lines = [
    '# FlowSuite API Performance Benchmark',
    '',
    `- Run ID: \`${report.runId}\``,
    `- Compose project: \`${report.composeProject}\``,
    `- Database: \`${report.database.name}\` (container labels and run-specific volume verified)`,
    `- Started: ${report.startedAt}`,
    `- Finished: ${report.finishedAt}`,
    `- Requests: ${report.totalAttempts} ${report.sequential ? 'sequential' : 'concurrent'} GET attempts${report.attemptsPerEndpoint ? ` (${report.attemptsPerEndpoint} per endpoint)` : ''}, no retries`,
    `- Load profile: ${report.concurrency} concurrent clients; ${report.warmupDurationSeconds}s warm-up; ${report.measurementWindowSeconds}s measurement window`,
    `- Timing: ${report.timing}`,
    `- Percentiles: ${report.percentileMethod}`,
    '',
    '## Measurements',
    '',
    '| Method and endpoint | Attempts | Avg (ms) | P50 (ms) | P95 (ms) | P99 (ms) | Max (ms) | Failed | Response body bytes (avg/min/max) | Status codes |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
  ]

  for (const endpoint of report.endpoints) {
    const statuses = Object.entries(endpoint.statusCodes)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([status, count]) => `${status}: ${count}`)
      .join(', ')
    const sizes = endpoint.responseBodyBytes
    lines.push(
      `| ${endpoint.method} \`${endpoint.path}\` | ${endpoint.attempts} | ${endpoint.latencyMs.average} | ${endpoint.latencyMs.p50} | ${endpoint.latencyMs.p95} | ${endpoint.latencyMs.p99} | ${endpoint.latencyMs.maximum} | ${endpoint.failedRequests} | ${sizes.average}/${sizes.minimum}/${sizes.maximum} | ${statuses} |`,
    )
  }

  lines.push(
    '',
    '## PRD comparison',
    '',
    `- PRD local target: common list/dashboard queries under ${report.prdTarget.latencyMs} ms.`,
    `- Status: **${report.prdTarget.status}**. ${report.prdTarget.reason}`,
    `- These measurements describe this ${report.sequential ? 'sequential' : 'concurrent'} local run only; they are not a general performance or acceptance claim.`,
    '',
    'Raw per-request measurements are in the matching JSON file.',
    '',
  )
  return lines.join('\n')
}

export function serializeReportContents(
  report: PersistedReport,
  secrets: string[],
): { json: string; markdown: string } {
  const json = `${JSON.stringify(report, null, 2)}\n`
  const markdown = markdownReport(report)
  assertNoConfiguredSecrets(json, secrets)
  assertNoConfiguredSecrets(markdown, secrets)
  return { json, markdown }
}

function isCompleteMeasurement(measurement: MeasurementResult): boolean {
  const attempts = measurement.endpoints.reduce((sum, endpoint) => sum + endpoint.attempts, 0)
  return measurement.endpoints.length === TOTAL_ENDPOINTS
    && measurement.endpoints.every((endpoint) => endpoint.attempts > 0)
    && attempts === measurement.totalAttempts
    && (measurement.sequential
      ? measurement.attemptsPerEndpoint === REQUESTS_PER_ENDPOINT
        && measurement.totalAttempts === TOTAL_ATTEMPTS
        && measurement.endpoints.every((endpoint) => endpoint.attempts === REQUESTS_PER_ENDPOINT)
      : measurement.attemptsPerEndpoint === null
        && measurement.concurrency > 1
        && measurement.warmupDurationSeconds > 0
        && measurement.measurementWindowSeconds > 0)
}

function persistReport(
  measurement: MeasurementResult,
  runId: string,
  project: string,
  databaseName: string,
  serverIdentity: string,
  secrets: string[],
): { jsonPath: string; markdownPath: string } {
  if (!isCompleteMeasurement(measurement)) {
    throw new Error('Refusing to save an incomplete benchmark run')
  }

  const report: PersistedReport = {
    schemaVersion: 2,
    ...measurement,
    runId,
    composeProject: project,
    database: {
      name: databaseName,
      serverIdentitySha256: createHash('sha256').update(serverIdentity).digest('hex'),
      composeContainerLabelsVerified: true,
      runSpecificVolumeVerified: true,
    },
    prdTarget: {
      latencyMs: 500,
      status: 'NOT_ASSESSED',
      reason: 'The PRD specifies a 500 ms response target but not a workload or acceptance percentile; this profile is proposed and not PRD-approved.',
    },
  }

  mkdirSync(RESULTS_DIRECTORY, { recursive: true })
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  const basename = `api-benchmark-${timestamp}-${runId}`
  const jsonPath = resolve(RESULTS_DIRECTORY, `${basename}.json`)
  const markdownPath = resolve(RESULTS_DIRECTORY, `${basename}.md`)
  const contents = serializeReportContents(report, secrets)
  writeFileSync(jsonPath, contents.json, { flag: 'wx', mode: 0o600 })
  try {
    writeFileSync(markdownPath, contents.markdown, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    throw new Error(`Could not save the Markdown report${error instanceof Error ? `: ${error.message}` : ''}`)
  }
  return { jsonPath, markdownPath }
}

function validateMeasurementResult(value: unknown): MeasurementResult {
  if (!value || typeof value !== 'object') throw new Error('Benchmark runner returned invalid results')
  const result = value as MeasurementResult
  if (!Array.isArray(result.endpoints) || !isCompleteMeasurement(result)) {
    throw new Error('Benchmark runner returned an incomplete measurement set')
  }
  return result
}

function validateBenchmarkApiConfiguration(): {
  runId: string
  apiBaseUrl: string
  ownerEmail: string
  ownerPassword: string
} {
  const runId = assertRunId(process.env.BENCHMARK_RUN_ID)
  const composeProject = `flowsuite-perf-${runId}`
  if (process.env.BENCHMARK_COMPOSE_PROJECT !== composeProject) {
    throw new Error('Refusing an unverified benchmark Compose project')
  }

  const apiBaseUrl = process.env.BENCHMARK_API_BASE_URL
  if (apiBaseUrl !== 'http://api:3000') {
    throw new Error('Refusing a non-isolated benchmark API endpoint')
  }
  const ownerEmail = process.env.BENCHMARK_OWNER_EMAIL ?? ''
  const ownerPassword = process.env.BENCHMARK_OWNER_PASSWORD ?? ''
  if (!/^[^\s@]+@[^\s@]+\.test$/.test(ownerEmail) || !ownerPassword) {
    throw new Error('Benchmark owner credentials are not configured')
  }
  return { runId, apiBaseUrl, ownerEmail, ownerPassword }
}

async function authenticate(baseUrl: string, email: string, password: string): Promise<string> {
  let response: Response
  try {
    response = await fetch(`${baseUrl}/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(30_000),
    })
  } catch {
    throw new Error('Benchmark authentication request failed')
  }
  const body = await response.arrayBuffer()
  if (!response.ok) throw new Error(`Benchmark authentication failed with HTTP ${response.status}`)

  let parsed: { accessToken?: unknown }
  try {
    parsed = JSON.parse(new TextDecoder().decode(body)) as { accessToken?: unknown }
  } catch {
    throw new Error('Benchmark authentication returned an invalid response')
  }
  if (typeof parsed.accessToken !== 'string' || !parsed.accessToken) {
    throw new Error('Benchmark authentication did not return an access token')
  }
  return parsed.accessToken
}

export async function measureEndpoint(
  baseUrl: string,
  token: string,
  path: string,
  fetcher: typeof fetch = fetch,
): Promise<EndpointSummary> {
  const requests: RequestSample[] = []
  for (let attempt = 1; attempt <= REQUESTS_PER_ENDPOINT; attempt += 1) {
    requests.push(await requestSample(baseUrl, token, path, attempt, fetcher))
  }
  return summarizeEndpoint(path, requests)
}

async function requestSample(
  baseUrl: string,
  token: string,
  path: string,
  attempt: number,
  fetcher: typeof fetch,
): Promise<RequestSample> {
  const started = performance.now()
  let response: Response | undefined
  let responseBodyBytes = 0
  let failureCode: RequestSample['failureCode']
  try {
    response = await fetcher(`${baseUrl}${path}`, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    })
    responseBodyBytes = (await response.arrayBuffer()).byteLength
    if (!response.ok) failureCode = 'HTTP_STATUS'
  } catch {
    failureCode = response ? 'RESPONSE_READ_ERROR' : 'NETWORK_ERROR'
  }
  return {
    attempt,
    statusCode: response?.status ?? null,
    latencyMs: Math.max(0, performance.now() - started),
    responseBodyBytes,
    ...(failureCode ? { failureCode } : {}),
  }
}

export async function measureConcurrentEndpoints(
  baseUrl: string,
  token: string,
  paths: string[],
  options: { concurrency: number; warmupMs: number; durationMs: number },
  fetcher: typeof fetch = fetch,
): Promise<EndpointSummary[]> {
  const { concurrency, warmupMs, durationMs } = options
  if (
    paths.length !== TOTAL_ENDPOINTS
    || paths.some((path) => !path.startsWith('/v1/'))
    || !Number.isInteger(concurrency)
    || concurrency < 2
    || concurrency > 25
    || !Number.isFinite(warmupMs)
    || warmupMs < 0
    || !Number.isFinite(durationMs)
    || durationMs < 1000
  ) {
    throw new Error('Concurrent benchmark profile is invalid')
  }

  let warmupCursor = 0
  const warmupDeadline = performance.now() + warmupMs
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (performance.now() < warmupDeadline) {
      const path = paths[warmupCursor % paths.length]
      warmupCursor += 1
      await requestSample(baseUrl, token, path, warmupCursor, fetcher)
    }
  }))

  const attempts = Array.from({ length: paths.length }, () => 0)
  const samples = paths.map(() => [] as RequestSample[])
  let measuredCursor = 0
  const measurementDeadline = performance.now() + durationMs
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (performance.now() < measurementDeadline) {
      const endpointIndex = measuredCursor % paths.length
      measuredCursor += 1
      attempts[endpointIndex] += 1
      samples[endpointIndex].push(await requestSample(
        baseUrl,
        token,
        paths[endpointIndex],
        attempts[endpointIndex],
        fetcher,
      ))
    }
  }))

  if (samples.some((requests) => requests.length === 0)) {
    throw new Error('Concurrent benchmark did not reach every endpoint')
  }
  return paths.map((path, index) => summarizeEndpoint(path, samples[index]))
}

export async function runMeasurements(concurrent = false): Promise<MeasurementResult> {
  const { runId, apiBaseUrl, ownerEmail, ownerPassword } = validateBenchmarkApiConfiguration()
  diagnosticSecrets = [ownerPassword]
  const token = await authenticate(apiBaseUrl, ownerEmail, ownerPassword)
  diagnosticSecrets.push(token)
  const projectId = deterministicProjectId(runId)
  const requests = createBenchmarkRequests(apiBaseUrl, projectId)

  const startedAt = new Date().toISOString()
  const endpoints = concurrent
    ? await measureConcurrentEndpoints(
      apiBaseUrl,
      token,
      requests.map((request) => request.path),
      { concurrency: CONCURRENT_CLIENTS, warmupMs: CONCURRENT_WARMUP_MS, durationMs: CONCURRENT_MEASUREMENT_MS },
    )
    : await Promise.all(requests.map((request) => measureEndpoint(apiBaseUrl, token, request.path)))
  const finishedAt = new Date().toISOString()
  const totalAttempts = endpoints.reduce((sum, endpoint) => sum + endpoint.attempts, 0)
  if (!concurrent && totalAttempts !== TOTAL_ATTEMPTS) throw new Error('Benchmark did not complete exactly 700 measured attempts')

  const result: MeasurementResult = {
    startedAt,
    finishedAt,
    attemptsPerEndpoint: concurrent ? null : REQUESTS_PER_ENDPOINT,
    totalAttempts,
    sequential: !concurrent,
    concurrency: concurrent ? CONCURRENT_CLIENTS : 1,
    warmupDurationSeconds: concurrent ? CONCURRENT_WARMUP_MS / 1000 : 0,
    measurementWindowSeconds: concurrent ? CONCURRENT_MEASUREMENT_MS / 1000 : 0,
    retries: 0,
    timing: 'Monotonic elapsed time from fetch start through complete response-body read; full HTTP round trip.',
    percentileMethod: 'Nearest-rank: sorted sample at ceil(p * n), 1-indexed.',
    endpoints,
  }
  assertNoConfiguredSecrets(JSON.stringify(result), diagnosticSecrets)
  return result
}

function runInsideCompose(): void {
  runMeasurements(process.env.BENCHMARK_CONCURRENT_PROFILE === 'true')
    .then((result) => {
      const output = `${JSON.stringify(result)}\n`
      assertNoConfiguredSecrets(output, diagnosticSecrets)
      process.stdout.write(output)
    })
    .catch((error: unknown) => {
      console.error(sanitizedOutput(
        error instanceof Error ? error.message : 'Benchmark measurement failed',
        diagnosticSecrets,
      ))
      process.exitCode = 1
    })
}

function runOrchestrator(): void {
  const config = loadLocalConfiguration()
  const runId = randomBytes(16).toString('hex')
  const project = `flowsuite-perf-${runId}`
  const databaseName = expectedDatabaseName(runId)
  const composeEnvironment: NodeJS.ProcessEnv = {
    ...process.env,
    ...config,
    BENCHMARK_RUN_ID: runId,
    BENCHMARK_DATABASE: databaseName,
    BENCHMARK_COMPOSE_PROJECT: project,
    BENCHMARK_CONCURRENT_PROFILE: process.argv.includes('--concurrent') ? 'true' : 'false',
  }
  delete composeEnvironment.DATABASE_URL
  delete composeEnvironment.TEST_DATABASE_URL
  delete composeEnvironment.POSTGRES_DB
  delete composeEnvironment.POSTGRES_USER
  delete composeEnvironment.POSTGRES_PASSWORD
  delete composeEnvironment.COMPOSE_FILE
  delete composeEnvironment.COMPOSE_PROJECT_NAME

  const secrets = [
    config.BENCHMARK_DB_PASSWORD,
    config.BENCHMARK_OWNER_PASSWORD,
    config.BENCHMARK_OWNER_EMAIL,
    config.BENCHMARK_JWT_SECRET,
    config.BENCHMARK_CSRF_SECRET,
  ]
  diagnosticSecrets = secrets
  const prefix = composePrefix(project)
  let stackStarted = false

  try {
    docker(['version', '--format={{.Server.Version}}'], composeEnvironment, secrets)
    verifyFreshProject(project, composeEnvironment, secrets)
    stackStarted = true
    compose(prefix, ['up', '--detach', 'db'], composeEnvironment, secrets)

    const databaseContainerId = verifyServiceContainer(
      prefix,
      'db',
      project,
      runId,
      composeEnvironment,
      secrets,
    )
    waitForHealthyContainer(databaseContainerId, 'database', composeEnvironment, secrets)
    const volumeName = verifyDatabaseVolume(
      databaseContainerId,
      project,
      runId,
      composeEnvironment,
      secrets,
    )
    const identity = queryDatabaseIdentity(prefix, composeEnvironment, secrets)
    const expectedTarget = assertSafeDatabaseTarget(
      `postgresql://${config.BENCHMARK_DB_USER}:${config.BENCHMARK_DB_PASSWORD}@db:5432/${databaseName}`,
      runId,
      config.BENCHMARK_DB_USER,
    )
    assertDatabaseIdentity(identity, expectedTarget)
    composeEnvironment.BENCHMARK_DB_VERIFICATION_ID = randomBytes(32).toString('hex')
    composeEnvironment.BENCHMARK_EXPECTED_SERVER_ID = identity.serverIdentity

    compose(prefix, ['up', '--detach', 'api'], composeEnvironment, secrets)
    const prepareId = verifyServiceContainer(prefix, 'prepare', project, runId, composeEnvironment, secrets)
    const prepareStatus = docker(
      ['inspect', '--format={{.State.Status}}', prepareId],
      composeEnvironment,
      secrets,
    )
    const prepareExitCode = docker(
      ['inspect', '--format={{.State.ExitCode}}', prepareId],
      composeEnvironment,
      secrets,
    )
    if (prepareStatus !== 'exited' || prepareExitCode !== '0') {
      throw new Error('Benchmark migrations or fixtures did not complete successfully')
    }

    const currentDatabaseContainerId = verifyServiceContainer(
      prefix,
      'db',
      project,
      runId,
      composeEnvironment,
      secrets,
    )
    if (currentDatabaseContainerId !== databaseContainerId) {
      throw new Error('Database container identity changed during benchmark preparation')
    }
    const apiId = verifyServiceContainer(prefix, 'api', project, runId, composeEnvironment, secrets)
    waitForHealthyContainer(apiId, 'API', composeEnvironment, secrets)

    const currentIdentity = queryDatabaseIdentity(prefix, composeEnvironment, secrets)
    assertDatabaseIdentity(currentIdentity, expectedTarget)
    if (currentIdentity.serverIdentity !== identity.serverIdentity) {
      throw new Error('Database server identity changed before measurement')
    }
    const currentVolume = verifyDatabaseVolume(
      databaseContainerId,
      project,
      runId,
      composeEnvironment,
      secrets,
    )
    if (currentVolume !== volumeName) throw new Error('Database volume identity changed before measurement')

    const output = compose(
      prefix,
      ['run', '--rm', '--no-deps', '-T', 'benchmark'],
      composeEnvironment,
      secrets,
    )
    const measurement = validateMeasurementResult(parseJson<unknown>(output, 'benchmark results'))
    const files = persistReport(
      measurement,
      runId,
      project,
      databaseName,
      identity.serverIdentity,
      secrets,
    )
    logSafe(`Benchmark complete (${measurement.totalAttempts} attempts; concurrency ${measurement.concurrency}).`, secrets)
    logSafe(`Raw JSON: ${relative(ROOT, files.jsonPath)}`, secrets)
    logSafe(`Markdown: ${relative(ROOT, files.markdownPath)}`, secrets)
    logSafe(`Compose project: ${project}; database volume retained: ${volumeName}`, secrets)
  } finally {
    if (stackStarted) {
      compose(prefix, ['stop'], composeEnvironment, secrets)
      logSafe(`Benchmark services stopped; database volume retained for ${project}.`, secrets)
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.includes('--measure')) runInsideCompose()
  else {
    try {
      runOrchestrator()
    } catch (error) {
      console.error(sanitizedOutput(
        error instanceof Error ? error.message : 'Performance benchmark failed',
        diagnosticSecrets,
      ))
      process.exitCode = 1
    }
  }
}
