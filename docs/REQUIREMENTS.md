# FlowSuite Requirements

> Implementation update (30 November 2026): the original PRD names Stripe for FR-41/FR-45. The current payment integration is Razorpay Subscriptions per the later project request; provider-specific acceptance must be performed against Razorpay sandbox before production billing.

## Source and scope

Source of truth: `PRD/FlowSuite-PRD.docx`, version 1.0, status Approved for Assignment. This document analyzes the approved Option A implementation only. It is a planning document, not authorization to begin implementation.

Priority labels below retain the PRD meaning: **Must** is a required deliverable; **Should** is desirable but not part of the Must acceptance baseline. Every requirement is referenced by its PRD section or functional requirement ID.

## In-scope features

| Feature | Priority | PRD mapping |
|---|---|---|
| Email/password registration and login, hashed passwords, access and refresh JWTs, logout, password reset | Must | §3.1, §6.1 FR-01–FR-05 |
| Failed-login rate limiting | Should | §6.1 FR-06 |
| Registration creates an organization and Owner membership; a user can belong to at most one organization | Must | §6.1 FR-05; §6.2 FR-13 |
| Organization invites, invite acceptance for a new account, Owner role changes/removals, membership audit entries | Must | §6.2 FR-10–FR-14 |
| Organization-scoped projects, tasks, assignment, archive, and Member task-status updates | Must | §6.3 FR-20–FR-24 |
| Task CRUD is named in the Week 2 plan; delete semantics and authorized role are not specified by the FRs | Week 2 plan item; details unresolved | §10 Week 2; §4, §6.3 |
| Organization-scoped customer records, including optional project associations | Must for create/edit/archive; Should for project associations | §6.4 FR-30–FR-31 |
| Configurable Free, Starter, and Professional plan records; plan entitlements; seat, project, and API-request limit enforcement | Must | §6.5 FR-40, FR-42–FR-43; §7, §7.1 |
| Stripe test-mode checkout and webhook plan changes | Must | §6.5 FR-41 |
| Past-due status and grace period | Should | §6.5 FR-44; §7.2 |
| Stripe test-mode invoice history | Should | §6.5 FR-45 |
| Usage dashboard (plan, seats, projects) for Owner/Admin | Must | §6.6 FR-50 |
| Paginated, filterable organization audit log for Owner/Admin | Should | §6.6 FR-51 |
| Owner-managed organization settings; §4 reserves organization deletion to Owner, but any DELETE endpoint is only proposed and its workflow/data-retention behavior is unresolved | Role definition; deletion endpoint not a separate FR | §4 |
| Responsive React UI for implemented flows; API docs; local Docker Compose; deployment path | Must | §3.1, §3.3, §5.1, §5.4, §8.5, §9, §11 |

### Plan configuration values

These are initial configuration data, not hard-coded business-logic limits. Preserve the PRD values in the plan records. (§7)

| Plan | Monthly price | Seats | Projects | API requests/month | Advanced Analytics entitlement |
|---|---:|---:|---:|---:|---|
| Free | ₹0 | 3 | 2 | 1,000 | No |
| Starter | ₹499 | 10 | 20 | 10,000 | No |
| Professional | ₹999 | 50 | Unlimited | 100,000 | Yes |

### Subscription lifecycle vocabulary

The PRD defines `TRIALING` (optional evaluation), `ACTIVE` (current), `PAST_DUE` (failed payment with grace period), `CANCELLED` (access through paid period), and `EXPIRED` (restricted to Free limits). FR-44 makes the Past Due/grace behavior **Should**. The PRD does not define a cancellation workflow or require a trial feature; see ambiguities. (§7.2, FR-44)

## User roles and permissions matrix

The backend is authoritative for every permission. UI visibility is only a usability aid. **PRD requirement** records express requirements stated in §4 and FRs. **Approved implementation decision** records D-01–D-05, approved separately from the original PRD requirements. (§4.1, §8.1)

| Action/resource | Owner | Admin | Manager | Member | PRD mapping / status |
|---|---|---|---|---|---|
| Organization settings | Full control; exact settings fields unspecified | No authority specified | No authority specified | No authority specified | PRD §4; settings scope remains unspecified |
| Delete organization | Only role permitted | No | No | No | PRD §4; endpoint/workflow not a confirmed FR |
| Subscription/billing | Manage | Cannot manage | No authority specified | No authority specified | PRD §4; FR-40–FR-45 |
| Invite members | Yes | Yes | No authority specified | No authority specified | PRD FR-10 |
| Change roles/remove members | Yes | No | No | No | PRD FR-12 |
| Create/update/archive projects | Yes | Yes | Yes | No | D-02 finalizes Owner full organization-level control and preserves FR-20 Admin/Manager permissions |
| View projects | All in organization | All in organization | All in organization | If directly assigned to project or assigned to at least one task in it | FR-23; D-05 specifies Member visibility |
| Create tasks / assign tasks | Yes, within organization | No; task creation/assignment remains Manager's FR-22 permission | Yes: create tasks and assign to any org member | No | D-02; FR-22 |
| View tasks | All in organization | All in organization | All in organization | Only assigned tasks | D-02/D-05; all queries remain organization-scoped |
| Update task fields/status | Within organization | Manage tasks within organization, except creation/assignment | Manage tasks within organization, including creation/assignment | Status only on own assigned task | Member status rule is FR-24; other role scope follows approved D-02 |
| Delete tasks | Not authorized pending confirmation | Not authorized pending confirmation | Not authorized pending confirmation | No | No FR defines task deletion; §10 Week 2 says CRUD. Approval required |
| Manage customer records | Yes, within organization | Create/edit/archive | Create/edit/archive | No management permission | FR-30; D-02 Owner full-control decision |
| Usage dashboard | Yes | Yes | No | No | PRD FR-50 |
| General analytics/activity | Not defined | Analytics named in §4, detail not defined | Team activity/progress named in §4, detail not defined | Own activity named in §4, detail not defined | Do not implement beyond specified FRs without approval |
| View audit log | Yes | Yes | No | No | PRD FR-51 (Should) |
| Cross-organization access | Never; all resources remain tenant-isolated | Never | Never | Never | §4.1, §5.6, §8.1 |

The approved D-02 matrix is an implementation decision, not a new PRD requirement. FR-20 remains guaranteed for Admin and Manager. Role-level analytics/activity phrases are not expanded into product features; FR-50's usage dashboard remains Must and FR-51's audit log remains Should. (§4, FR-20–FR-24, FR-50–FR-51)

**Multiple Owners:** an organization may have multiple Owner memberships. Only an existing Owner may change a member's role, including promoting an Admin, Manager, or Member to Owner. Invitations cannot assign Owner. Each user remains limited to one organization, and only the four defined membership roles are supported. Preserve the existing safeguard: an Owner cannot demote or remove the last active Owner; when another active Owner remains, an Owner may demote or remove another Owner. This does not add an Owner transfer workflow.

### Approved invitation role assignment (Plan B)

- Owner may invite users as Admin, Manager, or Member.
- Admin may invite users as Manager or Member only.
- Manager and Member cannot create invitations.
- No invitation may assign Owner. Existing membership role changes remain Owner-only.
- The invitation form defaults to Member. The assigned role is stored with the invitation and applied when the invitee accepts; a missing role on a legacy invitation is treated as Member.
- The backend derives the inviter and organization from authenticated active membership, checks the inviter's permission in the invitation transaction, rejects unsupported fields, and keeps acceptance within the invited organization and FR-13's one-organization account policy.

## Decision register — approved implementation decisions

The user has approved D-01–D-05. These decisions resolve implementation details not fully specified by the PRD; they are recorded separately and do not alter original PRD priorities or expand product scope. Remaining unresolved details are listed separately below and in the ambiguity section.

| ID / decision | PRD requirement (source of truth) | Approved implementation decision and reasoning | Affected database entities | Affected APIs | Permission impact | Planned tests | Approval status |
|---|---|---|---|---|---|---|---|
| D-01 Organization tenant root | §5.6 requires tenant isolation and names organizations among scoped tables; §5.7 defines Organization as tenant. | **Approved:** `Organization.id` is the tenant-root identifier; Organization has no self-referencing `organization_id`; every tenant-owned entity has `organization_id`. Scope database queries by authenticated organization and authorize on the backend. The explicit root interpretation resolves the §5.6 wording ambiguity without changing PRD behavior. | Organization root; tenant-owned Membership, Invitation, Project, ProjectAssignment, Task, Customer, Subscription, UsageCounter, AuditLog carry `organization_id`; User and Plan are not tenant-owned. | All tenant APIs derive scope from authenticated membership; caller-supplied org IDs never widen access. | No cross-org reads or writes, for any role. | Schema/constraint review; tenant-scoped query and cross-org read/write tests. | **APPROVED** |
| D-02 Final role matrix / FR-20 | §4 and FR-20–FR-24, FR-30; Owner full organization-level control. | **Approved:** Owner has full organization-level control; Admin and Manager retain FR-20 project create/update/archive. Manager creates and assigns tasks per FR-22. Owner/Admin/Manager manage organization tasks within the matrix; Member can update only status of an assigned task. Role matrix above is final; no task deletion is implied. | Membership.role; organization-scoped Project, Task, Customer; Task.assignee; ProjectAssignment. | Project/customer/task routes enforce the matrix; no task DELETE until separately confirmed. | Backend and API are authoritative; frontend affordances follow the same matrix. | Table-driven role/action tests; verify FR-20 Admin/Manager rights; test Member assigned-task status restriction and tenant boundaries. | **APPROVED** |
| D-03 Invitations, email delivery, seat accounting | FR-10–FR-13, FR-42–FR-43; §3.2 excludes an external email/SMS provider in the original PRD. | **Updated by user request (2026-11-30):** Mailpit is development-only; production password-reset and invitation email use authenticated Nodemailer SMTP. Seat usage counts active memberships (including Owner once) plus pending, unexpired invitations. Acceptance consumes the reservation atomically and must satisfy FR-11/FR-13. The invitation form defaults to Member; Plan B permits Owner to invite Admin/Manager/Member and Admin to invite Manager/Member. Manager/Member cannot invite, and no invitation may assign Owner. Existing legacy invitations default to Member. Expired invitations are invalid and do not reserve seats. Exact expiry duration and resend/revocation policy are not specified and remain open. | Organization-scoped Invitation with token hash, assigned role, status and expiry; User; Membership; configured Plan/seat limit. | Invite/create and accept routes; resend/revoke routes remain undecided pending lifecycle policy; public acceptance exception under §8.1 remains open. | Apply the Plan B role policy; enforce intended-invitee and at-most-one-org rules. | Seat-cap concurrency and conversion tests; valid/expired/replayed token tests; test each Plan B role boundary and ensure acceptance uses the stored role; test local Mailpit and production SMTP delivery. | **UPDATED** |
| D-04 JWT/refresh/logout/password reset and CSRF | FR-01–FR-04; §8.1. | **Approved:** access JWT 15 minutes; refresh session 30 days; rotate refresh token and detect reuse; logout revokes active refresh session; password reset uses secure time-limited token. Store refresh token only in Secure, HttpOnly cookie; access JWT stays in frontend memory. Use Secure and SameSite=Strict cookie attributes in HTTPS deployments (Secure may be disabled only for local HTTP development). For CSRF, use a signed double-submit token: a separate Secure, SameSite CSRF cookie readable by the SPA must match the `X-CSRF-Token` header and validate under an HMAC secret. Require exact allowed `Origin` on cookie-authenticated state-changing requests; reject missing/untrusted origins and invalid/missing/mismatched CSRF tokens. Apply shared CSRF middleware to refresh, logout, and any other state-changing route relying on cookies; bearer-JWT-only routes do not rely on ambient cookies. Never expose refresh tokens to JavaScript. | User; RefreshSession with token hash, expiry, rotation/reuse/revocation metadata; PasswordResetToken hash/expiry/use; environment CSRF signing secret (no token DB entity required). | Login sets refresh and CSRF cookies; refresh may rotate/reissue them; logout clears them; middleware protects cookie-authenticated mutations; reset request/confirm. | Refresh and cookie-authenticated mutations require origin and CSRF validation; invalid/reused refresh credentials are rejected. | Lifetime/rotation/reuse/logout/reset tests; cookie flags and no-JS-refresh-token exposure checks; valid/invalid CSRF, origin, and middleware coverage tests. | **APPROVED** |
| D-05 Project/task visibility and assignment | §5.7; FR-22–FR-24. | **Approved:** project assignment is separate from task assignment. Owner, Admin, and Manager may manage direct project assignments. A Member can view a project when directly assigned or assigned at least one task in it; a Member can view only tasks assigned to them and update only their status. Owner/Admin/Manager visibility and actions follow D-02. Backend authorization and organization scoping apply to every query. | Organization-scoped ProjectAssignment (Project–Membership); Task assignee relation and organization-scoped Project/Task. | Owner/Admin/Manager assignment operation per API plan; project/task list/detail filter by direct assignment or assigned-task relation for Members. | Owner/Admin/Manager may add/remove same-org direct project assignments; Manager task assignment follows FR-22; Member cannot change assignment and can update own task status only. | Test assignment-operation RBAC, direct assignment, task-derived project visibility, unassigned resources, status-only update, cross-org IDs/assignments, and pagination scoping. | **APPROVED** |

### Phase 1 approval gate

**D-01–D-05 are approved.** Phase 1 may proceed only after the user separately authorizes starting it. These implementation decisions do not change PRD requirement priorities or authorize scope beyond the documented requirements.

## Out-of-scope features

Do not implement these unless a mentor explicitly changes scope:

| Excluded feature | PRD mapping |
|---|---|
| Super Admin console or cross-organization analytics | §3.2 |
| Live payment processing or production payment credentials | §3.2, §6.5 FR-41 |
| OAuth social login | §3.2, §5.1 |
| WebSocket real-time collaboration; Socket.IO only if requested as an optional stretch goal | §3.2, §5.1 |
| Background queues/scheduled workers other than the stated simple usage-reset job | §3.2, §5.1 |
| Email/SMS notification delivery; an in-app notification list is mentioned as an allowed future item, not a required in-scope feature | §3.2 |
| Multi-region deployment, horizontal autoscaling, advanced observability | §3.2 |
| Mobile applications | §3.2 |
| File attachments and S3/Cloudinary storage, unless added as a stretch goal | §5.1 |
| Any other full-product roadmap modules not included in §3.1 and §6 | §3 |

## Functional requirements and priority

| ID | Requirement | Priority | PRD mapping |
|---|---|---|---|
| FR-01 | Register with name, email, password; hash password with bcrypt before storage. | Must | §6.1 |
| FR-02 | Login issues short-lived access JWT and longer-lived refresh token. | Must | §6.1 |
| FR-03 | Renew an expired access token using refresh token without re-login. | Must | §6.1 |
| FR-04 | Request password reset and set a new password with a time-limited token. | Must | §6.1 |
| FR-05 | Registration automatically creates organization with registering user as Owner. | Must | §6.1 |
| FR-06 | Rate-limit repeated failed login attempts per account. | Should | §6.1 |
| FR-10 | Owner or Admin invites a member by email with a permitted membership role. | Must | §6.2 |
| FR-11 | Invited person without an account accepts invite and creates an account in inviting organization. | Must | §6.2 |
| FR-12 | Owner changes a member's role or removes the member. | Must | §6.2 |
| FR-13 | A user belongs to only one organization for this project. | Must | §6.2 |
| FR-14 | Every membership and role change records actor, target, timestamp in audit log. | Must | §6.2 |
| FR-20 | Admin/Manager create, update, archive organization projects. | Must | §6.3 |
| FR-21 | Project creation is blocked when active plan project limit is reached. | Must | §6.3 |
| FR-22 | Manager creates project tasks and assigns them to any organization member. | Must | §6.3 |
| FR-23 | Member sees only assigned projects/tasks; Admin/Manager see all projects in organization. | Must | §6.3 |
| FR-24 | Member updates status of a task assigned to them. | Must | §6.3 |
| FR-30 | Admin/Manager create, edit, archive organization customer records. | Must | §6.4 |
| FR-31 | Customer can optionally link to one or more projects. | Should | §6.4 |
| FR-40 | New organization starts Free; Owner can upgrade. | Must | §6.5 |
| FR-41 | Plan upgrade/downgrade uses Stripe test-mode checkout and webhook flow. | Must | §6.5 |
| FR-42 | Enforce seat, project, API-request limits from active plan. | Must | §6.5 |
| FR-43 | Block a specific over-limit action with clear, actionable error. | Must | §6.5 |
| FR-44 | Failed/expired subscription payment moves organization to Past Due with defined grace period before restriction. | Should | §6.5 |
| FR-45 | Owner can view past Stripe test-mode invoices. | Should | §6.5 |
| FR-50 | Owner/Admin dashboard shows plan, seats used/limit, projects used/limit. | Must | §6.6 |
| FR-51 | Owner/Admin can view paginated, filterable organization audit log. | Should | §6.6 |

## Non-functional requirements and acceptance

| Requirement | Priority | PRD mapping |
|---|---|---|
| Passwords are never stored/logged in plaintext. | Must | §8.1 |
| Every API endpoint except authentication and public health check requires valid JWT. | Must, subject to webhook/invite clarification | §8.1 |
| Every tenant-scoped database query is filtered by authenticated `organization_id`. | Must | §5.6, §8.1 |
| Server-side RBAC, not UI-only controls. | Must | §4.1, §8.1 |
| Validate every write endpoint; prevent malformed input and injection. | Must | §8.1 |
| Secrets are environment-provided and not committed. | Must | §8.1 |
| Project/task/customer lists support pagination. | Must | §8.2 |
| Common list/dashboard queries respond within 500 ms under local test load. | Must | §8.2 |
| Consistent JSON errors with code, message, HTTP status; no raw stack traces to users. | Must | §8.3 |
| Unit tests for authentication, plan-limit enforcement, and role permissions; tenant isolation integration test; at least 70% backend business-logic statement coverage. | Must | §8.4 |
| All implemented APIs documented; README and 1–2 page architecture note. | Must | §8.5 |
| Full UI/API tenant isolation and four-role permissions pass acceptance; Free limits and an in-app explanation identifying which plan removes the limit work; Stripe test upgrade activates limits after webhook; audit events correct; one-command Compose startup; CI passes; docs match API. | Must | §9 |
| Deploy to one cloud host and verify against acceptance criteria. | Must | §10 Week 4, §11 |
| Repository history reflects incremental work; schema/migrations, passing CI tests, deployed shareable instance, and recorded/live Section 9 walkthrough are delivered. | Required deliverables | §11 |

### Approved implementation controls (D-01–D-05; separate from PRD requirements)

- Tenant root: `Organization.id`; no self-referencing Organization `organization_id`; all tenant-owned entities carry `organization_id`; queries and backend authorization are organization-scoped.
- RBAC: implement the final role matrix above consistently in API/backend and frontend. Preserve FR-20 Admin/Manager project privileges; Manager creates/assigns tasks; Member updates only status on own assigned tasks.
- Invitations/email: Mailpit is local-only; production reset/invitation messages use authenticated SMTP per the updated D-03 decision. Seat usage is active memberships (Owner counted once) plus pending unexpired invitations; acceptance atomically consumes the reservation; expired invitations cannot be accepted and do not reserve seats.
- Authentication/CSRF: 15-minute access JWT; 30-day refresh session; refresh rotation and reuse detection; logout invalidates active refresh session; refresh token is only in Secure, HttpOnly cookie and never exposed to JavaScript. For cookie-authenticated state-changing requests, middleware validates a signed double-submit CSRF token (CSRF cookie equals `X-CSRF-Token`, valid HMAC) and exact trusted `Origin`; reject missing/invalid values. Use Secure and SameSite=Strict cookie attributes in HTTPS deployments (Secure may be disabled only for local HTTP development).
- Visibility: Member sees a project when directly assigned or assigned at least one task in it; Member sees only own assigned tasks and may update only their status. Apply backend authorization and organization-scoped queries.

## PRD traceability matrix

This matrix maps each functional ID and key non-functional, architecture, acceptance, and deliverable requirement to its planning document(s), roadmap phase, and planned verification. Phases 1–4 correspond to Weeks 1–4 in PRD §10. Verification describes future evidence, not completed tests.

| PRD section / FR ID | Requirement priority | Planning document(s) | Planned phase | Verification |
|---|---|---|---|---|
| §5.6–§5.7 / D-01 | Approved implementation decision | REQUIREMENTS, FEATURE-CHECKLIST, ARCHITECTURE, DATABASE-DESIGN, API-PLAN, DEVELOPMENT-ROADMAP | 1 | Schema/constraint review confirms Organization root has no self-reference, tenant-owned rows carry organization_id, and cross-org queries are denied |
| FR-01 | Must | REQUIREMENTS, FEATURE-CHECKLIST, API-PLAN, DATABASE-DESIGN | 1 | Auth unit test: registration stores bcrypt hash, not plaintext |
| FR-02 | Must | REQUIREMENTS (D-04), FEATURE-CHECKLIST, API-PLAN, DATABASE-DESIGN, ARCHITECTURE | 1 | Login issues 15-minute access JWT and 30-day refresh session; test signature, expiry, secure HttpOnly cookie flags, and rotation |
| FR-03 | Must | REQUIREMENTS (D-04), FEATURE-CHECKLIST, API-PLAN, DATABASE-DESIGN, ARCHITECTURE | 1 | Refresh renews access; test rotation, reuse detection/family revocation, and CSRF/origin enforcement |
| FR-04 | Must | REQUIREMENTS (D-04), FEATURE-CHECKLIST, API-PLAN, DATABASE-DESIGN, ARCHITECTURE | 1 | Reset token is secure, time-limited and single-use; reset changes password and revokes refresh sessions |
| FR-05 | Must | REQUIREMENTS, FEATURE-CHECKLIST, API-PLAN, DATABASE-DESIGN | 1 | Registration integration test confirms one org and Owner membership are created |
| FR-06 | Should | REQUIREMENTS, FEATURE-CHECKLIST, API-PLAN, DEVELOPMENT-ROADMAP | 4 | Test repeated failed attempts are rate-limited per account |
| FR-10 | Must | REQUIREMENTS (D-03), FEATURE-CHECKLIST, API-PLAN, DATABASE-DESIGN, ARCHITECTURE | 2 | Owner/Admin invite authorization; Mailpit capture; seat-cap rejection with active and pending-unexpired seats counted |
| FR-11 | Must | REQUIREMENTS (D-03), FEATURE-CHECKLIST, API-PLAN, DATABASE-DESIGN, ARCHITECTURE | 2 | Invite acceptance creates account in inviting org; test invalid/expired/replayed token and transactional seat conversion |
| FR-12 | Must | REQUIREMENTS, FEATURE-CHECKLIST, API-PLAN | 2 | Role-change/removal API tests permit Owner and reject other roles |
| FR-13 | Must | REQUIREMENTS (D-03), FEATURE-CHECKLIST, DATABASE-DESIGN | 1–2 | Unique membership constraint/test prevents a user joining a second org; invitation acceptance test rejects incompatible existing membership |
| §4, FR-20–FR-24 / D-02 | Approved implementation decision | REQUIREMENTS, FEATURE-CHECKLIST, ARCHITECTURE, API-PLAN, DEVELOPMENT-ROADMAP | 2 | Table-driven API/RBAC tests verify Owner/Admin/Manager/Member matrix and preserve FR-20 Admin/Manager project rights |
| FR-10–FR-13, FR-42–FR-43 / D-03 | Approved implementation decision | REQUIREMENTS, FEATURE-CHECKLIST, ARCHITECTURE, API-PLAN, DATABASE-DESIGN, DEVELOPMENT-ROADMAP | 2–3 | Mailpit local capture; seat-cap concurrency; pending/expiry accounting; atomic conversion; expired/replayed invite rejection |
| FR-02–FR-04, §8.1 / D-04 | Approved implementation decision | REQUIREMENTS, FEATURE-CHECKLIST, ARCHITECTURE, API-PLAN, DATABASE-DESIGN, DEVELOPMENT-ROADMAP | 1 | Verify token lifecycle, cookie attributes/no JS exposure, CSRF token HMAC and cookie/header equality, exact Origin allowlist, and rejection cases |
| §5.7, FR-22–FR-24 / D-05 | Approved implementation decision | REQUIREMENTS, FEATURE-CHECKLIST, ARCHITECTURE, API-PLAN, DATABASE-DESIGN, DEVELOPMENT-ROADMAP | 2 | Backend tests cover direct and task-derived project visibility, assigned tasks only, status-only update, and cross-org denial |
| FR-14 | Must | REQUIREMENTS, FEATURE-CHECKLIST, API-PLAN, DATABASE-DESIGN, DEVELOPMENT-ROADMAP | 3 (membership implemented in 2) | Audit tests assert actor, target, timestamp for membership/role changes; §9 acceptance additionally verifies invites, removals, and plan changes |
| FR-20 | Must | REQUIREMENTS (D-02), FEATURE-CHECKLIST, API-PLAN, DATABASE-DESIGN, DEVELOPMENT-ROADMAP | 2 | API tests verify Admin, Manager, and Owner can create/update/archive projects; Admin and Manager FR-20 rights remain intact |
| FR-21 | Must | REQUIREMENTS, FEATURE-CHECKLIST, API-PLAN, DEVELOPMENT-ROADMAP | 3 | At configured project limit, creation is rejected; below limit succeeds |
| FR-22 | Must | REQUIREMENTS, FEATURE-CHECKLIST, API-PLAN, DATABASE-DESIGN | 2 | Owner/Manager task-create tests assign only same-organization members; Admin task creation/assignment is denied |
| FR-23 | Must | REQUIREMENTS (D-02/D-05), FEATURE-CHECKLIST, API-PLAN, ARCHITECTURE, DATABASE-DESIGN | 2 | Backend visibility matrix covers Owner/Admin/Manager org-wide project visibility, Member direct project assignment or assigned-task project context, assigned tasks only, and no unassigned access |
| FR-24 | Must | REQUIREMENTS, FEATURE-CHECKLIST, API-PLAN | 2 | Member can change status on own assigned task only; other mutations denied |
| FR-30 | Must | REQUIREMENTS, FEATURE-CHECKLIST, API-PLAN, DATABASE-DESIGN | 2 | Admin/Manager customer CRUD/archive tests and tenant-isolation test |
| FR-31 | Should | REQUIREMENTS, FEATURE-CHECKLIST, API-PLAN, DATABASE-DESIGN | 2 (if included) | Test optional association with multiple same-org projects |
| FR-40 | Must | REQUIREMENTS, FEATURE-CHECKLIST, API-PLAN, DATABASE-DESIGN, DEVELOPMENT-ROADMAP | 1 default; 3 upgrade | Registration selects configured Free plan; Owner can initiate plan change |
| FR-41 | Must | REQUIREMENTS, FEATURE-CHECKLIST, API-PLAN, ARCHITECTURE, DEVELOPMENT-ROADMAP | 3 | Stripe test checkout/webhook integration test applies plan only after verified webhook |
| FR-42 | Must | REQUIREMENTS (D-03), FEATURE-CHECKLIST, API-PLAN, ARCHITECTURE, DATABASE-DESIGN | 3 | Unit/integration tests cover seat, project, monthly API request limits; verify active membership plus pending-unexpired invitation accounting and atomic acceptance conversion |
| FR-43 | Must | REQUIREMENTS, FEATURE-CHECKLIST, API-PLAN, DEVELOPMENT-ROADMAP | 3 | Over-limit tests assert blocked action, actionable API response, and in-app message identifying an applicable upgrade plan |
| FR-44 | Should | REQUIREMENTS, FEATURE-CHECKLIST, API-PLAN, DATABASE-DESIGN, DEVELOPMENT-ROADMAP | 3 (if included) | Payment-failure test checks Past Due state, configured grace, restriction timing |
| FR-45 | Should | REQUIREMENTS, FEATURE-CHECKLIST, API-PLAN, DATABASE-DESIGN, DEVELOPMENT-ROADMAP | 3 (if included) | Owner billing-history test against Stripe test-mode invoices |
| FR-50 | Must | REQUIREMENTS, FEATURE-CHECKLIST, API-PLAN, ARCHITECTURE, DEVELOPMENT-ROADMAP | 3 | Owner/Admin dashboard test checks current plan and seat/project usage vs limits |
| FR-51 | Should | REQUIREMENTS, FEATURE-CHECKLIST, API-PLAN, DATABASE-DESIGN, DEVELOPMENT-ROADMAP | 3 (if included) | Org-scoped audit-log API/UI test checks pagination and filters |
| §3.1 / §3.3 | In scope / DoD | REQUIREMENTS, FEATURE-CHECKLIST, ARCHITECTURE, DEVELOPMENT-ROADMAP | 1–4 | Each delivered feature works end-to-end, has tests/docs, and meets acceptance |
| §3.2 | Exclusion boundary | REQUIREMENTS, FEATURE-CHECKLIST, ARCHITECTURE | 1–4 | Scope review confirms excluded capabilities are absent unless mentor-approved |
| §4 / §4.1 | Role rules; authorization Must | REQUIREMENTS, FEATURE-CHECKLIST, ARCHITECTURE, API-PLAN | 1–4 | Permission matrix/API tests; all four roles and cross-org denial exercised |
| §5.1 / §5.4 | Architecture/CI requirement | REQUIREMENTS, FEATURE-CHECKLIST, ARCHITECTURE, DEVELOPMENT-ROADMAP | 1; CI on every push | Inspect stack/config; GitHub Actions executes lint, tests, build on push |
| §5.5–§5.6 | Tenant architecture Must | REQUIREMENTS, ARCHITECTURE, DATABASE-DESIGN, API-PLAN | 1–4 | Inspect all tenant query paths; integration test proves no cross-org read, edit, or delete via UI/direct API |
| §5.7 | Required core entities | REQUIREMENTS, FEATURE-CHECKLIST, DATABASE-DESIGN | 1–3 | Schema/migration review confirms all named entities and relationships |
| §6.1–§6.6 | FR coverage | REQUIREMENTS, FEATURE-CHECKLIST, API-PLAN, DEVELOPMENT-ROADMAP | 1–3 | Requirement-specific tests listed above; API docs match implemented endpoints |
| §7 / §7.1 | Configured plan values and named entitlements Must | REQUIREMENTS, FEATURE-CHECKLIST, ARCHITECTURE, DATABASE-DESIGN | 3 | Inspect persisted plan configuration and tests that entitlement resolution is plan-name-independent |
| §7.2 | Lifecycle vocabulary; FR-44 behavior Should | REQUIREMENTS, DATABASE-DESIGN | 3 (Past Due if included) | Subscription-state tests for implemented states; trial/cancel workflows only if resolved/in-scope |
| §8.1 | Security Must | REQUIREMENTS, FEATURE-CHECKLIST, ARCHITECTURE, API-PLAN | 1–4 | Security tests/review: hashes, JWT auth, org scoping, RBAC, validation, env-only secrets |
| §8.2 | Pagination and 500 ms Must | REQUIREMENTS, FEATURE-CHECKLIST, API-PLAN | 2–4 | Pagination tests for each list; repeatable local-load measurement of list/dashboard latency |
| §8.3 | Error format and user-readable failures Must | REQUIREMENTS, FEATURE-CHECKLIST, ARCHITECTURE, API-PLAN | 4 | API tests assert error envelope/status and no raw stack traces |
| §8.4 | Required tests and ≥70% statement coverage Must | REQUIREMENTS, FEATURE-CHECKLIST, ARCHITECTURE, DEVELOPMENT-ROADMAP | 1–4 | CI test results and measured backend business-logic statement coverage |
| §8.5 | API docs, README, architecture note Must | REQUIREMENTS, FEATURE-CHECKLIST, ARCHITECTURE, API-PLAN, DEVELOPMENT-ROADMAP | 4 | Compare docs/spec against routes; review README and 1–2 page architecture note |
| §9 | Acceptance criteria Must | REQUIREMENTS, FEATURE-CHECKLIST, ARCHITECTURE, DEVELOPMENT-ROADMAP | 2–4 | Acceptance checklist: isolation, four roles, Free limits, Stripe upgrade, audit, Compose, CI, docs |
| §10 | Four-week plan | DEVELOPMENT-ROADMAP | 1–4 | Phase exit checks and phase approval before proceeding |
| §11 | Required deliverables | REQUIREMENTS, FEATURE-CHECKLIST, DEVELOPMENT-ROADMAP | 1–4 | Check repository history, Compose, migrations, CI tests, docs, deployed URL, walkthrough |
| §12 | Evaluation criteria | REQUIREMENTS, FEATURE-CHECKLIST, DEVELOPMENT-ROADMAP | 4 | Final review against stated weightings; no new feature scope inferred |
| §13 | Mentor check-ins and raising blockers | REQUIREMENTS, DEVELOPMENT-ROADMAP | 1–4 | Review progress at weekly check-ins and raise blockers promptly |

## Other ambiguities and decisions to confirm

**D-01–D-05 are approved and final as implementation decisions.** The following details are not settled by the PRD or those approvals and must be resolved before implementing the affected behavior. They do not reopen or negate the approved decisions.

1. **Organization settings and deletion (Phase 2):** Phase 2 settings are limited to Owner-only organization-name editing. Organization deletion remains unimplemented; its workflow, confirmation, and data-retention behavior are unresolved, and `DELETE /organization` remains proposed only (§4).
2. **Invitation lifecycle (Phase 2 resolutions):** invitations expire after seven days; resend and revoke are not implemented; duplicate unexpired pending invitations are rejected. An account with no current membership may accept after password verification; an account already belonging to any organization is rejected to preserve FR-13. Acceptance is public only with a high-entropy invitation token, stored hashed. Invitations use local Mailpit in development and authenticated SMTP in production (updated D-03).
3. **Seat admission transaction (Phase 2 resolution):** active memberships (including Owner once) and pending unexpired invitations count toward seats. Organization-scoped advisory locking serializes invite creation and acceptance; acceptance checks the current plan capacity and atomically converts the invitation reservation into a Member membership. A future Phase 3 plan-capacity change can cause an already-pending invite to be rejected at acceptance if the current capacity is full (FR-42–FR-43).
4. **Authentication details (Phase 1, before auth implementation):** D-04 fixes access/refresh lifetimes, rotation, reuse detection, logout invalidation, secure HttpOnly cookie storage and CSRF/origin validation. Reset-token duration, exact refresh-family revocation response, JWT claims, allowed Origin configuration per deployment, and CSRF cookie/token endpoint details must be specified in the API/security contract before implementation (FR-02–FR-04, §8.1).
5. **Account uniqueness and invitation acceptance (Phase 1/2 resolutions):** email normalization is trimmed, lowercase normalization with a corresponding unique index. A user with no current membership can accept an invite after password verification; a user with any existing membership cannot join another organization, preserving the approved single-organization rule (FR-11, FR-13).
6. **Project assignment workflow (Phase 2 resolution):** Owner/Admin/Manager replace the complete list of directly assigned active organization memberships atomically through `PUT /projects/{projectId}/members`. Notifications are not implemented (§5.7, FR-22–FR-24).
7. **Role/task scope (Phase 2 resolution):** D-02 remains final. Owner/Admin/Manager task field updates, Owner/Manager task creation and assignment, and Member status-only updates on own tasks are implemented. Task fields are title, description, status, assignee, and due date. Task deletion is not implemented; priority is not represented in the approved schema and is not exposed as supported functionality (§4, FR-20–FR-24).
8. **Plan-limit counting (Phase 2/3):** Phase 2 project usage counts active projects; archiving frees capacity and restoring a project rechecks the current plan limit. Phase 3 API-request counting policy, monthly reset timing/time zone, counter/cache failure behavior, and exact reset-job behavior remain unspecified (§5.1, §5.5, §6.5 FR-42–FR-43, §7). Seat counting is finalized in D-03.
9. **Plan configuration ownership (Phase 3, before any plan-editing operation):** limits/prices must be stored as data (§7), but there is no in-scope interface or role for editing plan configuration. A Super Admin is explicitly out of scope (§3.2).
10. **Billing details (Phase 3):** Stripe product/price setup, checkout return/cancel URLs, relevant event set, webhook idempotency/retries, downgrade timing and behavior when existing usage exceeds a lower limit are unspecified (§6.5 FR-40–FR-45).
11. **Past Due grace period (Phase 3, only if Should FR-44 is selected):** its duration, start/end conditions, and which actions are restricted afterward are unspecified (§6.5 FR-44, §7.2).
12. **Audit-log scope (Phase 2 for Must writes; Phase 3 if Should FR-51 read UI/API is selected):** full set of sensitive actions, retention/immutability mechanics, available filters, and pagination limits are unspecified (§5.7, §6.2 FR-14, §6.6 FR-51).
13. **Customer-project relation (Phase 2, only if Should FR-31 is selected):** whether customer-project links are many-to-many and how unlinking/archiving behaves is unspecified (§6.4 FR-31).
14. **Public endpoints vs. security rule (Phase 2/3):** Phase 2 invite acceptance is public only when presented with the stored-hash-verified invitation token and password; it does not rely on ambient cookie authentication. Stripe webhook security and its §8.1 exception remain a Phase 3 decision (§6.2 FR-11, §6.5 FR-41, §8.1).
15. **Error envelope and performance measurement (Phase 2–4):** exact error JSON fields beyond code/message/status, and the load/data profile for the 500 ms target, are unspecified by the PRD (§8.2–§8.3). The project-defined performance acceptance interpretation is P95 below 500 ms per tested common list/dashboard endpoint and overall error rate below 1%; see [PERFORMANCE-REPORT.md](./PERFORMANCE-REPORT.md).
16. **Deployment target (Phase 4):** one of the listed hosts or a self-managed VM is acceptable, but no provider, domain, TLS setup, or production secret-management service is selected (§5.4, §10 Week 4).
17. **Subscription lifecycle (Phase 3, only as needed for Must billing and optional Should FR-44):** §7.2 lists TRIALING, ACTIVE, PAST_DUE, CANCELLED, and EXPIRED, but no FR specifies trial/cancel workflows. Confirm which state transitions are implemented beyond the Must billing flow.
18. **Performance verification profile (Phase 2–4):** PRD §8.2 leaves local-test data volume, concurrency, measurement method, and percentile unspecified. The project has adopted the P95/error-rate interpretation documented in [PERFORMANCE-REPORT.md](./PERFORMANCE-REPORT.md); this clarifies project acceptance without amending the PRD.
19. **Deliverable walkthrough/commit history (Phase 4):** §11 requires incremental commit history and a recorded/live walkthrough but does not state acceptance format or storage/location (§11).
