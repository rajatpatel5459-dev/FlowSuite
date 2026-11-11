# FlowSuite Development Roadmap

## Guardrails

This roadmap preserves the four-week sequence in PRD §10 and approved Option A (§5.1). Work only on the currently authorized phase; do not begin the next phase without user/mentor approval. D-01–D-05 are approved implementation decisions, recorded separately from PRD requirements. Remaining details and their resolution phases are tracked in [REQUIREMENTS.md](./REQUIREMENTS.md#other-ambiguities-and-decisions-to-confirm). This document is a plan, not a report of completed work.

## Phase 1 implementation status

Phase 1 implementation has been started. The database foundation, authentication routes, and responsive authentication screens are present, and the authentication implementation report records successful source-level checks. Phase 1 is **not verified complete**: the normalized-email migration has not been applied, PostgreSQL-backed integration tests were skipped, and Docker/service health could not be verified because Docker/PostgreSQL was unavailable. The Phase 1 exit check below remains open until its required behavior and infrastructure are verified. See [PHASE-1-AUTHENTICATION-REPORT.md](./PHASE-1-AUTHENTICATION-REPORT.md) for the recorded evidence and unresolved checks.

## Phase 1 — Foundations: authentication, organizations, data model

**Goal:** running application with real authentication and correctly modeled multi-tenant database. (§10 Week 1)

- [x] Confirm Option A; set up repository, TypeScript frontend/backend, Docker Compose for API/PostgreSQL/Redis, and GitHub Actions CI skeleton. (§5.1, §5.4, §10 Week 1)
- [x] Design schema for users, organizations, memberships, projects, tasks, customers, plans, subscriptions, audit logs; resolve core membership/tenant constraints. (§5.6–§5.7, §10 Week 1)
- [ ] Implement D-01: use `Organization.id` as tenant root, omit self-referencing `organization_id`, include `organization_id` on tenant-owned entities, and enforce organization scope in queries and backend authorization. The schema follows the tenant-root design; complete API-level tenant enforcement remains unverified. (§5.6–§5.7; D-01)
- [ ] Implement registration, organization creation, Owner membership, Free subscription, login, logout, JWT issue/refresh, password reset. Routes and UI are present; database-backed acceptance remains unverified. (FR-01–FR-05, FR-40; §10 Week 1)
- [ ] Implement D-04 access/refresh lifetimes, refresh rotation/reuse detection, active-session logout invalidation, time-limited password reset, and secure cookie storage. Add CSRF double-submit/origin middleware for cookie-authenticated mutations and test each lifecycle/security transition. Source-level implementation and unit tests exist; PostgreSQL lifecycle integration tests remain unverified. (FR-02–FR-04; D-04)
- [ ] Unit-test authentication flows and tenant membership invariants. Auth security/mailer unit tests pass; PostgreSQL integration tests were skipped without an isolated test database. (§8.4; §10 Week 1)
- [x] Document environment setup and secrets handling as the foundation is established. (§8.1, §8.5)

**Exit check:** application infrastructure starts; auth and registration tests pass; tenant relationship is represented and enforced. (§5.6, §8.4; §10 Week 1)

## Phase 2 — Core product: workspace and RBAC

**Goal:** core workspace features usable end-to-end with backend role enforcement. (§10 Week 2)

- [ ] Implement organization-scoped projects and tasks with the approved D-02 role matrix and D-05 Member visibility rules. (FR-20–FR-24)
- [ ] The Week 2 plan says task CRUD, but task deletion is not specified by FR-22–FR-24; confirm deletion semantics and authorization before treating it as in scope or implementing it. (§10 Week 2; FR-22–FR-24)
- [ ] Implement and test direct-project and task-derived project visibility, assigned-task-only Member access, status-only Member updates, and organization scoping. Owner/Admin/Manager may manage same-org direct project assignments; resolve exact workflow/UX details before adding behaviors beyond that permission. (§5.7, FR-22–FR-24; D-05)
- [ ] Implement member invitations, invite acceptance, Owner role changes/removals, and the corresponding responsive membership screens. (FR-10–FR-13)
- [ ] Use Mailpit only as a local development email sink; do not integrate an external production email provider. (D-03; §3.2)
- [ ] Implement approved invitation seat accounting: active memberships plus pending unexpired invitations; acceptance atomically converts the reservation into a Member membership by default; expired invitations are invalid and non-reserving. Resolve exact expiry duration, resend/revocation, duplicate and existing-account behavior, and public-route exception before the affected implementation. (FR-10–FR-13, FR-42–FR-43; D-03)
- [ ] Implement organization-scoped customer records; implement Should-have project links after confirming relationship semantics if capacity permits. (FR-30–FR-31)
- [ ] Implement authorization middleware and apply role checks to every protected endpoint. (§4.1, §8.1)
- [ ] Apply the approved D-02 matrix consistently in backend RBAC, API authorization, and frontend affordances; preserve Admin/Manager project create/update/archive rights required by FR-20. (§4, FR-20–FR-24)
- [ ] Build login/register, dashboard, project, task, and customer screens; ensure responsive UI and role-appropriate affordances. (§10 Week 2; §12 UI/UX)
- [ ] Add paginated lists. (§8.2)
- [ ] Verify list/dashboard performance against the 500 ms local-test target using an agreed test profile. (§8.2; profile TBD)
- [ ] Integration-test that Organization A cannot read or modify Organization B data. (§8.4; §9)

**Exit check:** critical CRUD is end-to-end, scoped, role-authorized server-side, with cross-tenant regression coverage. (§3.3, §9; §10 Week 2)

## Phase 3 — Subscription, billing, and usage

**Goal:** data-driven limits are enforced and upgrades change entitlements. (§10 Week 3)

- [ ] Implement plan/subscription model and named entitlement resolution; keep plan configuration out of business-logic constants. (§5.7, §7, §7.1)
- [ ] Implement Stripe test-mode checkout and webhook; apply plan changes only after webhook processing. (FR-40–FR-41; §9)
- [ ] Enforce seat, project, and API-request limits with actionable errors. (FR-21, FR-42–FR-43)
- [ ] Test approved invitation seat reservations, concurrent invite limits, and atomic conversion to active membership. (FR-42–FR-43; D-03)
- [ ] Implement only the simple usage-reset job allowed by the selected Option A stack. (§3.2, §5.1)
- [ ] Build the Must usage dashboard and billing/plan flow; add Should-have invoice history only if capacity permits. (FR-40–FR-41, FR-50 Must; FR-45 Should; §10 Week 3)
- [ ] Implement Must audit writes for required actions; add the Should-have Owner/Admin paginated, filterable audit read screen only if capacity permits. (FR-14 Must, FR-51 Should; §10 Week 3)
- [ ] After Must billing behavior, implement Should-have grace-period and invoice behavior if schedule permits and once unresolved lifecycle details are decided. (FR-44–FR-45)

**Exit check:** verify Free plan limits, checkout/webhook plan transition, audit events, and usage view. (§7, §9; §10 Week 3)

## Phase 4 — Hardening, documentation, deployment

**Goal:** documented, tested, deployable app verified against acceptance criteria. (§10 Week 4)

- [ ] Close test gaps and achieve at least 70% backend business-logic statement coverage. (§8.4)
- [ ] Review rate limiting, write validation, and consistent error format. (FR-06 Should; §8.1, §8.3)
- [ ] Complete API documentation, README, and 1–2 page architecture note. (§8.5, §11)
- [ ] Verify Compose runs frontend, backend, PostgreSQL, and Redis with one command. (§9, §11)
- [ ] Deploy to one cloud host and verify the deployed app against Section 9. (§10 Week 4, §11)
- [ ] Preserve incremental commit history and prepare the required recorded/live Section 9 walkthrough. (§11)
- [ ] Run final review of isolation, roles, limits, billing, audit log, CI, and API documentation. (§9, §10 Week 4)

**Exit check:** all Section 9 acceptance criteria demonstrably verified; CI tests pass on push. (§9)

## Suggested validation gates

These are verification activities, not additional product requirements:

1. Per phase, run only relevant tests/build/lint; do not skip existing tests. (PRD §8.4; project development rules)
2. Add tests alongside auth, RBAC, tenant scoping, entitlements, and billing changes. (§8.4)
3. Before release, manually verify two-organization isolation through UI and direct API, all four roles, Free limits, Stripe test upgrade, audit data, Compose startup, and docs/API parity. (§9)
4. Record actual commands and results at phase completion; do not claim unrun checks. (§9; project development rules)
