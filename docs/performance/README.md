# Reproducible API performance benchmark

This benchmark measures seven authenticated FlowSuite GET endpoints against an isolated, run-specific PostgreSQL 17 database and API container. It does not use the development Compose project, a host database port, or an external database.

## One-time local setup

From the repository root in PowerShell:

```powershell
Copy-Item .env.performance.example .env.performance.local
```

Replace the example secrets in `.env.performance.local`. Generate separate 64-character hexadecimal values for the database password, Owner password, JWT secret, and CSRF secret:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Use four distinct values and keep the owner email on the reserved `.test` domain. The local file is git-ignored; never copy its values into reports or logs.

## Run

Requires Docker with Compose v2 and Node.js 22 or later. From the repository root:

```powershell
Set-Location backend
npm.cmd ci
npm.cmd exec -- tsx scripts/performance/benchmark.ts
```

The host-side runner creates a random Compose project and database name, refuses to reuse any existing project resources, and starts only the benchmark PostgreSQL service. Before migrations, it verifies the PostgreSQL container's Compose labels, the run-specific named-volume labels and mount, the exact database/user name, and PostgreSQL's server system identifier. It rechecks the database identity before measuring. Only after those checks does it authorize the fixture container to deploy migrations and seed data. The application and benchmark runner share an internal-only Compose network; PostgreSQL has no published host port.

Direct `docker compose up` is not a supported benchmark command. The preparation service requires a host-issued random verification value and expected server identity; these are absent from the example environment file and provided only after host-side identity checks.

## Dataset and authentication

The isolated database is checked for existing application records before fixtures are added. The fixture set contains one organization, 25 active memberships including the benchmark Owner, 24 active projects, 288 tasks, 100 customers, 20 pending invitations, and one Professional plan/subscription. No audit entries are fabricated; the dashboard's audit-activity query simply returns no rows.

The runner authenticates the dedicated `.test` Owner through the normal login endpoint. Its access token remains in process memory and is never written to result files or output. The login may create a refresh-session record in the isolated database. Fixtures and migrations only add records; no existing rows are deleted, and the runner does not truncate tables or remove Docker volumes.

## Method and output

The measured GET endpoints are:

1. `/v1/projects`
2. `/v1/tasks`
3. `/v1/projects/{projectId}/tasks`
4. `/v1/customers`
5. `/v1/organization/members`
6. `/v1/organization/invitations`
7. `/v1/dashboard`

Each endpoint receives exactly 100 sequential requests, for 700 measured attempts total. There are no retries. Latency uses a monotonic timer from the start of `fetch` through complete response-body reading, so it covers the full HTTP round trip. The body is not saved. Response-body sizes count bytes returned by Fetch after transfer decoding, not wire bytes. A non-2xx response, network error, or response-body read error is recorded as a failure; the run continues without retry.

Each endpoint reports average, nearest-rank P50/P95/P99, maximum latency, status-code counts, each attempt's status/latency/body size, failed-request details, and average/minimum/maximum response-body size. Results are saved as matching JSON and Markdown files under `docs/performance/results/`. Reports contain no credentials, tokens, cookies, connection strings, or response bodies.

The report records the PRD's local target of common list/dashboard queries under 500 ms, but labels it **NOT ASSESSED**. The PRD does not define the load profile or percentile for acceptance; measured values alone do not constitute acceptance.

## Stopping and retained data

The runner stops benchmark containers after success or failure but intentionally retains the run-specific database volume and all reports. The printed Compose project name can be used to stop a stack left running after an interrupted process:

```powershell
docker compose --env-file .env.performance.local -f docker-compose.performance.yml -p <printed-project-name> stop
```

There is no automatic volume cleanup. Do not use the development Compose project, change the internal database target, or remove volumes as part of the benchmark workflow.

## Historical, unverified figures

Earlier documentation reported a local run with 700 requests, zero errors, a maximum request latency of 27.77 ms, and a highest endpoint P95 of 23.78 ms. No reproducible script or committed raw output was available to verify its endpoint list, dataset, timing boundaries, or percentile calculation. Those figures are historical claims only; they are not results of this harness and are not included in its benchmark reports.

## Database-free tests

Run the safety and metrics unit tests from `backend` without Docker or database access:

```powershell
node --import tsx --test scripts/performance/benchmark.test.ts
```
