# Deployment Guide and Readiness

## Scope

This guide documents the verified local Compose deployment and the prerequisites for a later hosted deployment. No cloud provider, domain, DNS zone, or TLS termination target is selected in the PRD; no external deployment was performed.

## Local Compose

From the repository root, configure `.env` from `.env.example` with unique local secrets, then run:

```powershell
docker compose up -d --build
docker compose ps
```

Compose uses loopback bindings for the frontend, API, database, Redis and Mailpit. Local verification on 13 November 2026 showed all five services healthy, API `GET /health` returning `ok`, and frontend HTTP 200. `docker compose config --quiet` and Docker builds for the backend and frontend images pass. Apply migrations with `npm run db:migrate:deploy` from `backend/` and seed plans with `npm run db:seed` against the intended database before first use. Keep a separate `_test` database for integration checks.

## Hosted deployment prerequisites

Before publishing a hosted instance, provision the following; none is configured by this repository:

| Requirement | Needed for | Status |
|---|---|---|
| Cloud hosting account and project (provider not selected) | Run frontend/API and persistent database | **PENDING** |
| Domain and DNS-zone access | Public application URL; A/AAAA or provider-required CNAME records | **PENDING** |
| TLS termination and certificate | HTTPS and secure browser cookies; may be host load balancer or reverse proxy | **PENDING** |
| Durable PostgreSQL service/storage and backup policy | Application state; establish retention and test restore before launch | **PENDING** |
| Host secret store | Database password, JWT and CSRF secrets, trusted origin and provider settings | **PENDING** |
| Production email delivery decision/service | Password resets and invitations | **BLOCKED** by current product scope: D-03 permits Mailpit only for local development and prohibits an external provider. Production email workflows are therefore not deploy-ready. |
| Stripe test-mode onboarding and secrets | Paid checkout/webhook acceptance | **BLOCKED** pending mentor approval; see final acceptance report. |

The checked-in Compose file is a **local** configuration: every published port binds to `127.0.0.1`, backend `NODE_ENV` defaults to `development`, `COOKIE_SECURE` defaults to `false`, and SMTP is intentionally restricted in application code to local Mailpit hosts. The frontend image listens on 8080 and proxies API requests to the internal backend. A hosted deployment needs an approved public ingress/TLS route and production-specific configuration; do not expose PostgreSQL, Redis, or Mailpit. Set exact trusted `WEB_ORIGIN` values and `COOKIE_SECURE=true` in production. The code's email restriction means an external SMTP hostname will be refused; do not bypass this guard without a separately approved product change.

## Runtime configuration inventory

- Compose database and application secrets: `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `JWT_SECRET`, `CSRF_SECRET`.
- Production application settings: `NODE_ENV=production`, `WEB_ORIGIN=https://<approved-domain>` (exact origin), `COOKIE_SECURE=true`; backend `PORT` is 3000 and frontend container port is 8080. Host port exposure must be handled by the selected ingress design, not by publishing database/Redis ports.
- Direct backend runs additionally need `DATABASE_URL`, `REDIS_URL`, and local development `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM`. Current production mail delivery is blocked by D-03.
- `TEST_DATABASE_URL` belongs only in test environments and must refer to a separate `_test` database; do not configure it in a production runtime.
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_STARTER_MONTHLY`, and `STRIPE_PRICE_PROFESSIONAL_MONTHLY` remain blocked pending mentor approval. This guide does not provide or set their values.
- No object storage is required by current application code. Redis is present in Compose but currently unused by application code.

For eventual paid-plan test acceptance, configure the server-side Stripe variables only after mentor approval; see [final acceptance](./FINAL-ACCEPTANCE-REPORT.md). Never place Stripe secrets in frontend variables or build arguments.

## Readiness status

- Local Compose configuration, image builds, service health and HTTP smoke checks: **PASS**.
- Fresh migration and seed on isolated test database: **PASS**.
- Hosted provider/domain/TLS, production secret management, backups and restore drill: **PENDING** (provider/domain not selected).
- Production email delivery: **BLOCKED** by current local-only Mailpit scope.
- Stripe provider test-mode end-to-end: **BLOCKED** pending mentor approval; local signature and lifecycle tests pass.
- External deployment: **PENDING** explicit approval and deployment target selection; none performed.
