# FlowSuite Database Design

## Design principles

This is a proposed relational model for approved Option A: PostgreSQL + Prisma. It maps the core entities in PRD §5.7 and the feature requirements in §6. Tenant-owned data must be constrained by the authenticated organization on every tenant-scoped query (§5.6, §8.1).

**Decision status:** D-01–D-05 are **APPROVED** implementation decisions, separately documented from original PRD requirements. Details not specified by the approved decisions remain listed below.

**Approved implementation decision D-01:** `Organization.id` is the tenant-root identifier. Do not add a self-referencing `organization_id` column to Organization. Every tenant-owned entity must contain `organization_id`; all tenant queries and backend authorization are scoped to the authenticated organization. This is an approved implementation decision, separate from the unchanged PRD wording in §5.6.

## Entities and relationships

| Entity | Purpose and key relationships | PRD mapping |
|---|---|---|
| `User` | Account identity, name, unique normalized email, password hash. Email is trimmed/lowercased on registration; a database expression index enforces normalized uniqueness. Has at most one `Membership`; may have refresh credentials and password-reset credentials. | §5.7; FR-01–FR-04, FR-13 |
| `Organization` | Tenant root; primary `id` is tenant identifier; no self-referencing `organization_id`; owns tenant data and is referenced by audit logs only through their historical organization identifier (no audit foreign key). | §5.6–§5.7; FR-05, FR-13; D-01; approved retention policy |
| `Membership` | Join between User and Organization with role `OWNER`, `ADMIN`, `MANAGER`, or `MEMBER`; constrained so each user has no more than one organization membership. | §4, §5.7; FR-05, FR-10–FR-14 |
| `Invitation` | Organization-scoped invite, intended email, token hash, status, inviter, expiry and timestamps; intended invitee accepts once to create/join the inviting organization with Member role by default; pending unexpired invitations reserve seats and expired invitations are invalid/non-reserving. Exact expiry, resend/revocation, duplicate, and existing-account behavior remain unresolved. | FR-10–FR-11, FR-42–FR-43; D-03 |
| `Project` | Organization-scoped project, status/archive metadata; related to tasks, project assignments, and optionally customers. | §5.7; FR-20–FR-23; D-05 |
| `ProjectAssignment` | Organization-scoped association between Project and Membership used for direct project visibility; Owner/Admin/Manager may add/remove same-organization assignments. Member also sees a project containing at least one task assigned to them. | §5.7; FR-23; D-05 |
| `Task` | Organization-scoped task belonging to a project, assigned to a membership/user, with status and due date. | §5.7; FR-22–FR-24 |
| `Customer` | Organization-scoped business contact record; optional relation to one or more projects. | §5.7; FR-30–FR-31 |
| `Plan` | Configuration record for name, price, seat/project/API limits and feature flags. Unlimited project capacity should be represented without hard-coded plan-name checks. | §5.7, §7, §7.1; FR-40, FR-42 |
| `Subscription` | Organization's plan, billing cycle, state, renewal date and payment-provider references (legacy Stripe IDs are retained during migration; new billing uses Razorpay IDs). | §5.7, §7.2; FR-40–FR-45 |
| `UsageCounter` | Tracks organization use of seats, projects, API requests against period/plan limits. Exact storage and reset strategy needs confirmation. | §5.7, §5.1, §5.5; FR-42 |
| `AuditLog` | Permanently retained, append-only sensitive-action record. `organization_id` is a historical identifier without a foreign key; organization name, actor identity, and actor role are snapshotted at event time. | §5.6–§5.7; FR-14, FR-51; approved retention policy |
| `RefreshSession` | Store refresh-token hash, user/session/family identifier, 30-day expiry, and revocation/rotation/reuse metadata. Never store or expose the raw refresh token. | FR-02–FR-03; D-04 |
| `PasswordResetToken` | Store a secure hashed, single-use reset credential associated with a user; its lifetime is one hour. Completing a reset invalidates other outstanding reset credentials and revokes refresh sessions. | FR-04; D-04 |
| `RazorpayWebhookEvent` | Record processed Razorpay event IDs to prevent duplicate business effects. | FR-41; §8.3 |

## Relationship outline

```text
Organization (id is approved tenant root) 1 ── * Membership * ── 1 User
Organization 1 ── * Project 1 ── * Task
Membership * ── * Project via ProjectAssignment (direct project visibility)
Membership 1 ── * Task (assignee)
Organization 1 ── * Customer
Customer * ── * Project (optional association; relation shape to confirm)
Organization 1 ── 1 active Subscription * ── 1 Plan
Organization 1 ── * UsageCounter
Historical organization identifier 1 ── * AuditLog (no foreign key)
User 1 ── * RefreshSession / PasswordResetToken
Organization 1 ── * Invitation
```

`Organization 1 — 1 active Subscription` describes the intended current relationship, not necessarily the complete historical billing model. Retaining past subscription rows/invoices is not specified. (§5.7, FR-45)

## Approved tenant and integrity constraints

- Use `Organization.id` as tenant root and do not add an Organization self-reference (D-01).
- Every tenant-owned row stores a non-null `organization_id`; scope every tenant query and backend authorization using the authenticated user's organization (§5.6, §8.1; D-01). Audit logs are the approved retention exception: `organization_id` is a historical identifier, not a foreign key.
- Use composite uniqueness/foreign-key constraints where practical so relationships (for example task project/assignee and invitation membership) cannot cross organizations.
- Email policy is trimmed lowercase normalization. The `20261110190000_normalize_user_emails` migration checks for normalized collisions, normalizes existing values, and adds a unique `lower(btrim(email))` index. Prisma schema syntax does not represent that expression index, so preserve the custom migration when evolving the schema. Application against PostgreSQL is not yet verified; resolve any reported collisions and apply the migration before relying on database-enforced normalized uniqueness.
- Enforce at most one organization per user with a unique constraint on `Membership.user_id` (§6.2 FR-13).
- Ensure organization registration transactionally creates organization, Free subscription/plan association, and Owner membership (§6.1 FR-05; §6.5 FR-40).
- Never rely on foreign resource IDs alone to authorize reads or writes; scope by authenticated organization (§4.1, §5.6, §8.1).
- Plan limits live in `Plan` configuration and are read through subscription/entitlement logic, not constants in business logic (§7, §7.1).
- Count one seat per active membership (including Owner once) plus one per pending unexpired invitation; atomically convert the invitation reservation to membership on acceptance (D-03).
- Store refresh/reset credentials as hashes; enforce the approved refresh-session expiry, rotation, reuse detection and revocation lifecycle (D-04).
- Keep CSRF tokens out of persistent entities: use a signed double-submit token validated by middleware, with signing secret supplied through environment configuration (D-04).
- Permanently retain audit rows after organization, membership, or user deletion. Do not define organization, membership, or user foreign keys from `AuditLog`; persist organization name, actor name/email, actor user/membership identifiers, and actor role as event-time snapshots. Keep organization-id search indexes for historical queries.
- Enforce append-only audit behavior in PostgreSQL with triggers rejecting `UPDATE`, `DELETE`, and `TRUNCATE`. These triggers protect against ordinary DML but are not absolute protection from a database owner/superuser who can disable triggers or alter the database; operational database roles must be restricted accordingly.

## Remaining decisions requiring confirmation

1. Whether `User` holds organization/role columns directly or membership/role are normalized through `Membership`; PRD §5.7 lists both user membership/role and a Membership join entity, while FR-13 allows at most one organization.
2. Invitation exact expiry duration, resend/revocation, duplicate/pending behavior, existing-account behavior, and public acceptance route security exception (D-03; resolve in Phase 2 before implementation).
3. Exact workflow/UX for Owner/Admin/Manager managing direct project assignments (D-05; resolve in Phase 2 before assignment UI/API).
4. Phase 1 database verification gate: apply the normalized-email migration after checking for collisions, then verify migration status and the PostgreSQL-backed authentication tests before treating the foundation as complete. The auth report records the selected one-hour reset-token lifetime and the environment-configured Origin/CSRF contract.
5. Whether customer/project links are many-to-many and whether archived projects/customers remain linked (FR-31).
6. Whether API requests to reset window boundaries have timezone semantics; the usage counter shape/reset remains unspecified (FR-42–FR-43, §7).
7. Subscription plan state is stored locally; invoice data is fetched from Razorpay for display (FR-45).
8. Audit event catalog and pagination/filter fields (FR-14, FR-51).
