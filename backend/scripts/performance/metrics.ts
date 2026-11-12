import { createHash } from 'node:crypto'

export interface DatabaseTarget {
  databaseName: string
  username: string
}

export interface DatabaseIdentity extends DatabaseTarget {
  serverIdentity: string
}

export interface RequestSample {
  attempt: number
  statusCode: number | null
  latencyMs: number
  responseBodyBytes: number
  failureCode?: 'HTTP_STATUS' | 'NETWORK_ERROR' | 'RESPONSE_READ_ERROR'
}

export interface EndpointSummary {
  method: 'GET'
  path: string
  attempts: number
  latencyMs: {
    average: number
    p50: number
    p95: number
    p99: number
    maximum: number
  }
  responseBodyBytes: {
    average: number
    minimum: number
    maximum: number
  }
  statusCodes: Record<string, number>
  failedRequests: number
  failures: Array<{
    attempt: number
    statusCode: number | null
    latencyMs: number
    code: NonNullable<RequestSample['failureCode']>
  }>
  requests: RequestSample[]
}

export function expectedDatabaseName(runId: string): string {
  if (!/^[a-f0-9]{32}$/.test(runId)) throw new Error('Invalid benchmark run identifier')
  return `flowsuite_perf_${runId}_test`
}

export function assertSafeDatabaseTarget(
  connectionString: string | undefined,
  runId: string,
  expectedUsername: string,
): DatabaseTarget {
  if (!connectionString) throw new Error('Benchmark database URL is required')

  let url: URL
  try {
    url = new URL(connectionString)
  } catch {
    throw new Error('Benchmark database URL is invalid')
  }

  let databaseName: string
  let username: string
  try {
    databaseName = decodeURIComponent(url.pathname.slice(1))
    username = decodeURIComponent(url.username)
  } catch {
    throw new Error('Benchmark database URL is invalid')
  }
  if (
    url.protocol !== 'postgresql:'
    || url.hostname !== 'db'
    || url.port !== '5432'
    || !url.password
    || url.search
    || url.hash
    || databaseName !== expectedDatabaseName(runId)
    || username !== expectedUsername
    || !/^[a-z][a-z0-9_]{2,30}$/.test(username)
  ) {
    throw new Error('Refusing an unverified or non-benchmark database target')
  }

  return { databaseName, username }
}

export function assertDatabaseIdentity(
  identity: DatabaseIdentity,
  expected: DatabaseTarget,
): void {
  if (
    identity.databaseName !== expected.databaseName
    || identity.username !== expected.username
    || !/^[1-9]\d*$/.test(identity.serverIdentity)
  ) {
    throw new Error('Refusing an unverified database identity')
  }
}

export function assertComposeLabels(
  labels: Record<string, string | undefined>,
  expected: { project: string; service: string; runId: string },
): void {
  if (
    labels['com.docker.compose.project'] !== expected.project
    || labels['com.docker.compose.service'] !== expected.service
    || labels['org.flowsuite.performance.run_id'] !== expected.runId
  ) {
    throw new Error('Refusing an unverified Compose container')
  }
}

export function deterministicProjectId(runId: string): string {
  if (!/^[a-f0-9]{32}$/.test(runId)) throw new Error('Invalid benchmark run identifier')
  const hex = createHash('sha256').update(`${runId}:project:0`).digest('hex').slice(0, 32).split('')
  hex[12] = '5'
  hex[16] = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
  const value = hex.join('')
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`
}

export function percentile(values: number[], quantile: number): number {
  if (!values.length || values.some((value) => !Number.isFinite(value) || value < 0)) {
    throw new Error('Percentiles require finite, non-negative samples')
  }
  if (!(quantile > 0 && quantile <= 1)) throw new Error('Percentile must be in (0, 1]')

  const sorted = [...values].sort((left, right) => left - right)
  return sorted[Math.ceil(quantile * sorted.length) - 1]
}

function rounded(value: number): number {
  return Math.round(value * 1000) / 1000
}

export function summarizeEndpoint(path: string, requests: RequestSample[]): EndpointSummary {
  if (!requests.length) throw new Error('Endpoint summaries require request samples')

  const latencies = requests.map((request) => request.latencyMs)
  const responseSizes = requests.map((request) => request.responseBodyBytes)
  const statusCodes: Record<string, number> = {}
  const failures: EndpointSummary['failures'] = []

  for (const request of requests) {
    const status = request.statusCode === null ? 'NO_RESPONSE' : String(request.statusCode)
    statusCodes[status] = (statusCodes[status] ?? 0) + 1
    if (request.failureCode) {
      failures.push({
        attempt: request.attempt,
        statusCode: request.statusCode,
        latencyMs: request.latencyMs,
        code: request.failureCode,
      })
    }
  }

  return {
    method: 'GET',
    path,
    attempts: requests.length,
    latencyMs: {
      average: rounded(latencies.reduce((sum, value) => sum + value, 0) / latencies.length),
      p50: rounded(percentile(latencies, 0.5)),
      p95: rounded(percentile(latencies, 0.95)),
      p99: rounded(percentile(latencies, 0.99)),
      maximum: rounded(Math.max(...latencies)),
    },
    responseBodyBytes: {
      average: rounded(responseSizes.reduce((sum, value) => sum + value, 0) / responseSizes.length),
      minimum: Math.min(...responseSizes),
      maximum: Math.max(...responseSizes),
    },
    statusCodes,
    failedRequests: failures.length,
    failures,
    requests,
  }
}
