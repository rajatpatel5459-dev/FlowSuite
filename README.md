# FlowSuite

FlowSuite is a multi-tenant SaaS workspace application. The implemented product includes email/password authentication and password reset, organization membership and invitations, role-based access, tenant-scoped projects, tasks and customers, organization-name settings, and a role-scoped dashboard. The backend is built with Node.js, Express, TypeScript, Prisma and PostgreSQL; the frontend uses React, Vite and TypeScript.

The implemented product includes plan-based entitlements and seat, project, and monthly API request limits; Razorpay Subscriptions checkout, signature-verified webhooks, cancellation/plan changes, invoice history, billing APIs, and an organization-scoped billing and usage dashboard. Configure Razorpay API credentials, a webhook secret, and matching monthly plan IDs before using paid-plan changes. Customer-project links and task deletion are not implemented. Redis is part of the local Compose stack but is not currently used by application code.

Phase 4 verification status, performance measurements, deployment prerequisites, and the remaining manual acceptance checklist are documented in [the final acceptance report](./docs/FINAL-ACCEPTANCE-REPORT.md) and [walkthrough checklist](./docs/PHASE-4-ACCEPTANCE-WALKTHROUGH.md). Razorpay live credentials, plan IDs, hosted webhook configuration, and provider-side payment acceptance must be configured before production billing is enabled.

## Prerequisites

- Node.js 22 or later and npm
- Docker Desktop with Docker Compose

## Configure the environment

The root [`.env.example`](./.env.example) contains safe local Compose placeholders. The backend [`.env.example`](./backend/.env.example) contains settings for running the backend directly on the host. Create each `.env` only if it does not already exist, then replace placeholder secrets with locally generated values:

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
if (-not (Test-Path backend\.env)) { Copy-Item backend\.env.example backend\.env }
```

Never commit `.env` files or use these local settings as production credentials. Compose requires `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `JWT_SECRET`, and `CSRF_SECRET` in the root `.env`. Use separate random values of at least 32 bytes for the JWT and CSRF secrets. For paid plans, configure `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, and each `RAZORPAY_PLAN_<PLAN_NAME>_MONTHLY` ID. Create monthly Razorpay plans matching the seeded INR amounts. Use test credentials for sandbox acceptance; use live credentials only in production secret settings. The examples also document configurable service ports, `WEB_ORIGIN`, and `COOKIE_SECURE`.

For direct backend development, configure `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `CSRF_SECRET`, and `WEB_ORIGIN` in `backend\.env`. Local email uses Mailpit (`EMAIL_PROVIDER=mailpit`, `SMTP_HOST`, and `SMTP_PORT`). Production uses authenticated Nodemailer SMTP (`EMAIL_PROVIDER=smtp`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and `EMAIL_FROM`); keep the SMTP password in the hosting provider's secret store. `WEB_ORIGIN` must list the exact frontend origins used in the browser.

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

## Production email on Render

The production mailer sends password resets and organization invitations through authenticated Nodemailer SMTP. Set the variables on the Render backend service using the host, credentials, and TLS settings supplied by your SMTP provider:

| Variable | Value |
|---|---|
| `EMAIL_PROVIDER` | `smtp` |
| `SMTP_HOST` | Your provider's SMTP hostname |
| `SMTP_PORT` | `465` for implicit TLS or `587` for STARTTLS, per provider |
| `SMTP_SECURE` | `true` for port 465; `false` for port 587 |
| `SMTP_USER` | SMTP username |
| `SMTP_PASSWORD` | SMTP password; store as a secret |
| `EMAIL_FROM` | `FlowSuite <no-reply@your-verified-domain>` |

Render Free web services cannot send SMTP traffic over ports 25, 465, or 587. Port 25 is blocked on paid services too; Render paid services allow SMTP on 465 and 587. If your service is Free, SMTP will require a provider-supported alternate port that Render permits, or a Render plan that allows 465/587. Check your provider's port/TLS guidance. Deploy/restart the backend after saving the values, then test password reset and organization invitations with addresses you control. Keep SMTP credentials server-side. Local Compose continues to use Mailpit.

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
