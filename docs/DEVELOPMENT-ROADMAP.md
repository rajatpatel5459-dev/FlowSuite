# FlowSuite Development Roadmap

## Guardrails

This roadmap preserves the four-week sequence in PRD §10 and approved Option A (§5.1). Work only on the currently authorized phase; do not begin the next phase without user/mentor approval. D-01–D-05 are approved implementation decisions, recorded separately from PRD requirements. Remaining details and their resolution phases are tracked in [REQUIREMENTS.md](./REQUIREMENTS.md#other-ambiguities-and-decisions-to-confirm). Status notes record the current implementation and evidence; later-phase implementation does not imply that work was authorized, the phase was completed, or its exit check passed.

**Status labels:** **IMPLEMENTED** means the behavior exists; **VERIFIED** means the stated checks passed; **PARTIALLY VERIFIED** means available checks cover only part of the requirement; **PENDING ACCEPTANCE** means the required implementation or acceptance evidence is still outstanding. A checked item records completion only at the scope described, not completion of its phase.

## Phase 1 implementation status

Phase 1 foundation, schema, registration/login, refresh/logout, password reset, organization and membership flows are implemented. D-01 tenant-root schema and tenant-scoped backend behavior, and D-04 refresh-session, cookie and CSRF protections, have implementation and test evidence. Email normalization and the one-organization membership policy are implemented. All five Prisma migrations are applied with none pending in both development and isolated test databases. Docker Compose PostgreSQL, Redis, backend, frontend and Mailpit services are healthy. The latest backend suite passed 65 tests across 8 files with 79.97% statement coverage, 70.49% branch coverage, 88.35% function coverage and 83.17% line coverage, exceeding the configured 70% statement threshold. Backend lint/build passed, and the user verified a successful GitHub Actions run. Phase 1 is verified; the broader Phase 2 acceptance remains pending. See the [manual acceptance report](./MANUAL-ACCEPTANCE-TEST-REPORT.md) for selected UI and API checks.

## Phase 1 — Foundations: authentication, organizations, data model

**Goal:** running application with real authentication and correctly modeled multi-tenant database. (§10 Week 1)

- [x] **VERIFIED** Confirm Option A; set up repository, TypeScript frontend/backend, Docker Compose for API/PostgreSQL/Redis, and GitHub Actions CI. Docker Compose also runs Mailpit; all five services were verified healthy and a GitHub Actions run passed. (§5.1, §5.4, §10 Week 1)
- [x] **VERIFIED** Design schema for users, organizations, memberships, projects, tasks, customers, plans, subscriptions, audit logs; resolve core membership/tenant constraints. Five migrations are applied with none pending in development and isolated test databases. (§5.6–§5.7, §10 Week 1)
- [x] **IMPLEMENTED; PARTIALLY VERIFIED** Implement D-01: use `Organization.id` as tenant root, omit self-referencing `organization_id`, include `organization_id` on tenant-owned entities, and enforce organization scope in queries and backend authorization. Tenant-root schema and scoped backend implementation are present; selected cross-tenant checks passed. Full cross-tenant read/modify/delete acceptance remains pending in Phase 2. (§5.6–§5.7; D-01)
- [x] **VERIFIED** Implement registration, organization creation, Owner membership, Free subscription, login, logout, JWT issue/refresh, password reset, email normalization and one-organization membership. Backend tests passed; the latest 65-test suite includes database-backed authentication tests. (FR-01–FR-05, FR-13, FR-40; §10 Week 1)
- [x] **VERIFIED** Implement D-04 access/refresh lifetimes, refresh rotation/reuse detection, active-session logout invalidation, time-limited password reset, and secure cookie storage. Add CSRF double-submit/origin middleware for cookie-authenticated mutations and test lifecycle/security transitions. (§8.4; FR-02–FR-04; D-04)
- [x] **VERIFIED** Unit- and integration-test authentication flows and tenant membership invariants. The latest backend suite passed 65 tests across 8 files, including PostgreSQL-backed integration tests using the isolated test database. Coverage was 79.97% statements. (§8.4; §10 Week 1)
- [x] **VERIFIED** Document environment setup and secrets handling as the foundation is established. The [README](../README.md) includes local setup, environment variable names and test instructions. (§8.1, §8.5)

**Exit check:** [x] **VERIFIED** Application infrastructure starts; auth and registration tests pass; tenant relationship is represented and enforced. The Phase 2 full acceptance criterion remains separate and open. (§5.6, §8.4; §10 Week 1)

## Phase 2 — Core product: workspace and RBAC

**Goal:** core workspace features usable end-to-end with backend role enforcement. (§10 Week 2)

- [x] **IMPLEMENTED; PARTIALLY VERIFIED** Implement organization-scoped projects and tasks with the approved D-02 role matrix and D-05 Member visibility rules. Backend tests and selected manual project/task UI checks passed; comprehensive role-by-endpoint acceptance remains pending. (FR-20–FR-24)
- Task deletion is out of scope: it is not specified by FR-22–FR-24. Do not interpret task CRUD as including DELETE. (§10 Week 2; FR-22–FR-24)
- [x] **IMPLEMENTED; PARTIALLY VERIFIED** Implement and test direct-project and task-derived project visibility, assigned-task-only Member access, status-only Member updates, and organization scoping. Owner/Admin/Manager may manage same-org direct project assignments; the manual report exercises selected flows only. (§5.7, FR-22–FR-24; D-05)
- [x] **IMPLEMENTED; PARTIALLY VERIFIED** Implement member invitations, invite acceptance, Owner role changes/removals, and the corresponding responsive membership screens. Manual checks exercised role workflows and last-active-Owner protection; not every restricted endpoint was manually verified. (FR-10–FR-13)
- [x] **VERIFIED** Use Mailpit only as a local development email sink; do not integrate an external production email provider. Invitation email delivery was manually verified. (D-03; §3.2)
- [x] **VERIFIED** Implement approved invitation seat accounting: active memberships plus pending unexpired invitations; acceptance atomically converts the reservation; expired invitations are invalid and non-reserving. Implement the approved role assignment, token, expiry, duplicate, existing-account and public-route rules. (FR-10–FR-13, FR-42–FR-43; D-03)
- [x] **IMPLEMENTED** Implement organization-scoped customer records. (FR-30)
- [ ] **PENDING ACCEPTANCE** Implement Should-have customer-project links after confirming relationship semantics if capacity permits. (FR-31)
- [x] **IMPLEMENTED; PARTIALLY VERIFIED** Implement authorization middleware and apply role checks to protected endpoints. Backend tests and selected manual checks provide evidence; every restricted operation has not been independently manually verified. (§4.1, §8.1)
- [x] **IMPLEMENTED; PARTIALLY VERIFIED** Apply the approved D-02 matrix in backend RBAC, API authorization, and frontend affordances; preserve Admin/Manager project create/update/archive rights required by FR-20. Owner can invite Admin/Manager/Member; Admin can invite Manager/Member; Manager/Member cannot invite. Owner-only role changes and organization-name updates are implemented. Manual checks cover selected UI flows, not every endpoint. (§4, FR-20–FR-24)
- [x] **IMPLEMENTED; PARTIALLY VERIFIED** Build login/register, dashboard, project, task, customer, membership/invitation, and organization-settings screens; ensure responsive UI and role-appropriate affordances. Selected UI flows were manually exercised. (§10 Week 2; §12 UI/UX)
- [x] **VERIFIED** Implement server-side pagination for project, task, customer, membership, and invitation list endpoints. They validate `page`/`pageSize`, cap page size at 100, apply offset/limit, and return page metadata and total counts; pagination parsing and response metadata have test coverage. (§8.2)
- [ ] **PENDING ACCEPTANCE** Frontend project, task, customer, membership, and invitation queries request only the first page (`pageSize=100`) and provide no page navigation or load-more. Implement and verify browsing beyond that page against the PRD requirements. (§8.2)
- [ ] **PENDING ACCEPTANCE** Verify list/dashboard performance against the 500 ms local-test target. The committed isolated local benchmark covered 7 endpoints with 100 sequential requests each (700 requests, zero errors); maximum observed endpoint P95 was 26.291 ms and maximum request latency was 37.187 ms. Formal PRD performance acceptance remains NOT_ASSESSED because the PRD does not define a load profile or percentile. (§8.2)
- [ ] **PARTIALLY VERIFIED; PENDING ACCEPTANCE** Verify organization isolation through UI and direct API. Manual checks confirmed Org B could not see or access Org A's project. Automated integration tests additionally verified Admin and Manager same-organization project read/update/archive access, and 404 responses for foreign-organization read/update/archive attempts. Member visibility and restricted archive behavior are also covered. Owner cross-organization read/update checks have existing automated/manual evidence. The complete four-role authorization matrix across all supported operations remains open; project DELETE is not exposed, and archive is the supported operation. See the [manual acceptance report](./MANUAL-ACCEPTANCE-TEST-REPORT.md). (§8.4; §9)

**Exit check:** [ ] **PENDING ACCEPTANCE** Critical CRUD must be end-to-end, scoped, role-authorized server-side, with cross-tenant regression coverage. Do not mark Phase 2 complete until the full four-role direct-API and cross-tenant read/modify/delete acceptance is evidenced. (§3.3, §9; §10 Week 2)

## Phase 3 — Subscription, billing, and usage

**Goal:** data-driven limits are enforced and upgrades change entitlements. (§10 Week 3)

- [x] **IMPLEMENTED** Seed plan configuration idempotently. (§7)
- [ ] **PENDING ACCEPTANCE** Complete named entitlement resolution and verify that plan configuration remains separate from business-logic constants. (§5.7, §7, §7.1)
- [ ] **PENDING ACCEPTANCE** Implement Stripe test-mode checkout and webhook; apply plan changes only after webhook processing. Stripe checkout/webhook and billing flow are not implemented. (FR-40–FR-41; §9)
- [x] **IMPLEMENTED** Enforce seat and project limits. (FR-21, FR-42–FR-43)
- [ ] **PENDING ACCEPTANCE** Record and enforce monthly API-request limits; monthly usage recording/enforcement is not implemented. (FR-42–FR-43)
- [x] **VERIFIED** Test approved invitation seat reservations and atomic conversion to active membership. (§8.4; FR-42–FR-43; D-03)
- [ ] **PENDING ACCEPTANCE** Verify concurrent invitation limit behavior. (FR-42–FR-43; D-03)
- [ ] **PENDING ACCEPTANCE** Implement only the simple usage-reset job allowed by the selected Option A stack. (§3.2, §5.1)
- [ ] **PENDING ACCEPTANCE** Build the Must usage dashboard, actionable API-limit UI, and billing/plan flow; these are not implemented. Add Should-have invoice history only if capacity permits. (FR-40–FR-41, FR-43, FR-50 Must; FR-45 Should; §10 Week 3)
- [x] **IMPLEMENTED** Add Must audit writes for required actions and append-only database protections. The Owner/Admin audit-log browsing UI/API remains unimplemented. Add the Should-have paginated, filterable audit read screen only if capacity permits. (FR-14 Must, FR-51 Should; §10 Week 3)
- [ ] **PENDING ACCEPTANCE** After Must billing behavior, implement Should-have grace-period and invoice behavior if schedule permits and once unresolved lifecycle details are decided. (FR-44–FR-45)

**Exit check:** [ ] **PENDING ACCEPTANCE** Verify Free plan limits, checkout/webhook plan transition, audit events, and usage view. Billing, monthly API usage, and the usage view remain incomplete. (§7, §9; §10 Week 3)

## Phase 4 — Hardening, documentation, deployment

**Goal:** documented, tested, deployable app verified against acceptance criteria. (§10 Week 4)

- [x] **VERIFIED** Configure and exceed the 70% backend business-logic statement coverage threshold: 79.97% statement coverage; 65 tests across 8 files passed in the latest run. Remaining coverage and acceptance gaps are not thereby closed. (§8.4)
- [ ] **PENDING ACCEPTANCE** Complete hardening review for rate limiting, write validation, and consistent error format. Login rate limiting is a Should-have and is not implemented. (FR-06 Should; §8.1, §8.3)
- [x] **VERIFIED** Complete API documentation, README, and 1–2 page architecture note. [OpenAPI](./openapi.yaml) documents all 37 implemented routes with 37 unique operation IDs and passed OpenAPI 3.1 validation; the [README](../README.md) documents setup, environment variable names and tests; [IMPLEMENTATION-ARCHITECTURE.md](./IMPLEMENTATION-ARCHITECTURE.md) is present. (§8.5, §11)
- [x] **VERIFIED** Run Compose with PostgreSQL, Redis, backend, frontend and Mailpit; all five services were healthy locally. (§9, §11)
- [ ] **PENDING ACCEPTANCE** Deploy to one cloud host and verify the deployed app against Section 9. Cloud deployment is not completed or verified. (§10 Week 4, §11)
- [x] **VERIFIED** Preserve incremental commit history and document selected manual acceptance checks in the [manual acceptance report](./MANUAL-ACCEPTANCE-TEST-REPORT.md).
- [ ] **PENDING ACCEPTANCE** Prepare and complete the required recorded/live Section 9 walkthrough. Existing manual and automated checks are selected evidence only, not the full walkthrough. (§9, §11)
- [ ] **PENDING ACCEPTANCE** Run final review of isolation, roles, limits, billing, audit log, CI, and API documentation. Full Section 9 acceptance remains open. (§9, §10 Week 4)

**Exit check:** [ ] **PENDING ACCEPTANCE** All Section 9 acceptance criteria must be demonstrably verified. CI tests pass on push, but cloud deployment and the full acceptance walkthrough remain outstanding. (§9)

## Suggested validation gates

These are verification activities, not additional product requirements:

1. Per phase, run only relevant tests/build/lint; do not skip existing tests. (PRD §8.4; project development rules)
2. Add tests alongside auth, RBAC, tenant scoping, entitlements, and billing changes. (§8.4)
3. Before release, manually verify two-organization isolation through UI and direct API, all four roles, Free limits, Stripe test upgrade, audit data, Compose startup, and docs/API parity. The [manual acceptance report](./MANUAL-ACCEPTANCE-TEST-REPORT.md) records selected UI and API checks; full Section 9 acceptance remains pending; the isolated benchmark report is committed, but formal performance acceptance is not assessed. (§9)
4. Record actual commands and results at phase completion; do not claim unrun checks. (§9; project development rules)
