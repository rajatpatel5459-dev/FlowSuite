# FlowSuite Phase 1 Database Corrections

**Date:** 2026-11-10  
**Scope:** Approved audit-log retention/immutability and default plan seeding corrections only.

## Changed files

- `backend/prisma/schema.prisma`
- `backend/prisma/migrations/20261110171100_audit_log_retention/migration.sql`
- `backend/prisma/seed-plans.ts`
- `backend/prisma/seed.ts`
- `backend/package.json`
- `backend/src/database-foundation.integration.test.ts`
- `docs/DATABASE-DESIGN.md`
- `docs/FEATURE-CHECKLIST.md`
- `README.md`
- `docs/PHASE-1-DATABASE-CORRECTIONS.md`

The already-applied `20261110111552_init` migration was not modified. No authentication, frontend, billing, or Stripe implementation was added.

## Audit retention implementation

`AuditLog.organizationId` remains a required UUID and retains tenant/history indexes but is now a historical identifier, not a foreign key. Organization and Membership no longer expose live audit relations. Audit rows hold required `organizationName` and `actorName` snapshots plus nullable actor email, user ID, membership ID, and role snapshots. The membership/user identifiers are scalar historical values without foreign keys; deleting an organization, membership, or user therefore cannot cascade to or be blocked by audit history.

The migration backfills the available organization name and actor identity/role from existing related rows before dropping the two audit foreign keys. These are the current related-row values at migration time and cannot reconstruct older names/roles if they had already changed. Unattributed/system events receive `actorName = 'System'`; organization and actor names are then made non-null. New audit-writing code must supply event-time snapshots when creating each row.

## Trigger implementation

The migration creates `public.prevent_audit_log_mutation()` and:

- A row-level `BEFORE UPDATE OR DELETE` trigger on `audit_logs`.
- A statement-level `BEFORE TRUNCATE` trigger on `audit_logs`.

The trigger raises a PostgreSQL exception for all three operations. `INSERT` is unaffected and was exercised by the integration tests. While enabled, these triggers reject ordinary DML even for the application’s normal SQL operations. This is not absolute protection: a database owner or superuser can disable triggers or alter the database. The runtime database role should not have owner/superuser privileges; current Compose wiring uses the configured PostgreSQL user, so privilege separation remains an operational follow-up.

## Plan seed implementation

`backend/prisma/seed-plans.ts` uses Prisma `upsert` keyed by unique plan name with an empty update, so reruns create missing defaults without overwriting existing plan configuration. It seeds Free, Starter, and Professional with the approved prices, INR currency, seat limits, project limits, API limits, and Advanced Analytics entitlement. Professional `projectLimit` is `NULL`.

Prisma 6.19 is configured through the supported `package.json` Prisma seed property; run `npm run db:seed` from `backend/`. This package property produces a deprecation warning indicating that it will be removed in Prisma 7; it works with the pinned Prisma 6.19 version used here.

## Migration details

Added `backend/prisma/migrations/20261110171100_audit_log_retention/migration.sql`. It adds and backfills snapshot columns, makes required snapshots non-null, removes the organization and actor-membership foreign keys from `audit_logs`, and installs the append-only triggers. The initial migration remains unchanged.

The migration was applied to the existing `flowsuite` development database using `prisma migrate deploy`; status subsequently reported the database up to date. No database or Docker volume was reset or deleted. A separate `flowsuite_test` database was created for integration tests and retained.

## Test and verification results

- Prisma format: **Passed**.
- Prisma validate: **Passed**.
- Prisma client generation: **Passed**.
- Development migration status: **Passed**, up to date after applying the new migration.
- Development migration deployment: **Passed**, applied only the new audit retention migration.
- Prisma diff, live development schema versus Prisma model: **Passed**, empty migration/no schema drift.
- Seed command: **Passed twice** against development DB. Query confirmed exactly three default plans and their expected values; Professional project limit is SQL `NULL`.
- Backend tests against isolated `flowsuite_test`: **Passed**, 2 test files and 5 tests. Tests cover organization deletion, membership and user deletion, rejected `UPDATE`, `DELETE`, and `TRUNCATE`, plan values, idempotency, and preserving existing plan values.
- Backend lint: **Passed**.
- Backend build: **Passed**.
- Docker services: **Passed**; backend, frontend, PostgreSQL, and Redis all reported healthy.

## Commands executed

Commands were run from `backend/` unless otherwise specified. Database URLs were supplied from local environment configuration and are omitted here.

- `npm run db:format`
- `npm run db:validate`
- `npm run db:generate`
- `prisma migrate deploy` against isolated `flowsuite_test`
- `npm test` with `TEST_DATABASE_URL` pointed at `flowsuite_test`
- `prisma migrate status` against development database
- `npm run db:migrate:deploy` against development database
- `prisma migrate status` against development database after deployment
- `prisma migrate diff --from-url ... --to-schema-datamodel prisma/schema.prisma --script`
- `npm run db:seed` twice against development database
- `npm run lint`
- `npm run build`
- `docker compose ps`
- PostgreSQL read-only query of seeded plan fields

## Failed checks and unresolved issues

- **Final required checks:** none failed.
- During test development, an incorrect seed-module import path and an unsupported `describe.sequential` API caused failed test attempts. Both were corrected; the final suite passed.
- One migration-status invocation used a nonexistent npm script and an initial grouped check stopped when it correctly reported the pending new migration. The supported Prisma CLI status command was then used, the migration was deployed, and final status passed.
- One final-check batch was initially run from the repository root instead of `backend/`; those invocations failed due to the missing root `package.json` and were rerun from the correct directory successfully.
- Prisma 6.19 warns that the supported `package.json#prisma` seed configuration is deprecated for Prisma 7. Upgrade/config migration is not part of this correction.
- Trigger protection can be bypassed by a sufficiently privileged database owner/superuser. Separate and restrict the application runtime database role before relying on triggers against privileged application credentials.
- Automated integration tests require `TEST_DATABASE_URL` to target a database whose name ends in `_test` and differs from `DATABASE_URL`. The test database is intentionally not reset; append-only test audit rows remain there.
- The pre-correction schema did not store organization/actor name or role snapshots, so historical values for existing audit rows cannot be recovered if they changed before this migration. The migration preserves the values available at migration time; future writers must snapshot values when recording an event.
