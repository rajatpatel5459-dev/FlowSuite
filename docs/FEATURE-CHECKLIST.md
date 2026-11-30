# FlowSuite Feature Checklist

Implementation and verification checklist. Items are mapped to PRD sections/FR IDs; checked items have implementation or verification evidence. **Must** and **Should** remain distinct.

## Approved implementation decisions

**D-01–D-05 are APPROVED.** They are implementation decisions, documented separately from PRD requirements in the [decision register](./REQUIREMENTS.md#decision-register--approved-implementation-decisions). Apply them in the existing roadmap phases; they do not change PRD priorities.

- **D-01:** `Organization.id` is the tenant root; no self-referencing `organization_id`; tenant-owned entities carry `organization_id`; database queries and backend authorization enforce organization scope. (§5.6–§5.7)
- **D-02:** use the final four-role matrix in REQUIREMENTS; preserve FR-20 Admin/Manager project rights; Manager creates/assigns tasks; Member updates status only on assigned tasks. (§4, FR-20–FR-24)
- **D-03:** use Mailpit locally and authenticated Nodemailer SMTP in production email; count active memberships (Owner once) and pending unexpired invitations; acceptance converts the seat reservation atomically; invitation UI defaults to Member and applies the approved Plan B role assignment policy. (FR-10–FR-13, FR-42–FR-43)
- **D-04:** 15-minute access JWT, 30-day refresh session, rotation and reuse detection, logout invalidation, time-limited password-reset token; refresh token in Secure, HttpOnly cookie; CSRF and Origin checks on cookie-authenticated mutations. (FR-02–FR-04, §8.1)
- **D-05:** Owner/Admin/Manager may manage same-organization direct project assignments. Member project visibility is direct project assignment or assignment to at least one task in the project; Member sees only own assigned tasks and may update only their status; all queries remain organization-scoped. (§5.7, FR-22–FR-24)

Open implementation details and their required phase are listed in [REQUIREMENTS.md](./REQUIREMENTS.md#other-ambiguities-and-decisions-to-confirm).

## Foundation and authentication

**Phase 1 verification status:** Authentication and password reset are implemented. The isolated test database has five migrations applied with none pending. The development database was not accessed during this verification.

**Phase 2 implementation status:** Organization, membership/invitation, project, task, customer, dashboard, and organization-name workflows are implemented. Previously documented manual UI acceptance covers Owner, Admin, Manager, and Member permissions, invitation restrictions, project/task workflows, and organization settings. On 13 November 2026, a second organization was registered and manually verified to have no visibility of Organization A projects, tasks, or customers. Automated tenant-isolation integration coverage includes foreign project access, foreign customer GET/PATCH/Archive denial (404), and foreign task GET/PATCH denial (404); the module integration test file passes 39 tests. Phase 4 backend regression: 83 tests passed across 13 files; statement coverage 77.92%, branch coverage 65.32%, function coverage 85.64%, and line coverage 81.40%. The complete four-role direct-API and cross-tenant read/modify/delete acceptance criterion remains partially evidenced. Task priority, task deletion, customer-project links, resend/revoke, organization deletion, and other unspecified settings remain out of scope or unresolved. See [Phase 4 test report](./PHASE-4-TEST-REPORT.md).

- [x] **Must** Select approved Option A and establish the application, API, database, Redis, Docker Compose, and CI skeleton. GitHub Actions runs on pushes and pull requests with PostgreSQL 17 and migration deployment. (§5.1, §5.4, §10 Week 1)
- [x] **Must** Define the database model for users, organizations, memberships, projects, tasks, customers, plans, subscriptions, and audit logs. (§5.7, §10 Week 1)
- [x] **Must** Register with name/email/password, bcrypt hash, create organization, assign Owner, and default to Free plan. (FR-01, FR-05, FR-40)
- [x] **Must** Login and issue access JWT plus refresh token. (FR-02)
- [x] **Must** Refresh expired access token. (FR-03)
- [x] **Must** Logout and implement password reset with a one-hour, single-use token. (FR-04; logout is in §3.1 and §10 Week 1)
- [x] Store refresh token only in Secure, HttpOnly cookie; never expose it to frontend JavaScript. Use Secure and SameSite=Strict in HTTPS deployments (Secure may be disabled only for local HTTP development). (D-04; §8.1)
- [x] Protect refresh and all other cookie-authenticated state-changing endpoints with CSRF middleware: validate a signed double-submit token from the CSRF cookie and `X-CSRF-Token` header, and require an exact trusted Origin. (D-04; §8.1)
- [x] Test token expiry/signature, refresh rotation/reuse, logout revocation, reset expiry/single use/session revocation, cookie flags, origin checks, and valid/invalid CSRF submissions. (FR-02–FR-04; D-04)
- [ ] **Should** Rate-limit repeated failed login attempts per account. (FR-06)
- [x] **Must** Ensure a user can belong to at most one organization. (FR-13)
- [x] **Must** Provide Owner organization settings; the approved Phase 2 scope is organization-name editing only. (§4)

Organization deletion is reserved to the Owner by §4. `DELETE /organization` is only a proposed endpoint; its workflow and data-retention behavior are unresolved, so it is not a confirmed implementation checklist item.

## Organization and membership

- [x] **Must** Allow Owner/Admin to invite by email with an assigned role: Owner may assign Admin/Manager/Member; Admin may assign Manager/Member; Manager/Member cannot invite and no invitation may assign Owner. The form defaults to Member and acceptance uses the stored invitation role; existing membership role changes remain Owner-only. (FR-10; D-03)
- [x] **Must** Let an invited person accept and create an account joined to the inviting organization; an existing account with no current membership can accept after password verification. An account already belonging to any organization is rejected, preserving FR-13. (FR-11, FR-13)
- [x] Use Mailpit for local email and configure production password-reset/invitation email through authenticated SMTP; production provider credentials stay server-side. (Updated D-03)
- [x] Count active memberships and pending unexpired invitations against seats; acceptance atomically converts the reservation. Expired invitations cannot be accepted and do not reserve seats. (D-03; FR-42–FR-43)
- [x] Resolved invitation details: seven-day expiry, no resend/revoke endpoints, duplicate pending invitations rejected, existing accounts are password-verified and may not already have a membership, and public acceptance requires the high-entropy invitation token. (FR-10–FR-13; D-03)
- [x] Verify actual Mailpit delivery manually; automated integration tests use an injected local-delivery adapter and verify token validity, seat reservation/conversion, and acceptance.
- [x] **Must** Restrict role changes and member removals to Owner; prevent removal/demotion of the last active Owner. (FR-12)
- [x] **Must** Record invitations, role changes, removals, and acceptance with actor snapshots and timestamps. (FR-14)
- [x] **Must** Filter tenant-scoped data queries by the authenticated user's organization and enforce tenant and role authorization server-side. (§4.1, §5.6, §8.1)
- [x] **Must** Connect the responsive member/invitation screen with Owner/Admin list/invite actions and Owner-only role/removal actions. (§3.1, FR-10–FR-14; §3.3)

## Projects, tasks, and customers

- [x] **Must** Owner/Admin/Manager create, update, archive organization projects. (FR-20; D-02)
- [x] Apply approved D-02 Owner organization-level control to project, task, and customer operations while preserving each PRD role's explicit permissions. (D-02; §4, FR-20–FR-24, FR-30)
- [x] **Must** Enforce the active plan's project limit on active project creation/restoration; archiving frees capacity. (FR-21, FR-42, FR-43)
- [x] **Must** Owner/Manager create tasks within a project and assign active organization members; Admin may update tasks but cannot create or assign. (FR-22; D-02)
- [x] **Must** Provide task-list access consistent with each role's visibility; task/project/customer list routes validate pagination. (FR-23, §8.2)
- [x] **Must** Enforce visibility on the backend: Member sees a project when directly assigned or assigned at least one task in it, sees only assigned tasks, and receives only their own project task counts; Owner/Admin/Manager follow the approved role matrix. (FR-23; D-02/D-05)
- [x] **Must** Let Member update status only for an assigned task. (FR-24)
- [ ] **Week 2 plan item; deletion pending confirmation** The plan says task CRUD, but task deletion is not specified in FR-22–FR-24. Confirm deletion behavior and authorization before treating it as in scope or implementing it. (§10 Week 2)
- [x] **Must** Owner/Admin/Manager create, edit, archive organization customer records. (FR-30; D-02)
- [ ] **Should** Allow customer records to link to one or more projects, after confirming the relationship semantics. (FR-31)
- [x] **Must** Paginate project, task, and customer list endpoints. Backend and frontend use bounded server-side `page`/`pageSize` pagination, return and display totals, and retain server-side search/status/archive filters and stable ordering. (§8.2)
- [x] **Must** Provide page navigation for membership and invitation history lists; preserve organization scoping and show the organization-wide active pending-invitation count while browsing pages. (§8.2)

## Subscription, limits, usage, and audit

- [x] **Must** Store plan limits/prices/feature flags as configuration data, not business-logic constants: Free (₹0; 3 seats, 2 projects, 1,000 API requests/month, no Advanced Analytics), Starter (₹499; 10, 20, 10,000, no Advanced Analytics), Professional (₹999; 50, unlimited projects, 100,000, Advanced Analytics). Seed with `npm run db:seed` from `backend/`; Professional unlimited projects are represented by `NULL`. (§7)
- [x] **Must** Resolve feature access from named entitlements rather than plan-name comparisons; the analytics API enforces `ADVANCED_ANALYTICS`. (§7.1)
- [x] **Must** Enforce active-plan seat, project, and monthly API-request limits. API request counters use organization-scoped transactions and UTC calendar months. (FR-42)
- [x] **Must** Reject over-limit operations with usage/limit details and show plan upgrade guidance in the billing UI. (FR-43, §9)
- [x] **Must** Support Owner plan changes through Razorpay subscription checkout and signature-verified webhooks. (FR-40, FR-41; provider changed from original PRD)
- [x] **Must** Apply new plan limits only after verified webhook processing. (§9 acceptance criteria)
- [x] **Should** Handle payment failure/expiry with Past Due state and a seven-day grace period. The PRD leaves duration unspecified; Phase 4 records seven days as the implementation policy. (FR-44, §7.2)
- [x] **Should** Show Razorpay invoice history to Owner. (FR-45)
- [x] **Must** Show Owner/Admin current plan, seat, project, and API usage/limits. (FR-50)
- [x] **Should** Show Owner/Admin paginated, filterable organization audit log; filters include action, target type, actor, and date bounds. (FR-51)
- [x] **Must** Audit invites, role changes, removals, and plan/status changes with actor and timestamp. (FR-14, §9)
- [x] **Must** Preserve audit records permanently and append-only: retain organization and actor identity/role snapshots after organization, membership, or user deletion; reject `UPDATE`, `DELETE`, and `TRUNCATE` with PostgreSQL triggers. A database owner/superuser can disable triggers or alter the database, so this is not absolute protection against privileged operators. (§5.7; approved audit-retention policy)

## User experience and delivery

- [x] **Must** Build responsive frontend screens for login/register, dashboard, projects, tasks, and customers. (§10 Week 2)
- [x] Connect team/invitation and organization-settings screens to implemented APIs; unsupported settings remain explicitly unavailable.
- [x] Integrate project, task, customer, membership/invitation, dashboard-statistics/activity, organization settings, and billing/usage screens with tenant-scoped APIs and role-aware controls.
- [x] **Must** Complete project create/edit/detail/archive, task listing/status/assignment/filtering, customer create/edit/detail/archive, and invitation acceptance workflows against implemented APIs. Task priority is not modeled and is not exposed as if supported. (§4, FR-10–FR-13, FR-20–FR-24, FR-30)
- [x] **Must** Add responsive billing and usage dashboard screens connected to authenticated backend APIs. (§10 Week 3)
- [x] **Should** Add the Owner/Admin paginated, filterable audit-log screen connected to the tenant-scoped API. (FR-51)
- [x] **Must** Make role permissions effective in UI and API; API remains authoritative. (§4.1, §8.1, §9)
- [x] **Must** Require a valid JWT on tenant APIs; invite resolution/acceptance uses the stored-token exception, and Razorpay webhooks use verified signatures. (§8.1; FR-11, FR-41)
- [x] **Must** Validate input on every Phase 2 write endpoint to prevent malformed data. (§8.1)
- [x] **Must** Supply database, JWT, and Razorpay secrets through environment variables; examples contain placeholders only. (§8.1)
- [x] **Must** Never store or log plaintext passwords. Registration, password reset, and invitation account creation store bcrypt hashes; login compares against the stored hash. Application error logging does not log request bodies, and development error messages redact values from the request body. (§8.1)
- [x] **Must** Return consistent user-readable JSON API errors without raw stack traces. (§8.3)
- [x] **Must** Include an error code, message, and HTTP status in API error responses; database failures stay generic externally and are logged only through existing sanitized development diagnostics. (§8.3)
- [x] **Must** Meet the common list/dashboard query target of 500 ms under local test load. The project-defined acceptance interpretation is P95 below 500 ms for each tested endpoint and overall error rate below 1%; the existing 10-client benchmark passed with all seven endpoint P95s below 500 ms and 0/4,551 errors (0%). The earlier sequential run measured 700 requests with zero errors, highest endpoint P95 38.913 ms, and maximum latency 80.950 ms. In the concurrent run, maximum latency reached 983.833 ms, so the result passes the project's P95/error-rate standard, not a strict maximum-latency threshold. PRD §8.2 itself does not specify a percentile. See [performance report](./PERFORMANCE-REPORT.md). (§8.2)
- [x] **Must** Document all implemented endpoints in OpenAPI/Swagger or equivalent. `docs/openapi.yaml` contains 47 unique operation IDs, including billing, entitlement, and audit routes; YAML parsing passed. (§8.5)
- [x] **Must** Provide README with local setup, environment variables, and test instructions. The root README includes local setup, environment variable names, and test instructions. (§8.5, §11)
- [ ] **Must** Document a deployment path to the selected cloud host. (§3.1, §5.4)
- [x] **Must** Provide 1–2 page architecture note on multi-tenancy and entitlements; `docs/IMPLEMENTATION-ARCHITECTURE.md` is present. (§8.5, §11)
- [x] **Must** Run frontend, backend, PostgreSQL, Redis, and Mailpit with one `docker-compose up` command. All five Compose services were verified healthy locally. (§9, §11)
- [x] **Must** Add Phase 2 integration coverage for active project limits, role permissions, invitation seat reservation/conversion, member removal, and cross-tenant read/modify denial. The backend suite passed 65 tests across 8 files with 79.97% statement coverage, 70.49% branch coverage, 88.35% function coverage, and 83.17% line coverage; the configured minimum is 70%. This automated coverage does not mean every restricted API operation was manually verified. (§8.4)
- [x] **Must** Run lint, tests, and build in GitHub Actions on every push. The workflow is configured for pushes and pull requests, uses a PostgreSQL 17 test service and migration deployment, and enforces the backend coverage threshold; a GitHub Actions run completed successfully. (§5.4, §9, §11)
- [ ] **Must** Deploy to one cloud host, provide a shareable URL, and verify acceptance criteria. (§10 Week 4, §11)
- [ ] **Required deliverable** Maintain incremental commit history, populated schema/migrations, and a recorded/live acceptance walkthrough. The manual acceptance report is recorded; completion of the full combined deliverable remains open. (§11)
- [ ] **Must** Demonstrate two-organization isolation and all four roles against UI and direct API calls; verify cross-tenant view/edit/delete attempts are denied. The manual report records completed UI checks and a selected cross-tenant project API request returning 404, but does not evidence the comprehensive four-role direct-API and cross-tenant read/modify/delete criterion. (§9)

Project-assignment visibility and Owner/Admin/Manager management permission are approved. Resolve exact workflow/UX details in Phase 2 before adding any optional assignment-management behavior not specified here. (D-05; §5.7, FR-23)

For D-01, Organization has no self-referencing `organization_id`; all tenant-owned entities carry `organization_id` and all tenant access is organization-scoped. This approved implementation decision resolves the planning interpretation of §5.6.

## Explicit exclusions

- [ ] Do not build Super Admin/platform console or cross-organization analytics. (§3.2)
- [ ] Do not use live payment credentials or process real payments. (§3.2)
- [ ] Do not add social OAuth, real-time collaboration, mobile apps, multi-region/autoscaling, or advanced observability. (§3.2)
- [ ] Do not add background jobs beyond the single simple usage-reset job. (§3.2, §5.1)
- [ ] Do not add email/SMS delivery or file attachments unless specifically approved as stretch work. (§3.2, §5.1)
