# FlowSuite Implementation Architecture

This note describes the current code, not the broader target architecture in the PRD. The backend mounts the routes documented in [openapi.yaml](./openapi.yaml); requirements and future scope are tracked in [REQUIREMENTS.md](./REQUIREMENTS.md).

## System and request flow

The React/Vite frontend (`frontend/src`) provides authentication, dashboard, projects, tasks, customers, team/invitations, and organization-name settings screens. Browser requests use `/api/v1`; the Vite and Nginx proxies remove `/api` and forward to the Express API at `/v1`. The Express app parses JSON (16 KB limit), mounts auth and workspace routers, and exposes `/health`.

Protected workspace requests send a short-lived access token as a bearer token. Authentication resolves the user’s active membership and stores its organization and role in request context. A route then applies role checks and validates inputs before Prisma queries PostgreSQL. Prisma schema and SQL migrations define the persisted relationships and database-level tenant constraints.

The Compose stack has five services: frontend, backend, PostgreSQL, Redis, and Mailpit. Local password-reset and invitation email goes over SMTP to Mailpit. Production email uses authenticated Nodemailer SMTP, with credentials and sender configured only on the backend. Redis is started and exposed by Compose but the backend has no Redis client or Redis usage in its source; it currently performs no cache, queue, rate-limit, or usage-counter work through Redis.

## Multi-tenancy

`Organization.id` is the tenant root; Organization has no `organization_id` column. A signed access token identifies a user, not an organization. For each protected request, backend middleware loads that user’s unique membership, rejects missing/inactive membership, and derives `organizationId`, membership ID, and role from the database. Workspace APIs do not accept a client-selected organization as authority.

Tenant-owned records—including memberships, invitations, projects, project assignments, tasks, customers, subscriptions, and usage counters—carry `organization_id`. Queries scope reads and writes to the authenticated context. Composite foreign keys connect projects, tasks, assignments, and memberships within the same organization, preventing mismatched-tenant relationships at the database layer. Resource lookups outside the caller’s organization are generally treated as not found.

The unique membership `user_id` enforces the one-organization-per-user policy. Multiple members may have each supported role, including multiple Owners. Audit records retain a historical organization identifier and identity snapshots; their foreign keys to live organization/member rows are intentionally absent so history survives membership or organization deletion.

## Authentication and authorization

Registration creates a user, an Organization, an active Owner Membership, a Free Subscription, and a refresh session in a database transaction. Passwords are bcrypt-hashed. Access JWTs last 15 minutes; refresh credentials have a 30-day absolute lifetime, are stored hashed, and rotate on refresh. Reuse of a rotated refresh credential revokes its session family. Password-reset tokens are hashed, single-use, and expire after one hour.

Refresh credentials use an `HttpOnly`, `SameSite=Strict` cookie; a separate signed CSRF token is in a SPA-readable cookie. Refresh and logout require an exact configured `Origin`, and the CSRF cookie value must match the `X-CSRF-Token` header and pass signature validation. Cookies are Secure in production; insecure cookies are restricted to local origins.

Backend role checks are authoritative; frontend role-aware controls are usability only:

- **Owner:** organization-name settings, member role changes/removals, invitation, project/customer management, and task management. Only an Owner can change an existing member’s role; the last active Owner cannot be demoted or removed.
- **Admin:** invite Manager or Member, manage projects and customers, and update task fields except assignment.
- **Manager:** manage project/customer records and assignments; create and assign tasks; update task fields.
- **Member:** see assigned tasks and projects directly assigned to them or containing their assigned task; update status only on their own assigned tasks.

Invitation creation permits Owner to assign Admin, Manager, or Member; Admin may assign Manager or Member. Manager and Member cannot invite, and invitations cannot assign Owner. Invitations have seven-day expiry, store a hash of the token, reject duplicate pending invitations, and do not return the raw token in the API response. Acceptance applies the stored role and checks the one-organization account policy.

## Plans and entitlements

The idempotent Prisma seed configures Free (3 seats, 2 projects, 1,000 API requests/month), Starter (10 seats, 20 projects, 10,000 requests/month), and Professional (50 seats, unlimited projects, 100,000 requests/month). Registration assigns the Free plan. The limits are stored in plan records rather than hard-coded by plan name.

Two limit paths are currently enforced:

- **Seats:** invitation creation and acceptance count active memberships plus pending, unexpired invitations against the subscription’s plan seat limit. PostgreSQL organization-scoped advisory locks serialize those operations and acceptance converts the reservation into membership.
- **Projects:** project creation and reactivation count active projects against the plan limit. A null project limit means unlimited. Capacity checks run under the organization lock.

Plans store prices, capacity, and feature flags as configuration. Named entitlements resolve from `Plan.features`; the advanced analytics endpoint enforces `ADVANCED_ANALYTICS` server-side. Seat and project capacity checks use the effective subscription plan and organization-scoped transactions. API requests use UTC calendar-month counters serialized with an organization advisory lock; health, auth, Razorpay webhook, and rejected over-limit requests are excluded. Razorpay hosted subscription checkout and signed webhooks update subscriptions idempotently. Plan changes take effect only after Razorpay confirmation; the billing UI reads real plan, subscription, usage, and invoice APIs. Payment failures enter `PAST_DUE` with a seven-day grace policy. Cancellation preserves paid access through the period end, then returns effective limits to Free.

## Data, migrations, and security boundaries

Prisma models include Organization, User, Membership, Invitation, Project, ProjectAssignment, Task, Customer, Plan, Subscription, UsageCounter, AuditLog, RefreshSession, and PasswordResetToken. PostgreSQL enums capture membership, invitation, project, task, subscription, billing-cycle, and usage-metric states. Apply schema changes through the checked-in Prisma migration history using `npm run db:migrate:dev` for development or `npm run db:migrate:deploy` for deployment/CI; seed plan records with `npm run db:seed`.

Routes use shared validation for object bodies, allowed fields, text, email, UUID, enum, dates, and pagination. The API error handler returns structured errors and sanitizes sensitive values in development logs. Sensitive actions such as organization, membership, invitation, project, task, customer, and subscription changes write audit records within their database transactions. A database trigger rejects audit-log update, delete, and truncate operations. The dashboard reads a role-scoped recent-activity subset; the Owner/Admin audit API and screen support paginated action, target, actor, and date filtering, always scoped to the authenticated organization.

## Explicit implementation gaps

- Redis is infrastructure-only; application integration is absent.
- Billing lifecycle behavior requires Razorpay sandbox acceptance with matching monthly Plans and signed webhook delivery before production activation.
- Production email delivery is implemented through authenticated SMTP; it requires provider credentials, a verified sender domain, and deployment acceptance.
- Login rate limiting is not implemented.
- Customer-project links, task deletion, and invitation resend/revoke are not implemented.
