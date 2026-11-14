# FlowSuite

FlowSuite is a multi-tenant SaaS workspace application. The implemented product includes email/password authentication and password reset, organization membership and invitations, role-based access, tenant-scoped projects, tasks and customers, organization-name settings, and a role-scoped dashboard. The backend is built with Node.js, Express, TypeScript, Prisma and PostgreSQL; the frontend uses React, Vite and TypeScript.

The implemented product includes plan-based entitlements and seat, project, and monthly API request limits; Stripe test-mode checkout, subscription webhooks, cancellation/downgrade handling, billing APIs, and an organization-scoped billing and usage dashboard. Configure Stripe test-mode credentials and matching monthly price IDs before using paid-plan changes. Customer-project links and task deletion are not implemented. Redis is part of the local Compose stack but is not currently used by application code.

Phase 4 verification status, performance measurements, deployment prerequisites, and the remaining manual acceptance checklist are documented in [the final acceptance report](./docs/FINAL-ACCEPTANCE-REPORT.md) and [walkthrough checklist](./docs/PHASE-4-ACCEPTANCE-WALKTHROUGH.md). Stripe provider verification remains blocked pending mentor approval; no provider checkout has been performed.

## Prerequisites

- Node.js 22 or later and npm
- Docker Desktop with Docker Compose

## Configure the environment

The root [`.env.example`](./.env.example) contains safe local Compose placeholders. The backend [`.env.example`](./backend/.env.example) contains settings for running the backend directly on the host. Create each `.env` only if it does not already exist, then replace placeholder secrets with locally generated values:

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
if (-not (Test-Path backend\.env)) { Copy-Item backend\.env.example backend\.env }
```

Never commit `.env` files or use these local settings as production credentials. Compose requires `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `JWT_SECRET`, and `CSRF_SECRET` in the root `.env`. Use separate random values of at least 32 bytes for the JWT and CSRF secrets. For paid plans, configure `STRIPE_SECRET_KEY` with an `sk_test_` key, `STRIPE_WEBHOOK_SECRET` with the signing secret, and the Starter/Professional monthly price IDs. Stripe prices must be active recurring monthly prices matching seeded INR plan amounts. Never use live-mode credentials. The examples also document configurable service ports, `WEB_ORIGIN`, and `COOKIE_SECURE`.

For direct backend development, configure `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `CSRF_SECRET`, and `WEB_ORIGIN` in `backend\.env`. Email flows also require `SMTP_HOST` and `SMTP_PORT` to point to the local Mailpit service; `SMTP_FROM`, `NODE_ENV`, `PORT`, and `COOKIE_SECURE` are also documented in the example. `WEB_ORIGIN` must list the exact frontend origins used in the browser.

## Docker Compose: run the full stack

From the repository root, start the five Compose services:

```powershell
docker compose up -d
docker compose ps
```

Compose runs:

| Service | Host address (default) |
|---|---|
| Frontend | `http://localhost:8080` |
| Backend API | `http://localhost:3000` |
| PostgreSQL | `localhost:5432` |
| Redis | `localhost:6379` |
| Mailpit web interface | `http://localhost:8025` |
| Mailpit SMTP | `localhost:1025` |

The frontend and backend API are bound to loopback by default. PostgreSQL and Redis use Docker's configured host port mappings. Compose connects services internally using the `postgres`, `redis`, `mailpit`, and `backend` service names. The frontend proxies `/api/...` requests to the backend and removes the `/api` prefix.

Compose does **not** automatically run Prisma migrations or seed plan data. For initial local setup, follow the database steps below using the host-published PostgreSQL service. Ensure the backend CLI's `DATABASE_URL` points to the same Compose database and credentials before running migrations or seeding.

To run the backend and frontend directly on the host instead, start their dependencies in Docker:

```powershell
docker compose up -d postgres redis mailpit
```

## Direct local backend development

In a PowerShell terminal:

```powershell
Set-Location backend
npm ci
npm run dev
```

The backend listens on `http://localhost:3000` by default; `GET http://localhost:3000/health` is its health endpoint. Its direct-development environment example connects to host services at `localhost`.

### Prisma migrations and plan seed

Run these commands from `backend\`, with `DATABASE_URL` pointing to the intended local database:

```powershell
npm run db:migrate:dev
npm run db:seed
```

`db:migrate:dev` applies the development migrations. `db:seed` idempotently adds any missing Free, Starter, and Professional plan records without overwriting existing plan values. Other available Prisma commands are `npm run db:format`, `npm run db:validate`, `npm run db:generate`, and `npm run db:migrate:deploy` (for applying existing migrations in deployment/CI environments).

### Isolated backend test database

Database integration tests must use a **separate** PostgreSQL database whose name ends in `_test`. Set `TEST_DATABASE_URL` in `backend\.env` to that database, distinct from `DATABASE_URL`. The integration tests reject a missing test URL, a database without the `_test` suffix, or a test URL matching the configured application database.

Apply migrations to the test database before testing: temporarily point `DATABASE_URL` at the isolated test database and run `npm run db:migrate:deploy` from `backend\`; then restore `DATABASE_URL` to the development database while keeping `TEST_DATABASE_URL` set to the isolated database. Verify these URLs before running tests. **Never run integration tests against the development or production database.**

## Direct local frontend development

In a separate PowerShell terminal:

```powershell
Set-Location frontend
npm ci
npm run dev
```

Vite prints its URL on startup (default `http://localhost:5173`). Its `/api/...` development proxy targets the backend at `http://localhost:3000` and removes `/api` before forwarding.

## Mailpit: inspect local email

Mailpit captures application email locally; it does not send password-reset or invitation messages to an external email provider. Open `http://localhost:8025` and inspect the inbox after requesting a password reset or creating a team invitation. In Compose, the backend sends SMTP to `mailpit:1025`; when the backend runs directly on the host, it uses the host's `localhost:1025` endpoint.

## API documentation

- [OpenAPI 3.1 specification](./docs/openapi.yaml)
- [API plan and endpoint inventory](./docs/API-PLAN.md)

The backend API routes use the `/v1` prefix (for example, `http://localhost:3000/v1/...`). The frontend's `/api/v1/...` path is a proxy path; the proxy removes `/api`, forwarding the request to backend `/v1/...`. It is not the backend route prefix.

## Tests, lint, coverage, and builds

Run package commands from the corresponding directory:

| Check | Backend (`backend\`) | Frontend (`frontend\`) |
|---|---|---|
| Tests | `npm test` | `npm test` |
| Lint | `npm run lint` | `npm run lint` |
| Production build | `npm run build` | `npm run build` |
| Coverage | `npm run test:coverage` | Not configured |

Backend coverage uses V8 and enforces a minimum of **70% statement coverage**. Backend integration tests require the isolated `TEST_DATABASE_URL` described above. GitHub Actions also provisions a dedicated PostgreSQL test database, applies migrations, and runs backend coverage tests along with backend and frontend lint, tests, and builds.

## Project and planning documentation

- [Requirements](./docs/REQUIREMENTS.md)
- [Feature checklist](./docs/FEATURE-CHECKLIST.md)
- [Architecture](./docs/ARCHITECTURE.md)
- [Implementation architecture](./docs/IMPLEMENTATION-ARCHITECTURE.md)
- [Database design](./docs/DATABASE-DESIGN.md)
- [Development roadmap](./docs/DEVELOPMENT-ROADMAP.md)
- [Phase 4 test report](./docs/PHASE-4-TEST-REPORT.md)
- [Security review](./docs/SECURITY-REPORT.md)
- [Performance report](./docs/PERFORMANCE-REPORT.md)
- [Deployment guide and readiness](./docs/DEPLOYMENT-GUIDE.md)
- [Final acceptance report](./docs/FINAL-ACCEPTANCE-REPORT.md)

These documents include planned and unresolved items as well as implemented scope; consult the feature checklist and API documentation before treating a planned item as available.
