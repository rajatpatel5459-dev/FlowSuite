# FlowSuite Architecture

## Status and source

Planning document based on `PRD/FlowSuite-PRD.docx` v1.0 and approved Option A (§5.1). No application code is defined here. D-01–D-05 are **APPROVED implementation decisions**, recorded separately from PRD requirements. Remaining open details are listed in [REQUIREMENTS.md](./REQUIREMENTS.md#other-ambiguities-and-decisions-to-confirm).

## System overview

```text
Browser
  React + Vite + TypeScript UI
      | HTTPS / JSON REST; JWT access token
      v
  Node.js + Express.js + TypeScript API
      | Prisma queries constrained by authenticated organization
      +---------------------> PostgreSQL
      +---------------------> Redis (usage counters / rate limiting)
      +---------------------> Razorpay (subscription checkout / signed webhooks)
```

The SPA is a client of a stateless REST API. The API authenticates requests, derives user, organization and role from trusted server-side membership data, authorizes the operation, validates input, then performs organization-filtered database access. Redis supports usage counters and rate limiting; PostgreSQL remains the persistent source of application and plan configuration data. Razorpay is configured through backend-only environment secrets. (§5.1, §5.5–§5.6)

## Approved implementation decisions

These decisions resolve implementation details without changing PRD scope or priority. Detailed impact/test notes are in the [decision register](./REQUIREMENTS.md#decision-register--approved-implementation-decisions).

| Decision | Approved approach |
|---|---|
| D-01 tenant root | `Organization.id` is tenant root; no self-referencing Organization `organization_id`; all tenant-owned entities have `organization_id`; every query is organization-scoped and backend-authorized. |
| D-02 roles | Owner has full organization-level control. Admin/Manager retain FR-20 project create/update/archive; Manager creates and assigns tasks per FR-22; Member updates status only on own assigned tasks. Apply the final matrix in REQUIREMENTS consistently in frontend and backend/API. |
| D-03 invitations/email | Mailpit handles local development email; production password-reset and invitation email use authenticated Nodemailer SMTP. Seat usage is active memberships (Owner counted once) plus pending unexpired invitations; acceptance atomically converts the reservation; invitees receive Member by default. Expired invitations are invalid and no longer reserve seats. Exact expiry duration and resend/revocation behavior remain open. |
| D-04 auth/CSRF | 15-minute access JWT and 30-day refresh session; rotate refresh tokens and detect reuse; logout invalidates active refresh session; secure time-limited password-reset token. Refresh cookie is Secure/HttpOnly/SameSite=Strict; refresh tokens are never available to JS. Signed double-submit CSRF token and exact Origin allowlist checks protect refresh/logout and other cookie-authenticated mutations. |
| D-05 visibility | Owner/Admin/Manager may manage same-organization direct project assignments. A Member can view a project if directly assigned or assigned at least one task in it; can view only their assigned tasks and update only their status. Backend enforces visibility and organization scope. |

## Frontend

- React + Vite + TypeScript; Tailwind CSS; TanStack Query; React Hook Form; Recharts are the Option A technologies. (§5.1)
- Keep UI responsibilities to navigation, form/input handling, API requests, data presentation, and role-aware affordances. UI checks improve usability but never replace backend authorization. (§4.1, §8.1)
- Responsive screens planned: authentication, dashboard/usage, projects, tasks, customers, membership management, and billing; audit-log browsing is Should-have. Mapping and routes are in [API-PLAN.md](./API-PLAN.md) and [DEVELOPMENT-ROADMAP.md](./DEVELOPMENT-ROADMAP.md). (§3.1, §6, §10)
- Use API-backed pagination on list screens where the corresponding endpoints require it. (§8.2)

### Proposed pages and navigation

These are a navigation plan for the stated screens, not additional product features. Exact routes may change with implementation.

| Route/page | Navigation | Intended access | PRD mapping |
|---|---|---|---|
| `/login`, `/register`, password-reset flow | Public/auth screens | Unauthenticated | FR-01–FR-04; §10 Week 2 |
| `/dashboard` | Main workspace landing page | Owner/Admin; other landing behavior TBD | FR-50; §10 Week 2 |
| `/projects`, `/projects/:projectId` | Projects | Owner/Admin/Manager all org projects; Member if directly assigned or assigned a task within it | FR-20–FR-23; D-02/D-05 |
| `/tasks`, `/tasks/:taskId` | Tasks (or project detail) | Filtered by role and assignment | FR-22–FR-24 |
| `/customers`, `/customers/:customerId` | Customers | Owner/Admin/Manager manage organization records | FR-30; D-02 |
| `/members` | Organization/team settings | Owner/Admin invite; Owner role changes/removals | FR-10–FR-14 |
| `/billing` | Billing and plan | Owner | FR-40–FR-45 |
| `/audit-log` | Activity/audit (**Should**) | Owner/Admin | FR-51 |
| `/organization/settings` | Organization settings | Owner; exact content TBD | §4 |

Navigation entries must not be used as security controls; every route-backed operation is still authorized by the API. (§4.1, §8.1)

## Backend boundaries

1. **HTTP/API layer:** Express routes, authentication middleware, organization/membership resolution, role guards, CSRF/origin middleware for cookie-authenticated state-changing requests, input validation, and consistent error conversion. (§4.1, §8.1, §8.3; D-04)
2. **Business modules:** authentication/account recovery; organization/membership/invites; projects/tasks; customers; plans/entitlements/usage; Razorpay billing/webhooks; dashboard; audit log. Modules implement the functional requirements in §6 and FR-01–FR-51.
3. **Persistence layer:** Prisma and PostgreSQL. Tenant-owned reads and writes take the authenticated `organization_id` as a required scope; authorization must not rely on a caller-supplied tenant ID. (§5.6, §8.1)
4. **Cache/rate-limit/reset layer:** Redis for usage counters and rate limiting, with BullMQ available for the one simple usage-reset job specified in Option A. No other background queue/scheduled-worker scope is included. Cache failures and synchronization policy need an explicit design decision before implementation; do not make a cache the sole authority for plan configuration. (§3.2, §5.1, §5.5, §6.1 FR-06, §6.5 FR-42)
5. **Billing integration:** Razorpay subscription checkout and webhook processing; webhook authenticity is verified against the exact raw request body with HMAC-SHA256, with duplicate event IDs recorded for idempotency. (§6.5 FR-41; §8.3)
6. **API contract:** OpenAPI/Swagger or equivalent covers all implemented routes. (§8.5)

## Project Directory Structure

The structures below define the intended organization for incremental development across all four roadmap phases. They are target layouts, not a claim that every directory or module already exists. Add a directory when it contains real code; do not create empty feature folders or placeholder files.

### Frontend

```text
frontend/src/
├── app/
│   ├── App.tsx
│   ├── routes/
│   └── providers/
├── features/
│   ├── auth/
│   ├── organizations/
│   ├── invitations/
│   ├── projects/
│   ├── tasks/
│   ├── customers/
│   ├── billing/
│   ├── usage/
│   ├── audit/
│   └── dashboard/
├── components/
│   ├── ui/
│   └── common/
├── layouts/
├── hooks/
├── services/
│   └── api/
├── types/
├── utils/
├── assets/
├── styles/
└── main.tsx
```

Each feature owns the screens and feature-specific code it needs. For example, `features/projects/` may contain `pages/`, `components/`, `api.ts`, `types.ts`, and `hooks/`; create only the parts that are actually used. Put reusable visual primitives in `components/ui/`, and application-wide components such as navigation in `components/common/`. Keep route composition and app-level providers in `app/`. Shared hooks, types, API transport, and utilities belong at the top level only when multiple features use them. Global styles and design tokens go in `styles/`; feature-specific styles stay close to the feature.

### Backend

```text
backend/
├── src/
│   ├── config/
│   ├── middleware/
│   ├── modules/
│   │   ├── auth/
│   │   ├── organizations/
│   │   ├── memberships/
│   │   ├── invitations/
│   │   ├── projects/
│   │   ├── tasks/
│   │   ├── customers/
│   │   ├── billing/
│   │   ├── usage/
│   │   ├── audit/
│   │   └── dashboard/
│   ├── lib/
│   ├── utils/
│   ├── app.ts
│   └── server.ts
├── prisma/
│   ├── migrations/
│   ├── schema.prisma
│   └── seed.ts
└── tests/
    ├── unit/
    └── integration/
```

The module list is a roadmap of potential code boundaries, not a requirement to create every module now. A backend module may contain `routes.ts`, `services.ts` (or a narrowly scoped `service.ts`), `schemas.ts`/validators, and module-specific tests as needed. Routes handle HTTP concerns and delegate non-trivial business operations to services. Middleware is for behavior shared across routes, such as authentication, authorization, validation, CSRF/Origin checks, and error conversion. Keep environment parsing in `config/`, shared Prisma/client infrastructure in `lib/`, and small genuinely shared pure helpers in `utils/`. Avoid adding controllers, generic repositories, or other layers unless the actual code needs them.

Prisma schema, migrations, migration lock file, and seed scripts remain under `backend/prisma/`. A `tests/` tree is for unit and integration test organization; feature-focused tests may stay beside their module code if that is clearer for the current tool setup. Configure test discovery explicitly when changing test locations.

### Naming and tests

- React components and their files use PascalCase (for example `ProjectList.tsx` and `ProjectList`).
- Other TypeScript modules use camelCase and descriptive responsibilities (for example `useProjects.ts`, `projectsApi.ts`, `projectSchemas.ts`).
- React hooks start with `use`; API modules name their feature/resource and export request functions rather than embedding fetch logic in pages.
- Tests use the `.test.ts` or `.test.tsx` suffix and describe the unit or behavior tested.
- Unit tests cover an isolated function/component/service without requiring PostgreSQL or other external services.
- Integration tests cover HTTP routes, Prisma/PostgreSQL behavior, module interactions, and tenant/RBAC boundaries. They must use an explicitly isolated test database and must never reset a development database.
- Organize backend tests under `tests/unit/` and `tests/integration/` when the suite grows enough to benefit; keep colocated tests until a deliberate, tested move is useful.

### Gradual migration strategy

1. Keep the existing `main.tsx`, `App.tsx`, Express `app.ts`/`server.ts`, Prisma client, proxy paths, and working auth flow operating while the structure is introduced.
2. When adding routing or providers, move only the relevant app-level code and update its tests in the same change.
3. Extract auth UI/API code and backend auth routes/services incrementally, preserving endpoint paths and token/CSRF behavior. Avoid a wholesale rewrite.
4. Create each feature directory when its roadmap work begins. Keep shared components, hooks, middleware, and utilities shared only when a second real use case appears.
5. Move tests alongside their code or to `backend/tests/` in small batches; update test discovery and verify lint, tests, and builds after each batch.
6. Preserve the approved D-01–D-05 decisions, tenant scoping, and the Phase 1–4 scope/order. Folder organization does not authorize implementation of a later phase or alter the PRD/API plan.

### Cookie authentication and CSRF controls

The refresh token is issued only as a Secure, HttpOnly, SameSite=Strict cookie for HTTPS deployments; Secure may be disabled only for local HTTP development. Frontend JavaScript must never read or receive the refresh token. Keep the access JWT in memory and send it as a bearer credential.

On login, issue a separate signed CSRF token in a Secure, SameSite=Strict cookie readable by the SPA; the SPA echoes it in `X-CSRF-Token`. Validate the token's HMAC signature and exact cookie/header match. Refresh may rotate/reissue this CSRF token; logout clears both cookies. The CSRF value is not an authentication credential.

For refresh/logout and any state-changing endpoint that authenticates using cookies, middleware must:

1. Require an `Origin` exactly matching the configured trusted web-origin allowlist; reject missing, malformed, or untrusted origins.
2. Require the SPA-provided `X-CSRF-Token` value to exactly match the separate CSRF cookie.
3. Validate the CSRF token's HMAC signature using an environment-provided secret; reject missing, malformed, mismatched, or invalid tokens.

Set the CSRF cookie so the SPA can read it and echo it in the request header; it is not an authentication credential. Do not apply cookie-CSRF exemptions based only on SameSite. Routes authenticated exclusively through a bearer Authorization header do not rely on ambient cookies. (D-04; FR-02–FR-04, §8.1)

The Phase 1 authentication module implements registration, login, refresh rotation/reuse detection, logout, account recovery, and `GET /auth/me`. Password-reset tokens are stored as SHA-256 digests, expire after one hour, are single-use, and are invalidated with other outstanding reset tokens when a reset succeeds. Registration creates the user, organization, Owner membership, Free subscription, and initial refresh session in one transaction. Email addresses are trimmed/lowercased in application code; a migration guards against existing normalized collisions before installing the database uniqueness rule.

The browser-facing frontend calls `/api/v1/auth`; the Vite and Nginx proxies strip `/api` before forwarding to the Express `/v1/auth` mount. Configure `WEB_ORIGIN` as an exact comma-separated origin allowlist and supply separate `JWT_SECRET` and `CSRF_SECRET` values of at least 32 bytes. Local Docker Compose runs a Mailpit sink with its ports bound to loopback; the mailer rejects non-local SMTP hosts. The reset token in the URL is protected from referrer propagation by a `no-referrer` policy.

## Authorization and tenant isolation

For each protected request, establish identity, resolve the resource organization, confirm the user is a member, and check the role permission before access or mutation. `Organization.id` is the tenant root; child tenant data carries `organization_id`. Queries constrain by the authenticated organization at the database layer. Member visibility is restricted to directly assigned projects or projects containing at least one task assigned to the Member, and to the Member's assigned tasks only. Owner/Admin/Manager may manage same-organization direct project assignments; exact UX/workflow details remain open. (§4.1, §5.6, §6.3 FR-23, §5.7, §8.1; D-01/D-05)

No client-provided organization identifier may widen access. Cross-tenant IDs must not permit reading, modifying, or deleting another tenant's resources. Integration and acceptance tests must exercise cross-tenant read, edit, and delete attempts through the UI and direct API wherever those operations exist. (§8.4, §9)

The PRD's §5.6 listing of `organizations` among tables with `organization_id` was ambiguous because Organization is the tenant root. Approved D-01 resolves the implementation convention: `Organization.id` is the root, with no self-reference. The original PRD wording remains unchanged.

## Plans, limits, and entitlements

- Store plans, prices, limits, and feature flags as database configuration; the PRD's values are initial configuration, not hard-coded business logic. (§7)
- Business modules request named entitlements/limit checks; they do not branch on plan names. (§7.1)
- Enforce seat limits on membership admission, project limits on project creation, and API request limits on API usage. Give a clear actionable rejection for the specific over-limit action. Exact counting and reset semantics remain open. (FR-42–FR-43, §7)
- D-03 requires counting active memberships (including Owner once) plus pending, unexpired invitations as seats, with transactional reservation conversion at acceptance.
- Apply a new subscription/plan state only after the Razorpay webhook is successfully verified and processed. (§6.5 FR-41, §9)

## Error handling and observability scope

Return a consistent JSON error containing code, message, and HTTP status; user-facing responses must not reveal raw stack traces. Surface database and Razorpay errors as readable failures. (§8.3) Advanced observability is out of scope (§3.2).

## Testing and quality gates

Unit-test auth, plan-limit and role-permission logic; integration-test cross-tenant access; meet 70% backend business-logic statement coverage. Use existing project tooling once established. CI runs lint, tests, and build on every push. (§5.4, §8.4, §9)

Decision-specific test plans cover root/child tenant keys, table-driven RBAC (including FR-20), invitation seat boundaries and token validation, JWT rotation/reuse/logout/reset, CSRF token/header/cookie validation and Origin rejection, and assignment-based project/task visibility. These test expectations follow approved decisions; unresolved details remain gated before implementation of affected features.

## Containerization and deployment

Docker Compose runs Web, API, PostgreSQL, and Redis locally with one command. Secrets/configuration are environment-provided. CI uses GitHub Actions. Deploy one instance to a single cloud host (Render, Railway, Fly.io, or self-managed VM); verify it against Section 9. Multi-region and horizontal autoscaling are out of scope. (§5.4, §8.1, §9–§11, §3.2)
