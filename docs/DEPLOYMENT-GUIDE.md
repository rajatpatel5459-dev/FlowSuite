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
| Production SMTP provider and verified sender domain | Password resets and invitations | **IMPLEMENTED; CONFIGURATION PENDING**: production sends through authenticated Nodemailer SMTP. Configure `EMAIL_PROVIDER=smtp`, SMTP host/port/TLS/user/password, and `EMAIL_FROM` on the backend service, then verify delivery. |
| Razorpay account, monthly plan IDs, API keys and webhook secret | Paid checkout/webhook acceptance | **CONFIGURATION PENDING**; configure test mode first, then live mode for production. |

The checked-in Compose file is a **local** configuration: every published port binds to `127.0.0.1`, backend `NODE_ENV` defaults to `development`, and `COOKIE_SECURE` defaults to `false`. Local email uses Mailpit; production email uses authenticated SMTP and never falls back to Mailpit. A hosted deployment needs an approved public ingress/TLS route and production-specific configuration; do not expose PostgreSQL, Redis, or Mailpit. Set exact trusted `WEB_ORIGIN` values and `COOKIE_SECURE=true` in production.

## Runtime configuration inventory

- Compose database and application secrets: `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `JWT_SECRET`, `CSRF_SECRET`.
- Production application settings: `NODE_ENV=production`, `WEB_ORIGIN=https://<approved-domain>` (exact origin), `COOKIE_SECURE=true`; backend `PORT` is 3000 and frontend container port is 8080. Host port exposure must be handled by the selected ingress design, not by publishing database/Redis ports.
- Local development email uses `EMAIL_PROVIDER=mailpit`, `SMTP_HOST`, `SMTP_PORT`, and `SMTP_FROM`. Production email uses `EMAIL_PROVIDER=smtp`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and `EMAIL_FROM` set to a sender on a domain verified with the provider. Store the SMTP password only in the backend secret store. Render Free blocks outbound SMTP ports 25, 465, and 587; port 25 is blocked on every plan, while paid services permit 465/587. On a Free service, use an alternate provider-supported SMTP port only after confirming Render permits it, or upgrade the backend service.
- `TEST_DATABASE_URL` belongs only in test environments and must refer to a separate `_test` database; do not configure it in a production runtime.
- Razorpay server-side settings: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, and `RAZORPAY_PLAN_<PLAN_NAME>_MONTHLY` (for example, `RAZORPAY_PLAN_STARTER_MONTHLY`). Create monthly Razorpay Plans whose amount and INR currency match the seeded FlowSuite plans. Set the webhook URL to `https://<api-domain>/v1/billing/webhooks/razorpay` and subscribe to subscription lifecycle events (`subscription.activated`, `subscription.charged`, `subscription.updated`, `subscription.pending`, `subscription.halted`, `subscription.cancelled`, and `subscription.completed`). Store the live key secret and webhook secret only in the backend host's secret store; never expose them to the frontend.
- No object storage is required by current application code. Redis is present in Compose but currently unused by application code.

Before production billing, verify a sandbox checkout and webhook delivery end to end, then replace the sandbox key pair, webhook secret, and plan IDs with live-mode values. In Razorpay, the webhook secret is configured independently of the API key secret. Never place these credentials in frontend variables or build arguments.

## Readiness status

- Local Compose configuration, image builds, service health and HTTP smoke checks: **PASS**.
- Fresh migration and seed on isolated test database: **PASS**.
- Hosted provider/domain/TLS, production secret management, backups and restore drill: **PENDING** (provider/domain not selected).
- Production SMTP code path: **IMPLEMENTED**; provider credentials, verified sender domain, and live delivery acceptance: **PENDING**.
- Razorpay provider test-mode end-to-end: **PENDING**; configure matching sandbox plans and webhook delivery, then validate checkout, renewal, payment failure, cancellation and invoice links before enabling live billing.
- External deployment: **PENDING** explicit approval and deployment target selection; none performed.
