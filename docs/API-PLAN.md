# FlowSuite API Plan

## Status

REST endpoint inventory for the requirements in `PRD/FlowSuite-PRD.docx`. Phase 1–3 endpoints are implemented in Express. Protected workspace routes require JWT authentication, derive organization from verified membership, validate input, and enforce backend RBAC. Public invitation endpoints instead derive organization scope from the invitation token (§4.1, §8.1); Stripe webhooks require verified signatures.

The backend routes are mounted at `/v1`; the frontend proxy exposes these to browser requests under `/api/v1`. The complete OpenAPI 3.1 contract for implemented routes is in [openapi.yaml](./openapi.yaml). It records request and response schemas, status codes, authentication, authorization, validation, and tenant-scoping behavior as verified against the backend implementation. This file remains an endpoint inventory and planning reference; the OpenAPI document is the API contract (§8.3, §8.5).

**Approved decisions:** D-01–D-05 in [REQUIREMENTS.md](./REQUIREMENTS.md#decision-register--approved-implementation-decisions) are final implementation decisions. This inventory reflects them. Planned, unimplemented endpoints and open product decisions below are not represented as working APIs.

## Authentication and account

| Method | Path | Access | Purpose | Requirement |
|---|---|---|---|---|
| POST | `/auth/register` | Public | Register and create organization, Owner membership, Free plan association | FR-01, FR-05, FR-40 |
| POST | `/auth/login` | Public | Authenticate and issue access/refresh credentials | FR-02; optionally FR-06 |
| POST | `/auth/refresh` | Refresh cookie + valid CSRF token and trusted Origin | Rotate refresh session and issue renewed access JWT | FR-03; D-04 |
| POST | `/auth/logout` | Active refresh cookie + valid CSRF token and trusted Origin | Invalidate active refresh session | §3.1, §10 Week 1; D-04 |
| POST | `/auth/password-reset/request` | Public | Request reset flow | FR-04 |
| POST | `/auth/password-reset/confirm` | Reset token | Set new password with time-limited token | FR-04 |
| GET | `/auth/me` | Bearer access JWT | Return the active account and organization membership | FR-02 |
| GET | `/health` | Public | Health check | §8.1 |

The Phase 1 implementation also accepts `/auth/forgot-password` and `/auth/reset-password` as compatibility aliases for the canonical reset routes.

### Approved token lifecycle and CSRF policy (D-04)

- Login issues a 15-minute signed access JWT and a 30-day absolute-lifetime refresh credential/session.
- Store refresh-token hashes server-side; rotate on successful refresh; detect reuse of a rotated token and revoke the refresh session family.
- Logout invalidates the active refresh session. Existing access JWTs remain valid only until their 15-minute expiry.
- Password reset uses a cryptographically random, hashed, single-use token with a one-hour lifetime; successful reset consumes outstanding reset tokens and revokes refresh sessions.
- Store refresh token only in a Secure, HttpOnly, SameSite=Strict cookie in HTTPS deployments (Secure may be disabled only for local HTTP development). Never expose it to frontend JavaScript; keep access JWT in memory.
- On login, set a separate signed CSRF token in a Secure, SameSite=Strict cookie readable by the SPA; the SPA sends its value in `X-CSRF-Token`. Refresh may rotate/reissue the CSRF token; logout clears refresh and CSRF cookies.
- CSRF middleware validates the token's HMAC signature and exact equality with the CSRF cookie. Require an exact allowed `Origin`; reject missing/untrusted Origin and missing/invalid/mismatched CSRF tokens. Apply to `/auth/refresh`, `/auth/logout`, and every state-changing route authenticated by cookies. Bearer-JWT-only routes do not rely on ambient cookies. Keep CSRF signing secret in environment configuration.
- Development invite/reset email is delivered only to local Mailpit; no external production provider is integrated.
- `WEB_ORIGIN` is a comma-separated allowlist of exact browser origins (no paths); `JWT_SECRET` and `CSRF_SECRET` must each contain at least 32 bytes. Compose passes these values to the backend without putting secret defaults in the project configuration.
- Registration trims and lowercases email addresses. A new migration normalizes existing values after checking for collisions and adds a case-insensitive trimmed unique index; it must be applied before auth is used with the development database.

The PRD requires relative lifetimes, refresh, logout, and a time-limited reset token. D-04 supplies approved implementation details; the one-hour reset-token lifetime was selected for the Phase 1 auth contract. Deployment Origin allowlist values remain environment-specific. (§3.1, FR-02–FR-04, §8.1; D-04)

## Organization, membership, invitations

| Method | Path | Access | Purpose | Requirement |
|---|---|---|---|---|
| GET | `/organization` | Member of current org | Read current organization profile | §4, §5.7 |
| PATCH | `/organization` | Owner | Update organization name; no other settings fields are supported | §4; Phase 2 scope resolution |
| DELETE (proposed only) | `/organization` | Owner-only permission stated in §4; endpoint is not a confirmed functional requirement | Workflow and data-retention behavior unresolved; do not implement until confirmed | §4 |
| GET | `/organization/members` | Owner/Admin | Paginated membership list with account name/email and role | §4, FR-10, FR-12 |
| GET | `/organization/assignable-members` | Owner/Admin/Manager | List active same-organization member IDs, names, and roles for project/task assignment | FR-22–FR-24; assignment UX support |
| POST | `/organization/invitations` | Owner/Admin | Invite by email with an assigned role; accepts only `email` and `role` | FR-10 |
| POST | `/invitations/resolve` | Public, invitation token in JSON body | Resolve invitation email, organization, assigned role, and expiry without placing the token in a request URL | FR-11 |
| POST | `/invitations/accept` | Public, invitation token verified | New invitee creates an account; existing account with no membership proves password; both join with the role stored on the invitation. Existing organization membership is rejected. | FR-11, FR-13 |
| PATCH | `/organization/members/{membershipId}` | Owner | Change member role, including promoting an existing member to Owner | FR-12, FR-14 |
| DELETE | `/organization/members/{membershipId}` | Owner | Remove member | FR-12, FR-14 |

**Phase 2 invitation behavior:** use Mailpit only in local development; expiry is seven days; duplicate pending invitations are rejected; resend/revocation is not implemented. Count active memberships (including Owner once) and pending unexpired invitations toward the configured seat cap. Acceptance verifies the token hash, checks current plan capacity, and atomically converts the reservation into an active membership with the invitation's stored role. An account with no membership may accept after password verification; an account already belonging to an organization is rejected, preserving FR-13. Tokens are never returned by authenticated invitation-create responses or logged. Invitation URLs carry the token in a URL fragment; the SPA sends it in a JSON body, not a request URL. Public acceptance does not rely on ambient cookie authentication. Invitation seat operations are serialized with a PostgreSQL transaction advisory lock.

**Approved invitation role assignment (Plan B):** the authenticated Owner may assign `ADMIN`, `MANAGER`, or `MEMBER`; the authenticated Admin may assign `MANAGER` or `MEMBER`. Manager and Member cannot invite, and no invitation can assign `OWNER`. The frontend defaults the role selection to `MEMBER`. The create API validates both fields, rejects unsupported request fields, resolves inviter and organization only from authenticated active membership, and rechecks the inviter's current role inside the transaction. Existing invitations without a role retain the `MEMBER` default. Acceptance assigns the stored invitation role; existing membership role changes remain Owner-only.

**Multiple Owners:** multiple active `OWNER` memberships are allowed; the database does not impose a one-Owner constraint. The role-change endpoint remains Owner-only and organization-scoped. It supports promoting an existing Admin, Manager, or Member to Owner. The existing last-Owner guard remains: demotion or removal of the last active Owner returns `409 LAST_OWNER`; with another active Owner remaining, demotion or removal of an Owner remains allowed. Owner transfer is not a separate workflow.

## Projects, tasks, customers

| Method | Path | Access | Purpose | Requirement |
|---|---|---|---|---|
| GET | `/projects` | Owner/Admin/Manager all organization projects; Member direct assignments or projects with at least one task assigned to them | Paginated organization project list | FR-23, D-02/D-05, §8.2 |
| POST | `/projects` | Owner/Admin/Manager | Create project after entitlement/limit check | FR-20–FR-21, D-02, FR-42–FR-43 |
| GET | `/projects/{projectId}` | Organization member; role/assignment filtered | Read one authorized project | FR-23 |
| PATCH | `/projects/{projectId}` | Owner/Admin/Manager | Update project | FR-20, D-02 |
| POST | `/projects/{projectId}/archive` | Owner/Admin/Manager | Archive project | FR-20, D-02 |
| PUT | `/projects/{projectId}/members` | Owner/Admin/Manager; organization-scoped | Add/remove direct project assignments, which contribute to Member project visibility | §5.7, FR-23; D-05 |
| GET | `/projects/{projectId}/tasks` | Owner/Admin/Manager all project tasks; Member only tasks assigned to them, and only if authorized to view the project | Paginated task list within authorized project | FR-22–FR-24, D-02/D-05, §8.2 |
| POST | `/projects/{projectId}/tasks` | Owner or Manager; Manager permission is explicit in FR-22 | Create task and assign organization member in same org | FR-22, D-02 |
| GET | `/tasks` | Owner/Admin/Manager all-org; Member assigned tasks only | Paginated task list | §4, FR-23, D-02/D-05 |
| GET | `/tasks/{taskId}` | Authorized member | Read task subject to assignment/role | FR-23 |
| PATCH | `/tasks/{taskId}` | Owner/Admin/Manager manage organization tasks; Member may update status only on own assigned task | Update task, enforce field/role rules | §4, FR-22, FR-24, D-02 |
| DELETE (pending confirmation) | `/tasks/{taskId}` | TBD; role and delete semantics require confirmation | Not a confirmed functional requirement; §10 Week 2 says task CRUD, but deletion is absent from FR-22–FR-24. Do not implement unless separately confirmed. | §10 Week 2; FR-22–FR-24 |
| GET | `/customers` | Owner/Admin/Manager | Paginated organization customer list | FR-30, §8.2; D-02 |
| POST | `/customers` | Owner/Admin/Manager | Create customer | FR-30; D-02 |
| GET | `/customers/{customerId}` | Owner/Admin/Manager | Read customer | FR-30; D-02 |
| PATCH | `/customers/{customerId}` | Owner/Admin/Manager | Edit customer name, email, or phone; customer-project links are not implemented | FR-30–FR-31; D-02 |
| POST | `/customers/{customerId}/archive` | Owner/Admin/Manager | Archive customer | FR-30; D-02 |
| GET | `/dashboard` | Authenticated organization member; role-scoped activity and metrics | Current project/task/customer statistics, accessible project summary, and recent audit-derived activity; does not expose Phase 3 billing/usage APIs | §4, FR-23–FR-24 |

The approved D-02 matrix governs role permissions and the approved D-05 rule governs Member visibility and Owner/Admin/Manager authority to manage direct project assignments. Direct assignment replacement is atomic. Active projects count toward the configured project limit; archiving frees capacity and restoring an archived project rechecks the limit. Task fields currently include title, description, status, assignee, and due date. No task DELETE, priority field, or customer-project relation is implemented.

**Approved visibility (D-02/D-05):** Owner/Admin/Manager read organization projects and tasks. A Member reads only tasks assigned to them, and may read a project if directly assigned or assigned at least one task in that project. Member task updates are limited to status on their own assigned tasks. All results are backend-authorized and organization-scoped.

## Plan, billing, usage

| Method | Path | Access | Purpose | Requirement |
|---|---|---|---|---|
| GET | `/billing/plans` | Authenticated | Read available plan configuration | §7, FR-40 |
| GET | `/billing/subscription` | Owner | View current subscription | FR-40–FR-44 |
| GET | `/billing/usage` | Owner/Admin | Current effective plan and seat/project/API usage and limits | FR-42, FR-50 |
| POST | `/billing/plan-changes` | Owner | Start checkout, request immediate upgrade, or schedule downgrade through Stripe test mode | FR-40–FR-43 |
| POST | `/billing/cancel` | Owner | Schedule end-of-period cancellation | §7.2 |
| DELETE | `/billing/cancellation` | Owner | Reverse a scheduled cancellation | §7.2 |
| POST | `/billing/webhooks/stripe` | Stripe signature verified, no ordinary JWT | Process signed Stripe events, apply subscription state/limits, and audit plan changes | FR-14, FR-41; exception to §8.1 to confirm |
| GET | `/billing/invoices` | Owner | Read billing history | FR-45 (Should) |
| GET | `/analytics/summary` | Authenticated; `ADVANCED_ANALYTICS` entitlement required | Advanced analytics summary | §7.1 |
| GET | `/audit-logs` | Owner/Admin | Organization-scoped audit history with event, target, actor, and date filters plus pagination | FR-51 (Should) |

## Cross-cutting API rules

- Every write endpoint validates input; use structured, user-readable errors and never return raw stack traces. (§8.1, §8.3)
- Project, task, customer, membership, and invitation list screens use bounded server-side pagination (page/pageSize, records total) and retain organization scoping and deterministic server ordering. Projects support q/status filters; tasks support q/status/project filters; customers support q/archive filters. Page sizes are capped at 100 and page numbers at 10000. (§8.2)
- Stripe invoice history uses Stripe cursor pagination (`startingAfter`/`hasMore`); Stripe does not expose a total record count on this list operation.
- All tenant lookups must use server-resolved organization scope; apply the approved D-02 role matrix and D-05 assignment visibility filters. (§4.1, §5.6)
- Enforce monthly API request limits for authenticated `/v1` API traffic; health checks, auth endpoints, Stripe webhooks, and rejected over-limit requests are not counted. Counters use UTC calendar months. (FR-42)
- Scope each resource query by the server-derived organization. A caller-supplied organization ID cannot grant access. (§4.1, §5.6, §8.1)
- OpenAPI/Swagger (or equivalent) must document each implemented endpoint and match implementation. (§8.5, §9)

## API-level ambiguities

See remaining open items in [REQUIREMENTS.md](./REQUIREMENTS.md#other-ambiguities-and-decisions-to-confirm). Open scope includes organization deletion, task deletion, priority, customer-project links, and performance acceptance profile. Billing, usage, and audit-log filtering/pagination are implemented. Approved D-01–D-05 are final and not reopened by these details.
