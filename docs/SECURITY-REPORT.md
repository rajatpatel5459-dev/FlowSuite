# Phase 4 Security Review

Date: 13 November 2026

This is an implementation review and targeted verification record, not a third-party penetration test.

## Verified controls

- Billing and audit APIs use authenticated organization context and organization-scoped queries; audit history is Owner/Admin-only.
- Stripe webhook handling verifies signatures before processing, records event IDs for idempotency, and applies subscription/plan changes transactionally after verified events.
- Checkout uses server-side plan and customer data with trusted configured return origins. Stripe secret credentials remain server-side and are supplied through environment variables.
- Entitlement checks occur on backend routes. Usage counters are organization-scoped and serialized for concurrent monthly requests; rejected requests, auth endpoints, health checks and Stripe webhooks are excluded from usage counting.
- Existing JWT, role authorization, tenant isolation, invitation seat reservation, and append-only audit protections were preserved. Targeted integration tests exercise authorization, cross-organization isolation, signature rejection, duplicate webhook handling, and usage limits.
- Compose PostgreSQL, Redis, Mailpit, API and frontend host ports bind to `127.0.0.1`.
- `.env.example` files contain placeholders, not credentials. Stripe readiness was checked without printing values; required Stripe settings are absent/placeholders.

## Findings and limits

- The initial backend audit reported four High package findings: `prisma`, `@prisma/config`, `deepmerge-ts`, and `effect`. These represented two advisories in the Prisma CLI dependency chain: [GHSA-ggr8-5vv4-36mx](https://github.com/advisories/GHSA-ggr8-5vv4-36mx) (deepmerge-ts versions below 8.0.0; recursive object stack exhaustion) and [GHSA-38f7-945m-qr2g](https://github.com/advisories/GHSA-38f7-945m-qr2g) (effect versions below 3.20.0; AsyncLocalStorage context contamination under concurrent RPC fibers, CVSS 7.4). Prisma 6.19.3 updates effect to 3.21.0. Its config manifest still pins deepmerge-ts 7.1.5, so a scoped npm override pins `@prisma/config` to fixed 8.0.2. Prisma 7.10.1 itself uses deepmerge-ts 8.0.2; a direct major upgrade was avoided to preserve Prisma 6 behavior. `npm audit` and `npm audit --omit=dev` now both report zero vulnerabilities. Prisma schema validation, Prisma Client generation, backend TypeScript build, and billing tests passed with this dependency tree. Recheck the override when Prisma is upgraded because it overrides Prisma 6's exact nested dependency version.
- Both frontend `react(set-state-in-effect)` warnings were fixed by moving initial data state updates into async response handlers and adding stale-request cleanup. `npm run lint` is now clean; frontend tests (14) and production build pass.
- Stripe provider-side behavior cannot be verified until test-mode credentials and matching monthly Price IDs are configured.
- No external penetration test, production security configuration review, or deployed environment verification was performed.
- Login rate limiting remains a PRD Should-have gap. It is tracked in the checklist/roadmap and is outside the Phase 3 billing implementation.

## Result

Dependency audit and targeted application controls passed their checks with no unresolved npm audit findings. Overall security acceptance is **PENDING** external/deployed review, a login-rate-limit product decision, and completion of the manual Phase 4 evidence. Stripe provider-side security behavior remains **BLOCKED** pending mentor approval; signature and idempotency behavior has local test evidence only. The walkthrough status is tracked in [Phase 4 acceptance checklist](./PHASE-4-ACCEPTANCE-WALKTHROUGH.md).
