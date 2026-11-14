
# FlowSuite — Manual Acceptance Test Report

**Project:** FlowSuite  
**Testing Date:** 12 November 2026  
**Environment:** Local Docker Compose  
**Status:** Historical manual checks completed for the selected scenarios recorded below. This is not a complete Phase 4 acceptance walkthrough; current remaining manual steps are tracked in [PHASE-4-ACCEPTANCE-WALKTHROUGH.md](./PHASE-4-ACCEPTANCE-WALKTHROUGH.md).

---

## 1. Test Environment

The application was tested using Docker Compose.

| Service | Status |
|---|---|
| PostgreSQL | Healthy |
| Redis | Healthy |
| Backend | Healthy |
| Frontend | Healthy |
| Mailpit | Healthy |

Application URLs:
- Frontend: http://localhost:8080
- Backend: http://localhost:3000
- Mailpit: http://localhost:8025

---

## 2. Test Accounts

Two separate organizations were created for tenant-isolation testing.

### Organization A
- Owner: flowsuite.orga.owner@example.com
- Admin: flowsuite.orga.admin@example.com
- Manager: flowsuite.orga.manager@example.com
- Member: flowsuite.orga.member@example.com

### Organization B
- Owner: flowsuite.orgb.owner@example.com

These are test accounts created for local acceptance testing.

---

## 3. Tenant Isolation Tests

| ID | Test Scenario | Actual Result | Status |
|---|---|---|---|
| TEN-01 | Create project in Organization A | Project created successfully | PASS |
| TEN-02 | Login to Organization B | Login successful | PASS |
| TEN-03 | Verify Organization A project is not visible in Organization B | Project not visible | PASS |
| TEN-04 | Access Organization A project using Organization B authenticated request | API returned 404 Not Found | PASS |

**Result:** Tested project-level tenant isolation passed.

---

## 4. Invitation and Role Permission Tests

| ID | Test Scenario | Actual Result | Status |
|---|---|---|---|
| ROLE-01 | Owner can invite Admin | Invitation successful | PASS |
| ROLE-02 | Owner can invite Manager | Invitation successful | PASS |
| ROLE-03 | Owner can invite Member | Invitation successful | PASS |
| ROLE-04 | Owner invitation role options | Admin, Manager and Member available; Owner unavailable | PASS |
| ROLE-05 | Admin invitation role options | Only Manager and Member available | PASS |
| ROLE-06 | Manager invitation restriction | Invite option unavailable | PASS |
| ROLE-07 | Member invitation restriction | Invite option unavailable | PASS |
| ROLE-08 | Admin role modification restriction | Role-change option unavailable | PASS |
| ROLE-09 | Owner role modification | Owner successfully changed an existing member role | PASS |

---

## 5. Project Permission Tests

| ID | Test Scenario | Actual Result | Status |
|---|---|---|---|
| PROJ-01 | Owner creates project | Project created successfully | PASS |
| PROJ-02 | Admin accesses project | Project accessible | PASS |
| PROJ-03 | Admin edits project | Edit page accessible | PASS |
| PROJ-04 | Admin assigns project members | Member assignment successful | PASS |
| PROJ-05 | Manager accesses project | Project accessible | PASS |
| PROJ-06 | Manager edits project | Edit page accessible | PASS |
| PROJ-07 | Manager assigns project members | Member assignment section available | PASS |
| PROJ-08 | Member accesses assigned project | Project visible | PASS |
| PROJ-09 | Member project-management restriction | Edit and member-management options unavailable | PASS |

---

## 6. Task Permission Tests

| ID | Test Scenario | Actual Result | Status |
|---|---|---|---|
| TASK-01 | Manager creates task | Task created successfully | PASS |
| TASK-02 | Manager assigns task to Member | Assignment successful | PASS |
| TASK-03 | Member views assigned task | Task visible | PASS |
| TASK-04 | Member updates assigned task status | Status updated successfully | PASS |
| TASK-05 | Member task reassignment UI restriction | Assignee modification option unavailable | PASS |

---

## 7. Organization Settings Tests

| ID | Test Scenario | Actual Result | Status |
|---|---|---|---|
| ORG-01 | Owner accesses organization settings | Edit option available | PASS |
| ORG-02 | Owner updates organization name | Update successful | PASS |
| ORG-03 | Verify organization name persistence | Updated name persisted after refresh | PASS |
| ORG-04 | Admin organization settings restriction | Read-only | PASS |
| ORG-05 | Manager organization settings restriction | Read-only | PASS |
| ORG-06 | Restore original Organization A name | Original name restored successfully | PASS |

---

## 8. Overall Result

The following areas passed the manual UI acceptance scenarios:

- Two-organization project isolation
- Owner, Admin, Manager and Member invitation restrictions
- Role-management permissions
- Project access and management permissions
- Task creation and assignment
- Assigned-task status updates
- Organization settings permissions

### Important Limitations

This report records observed manual UI and selected API checks. It does not establish that every backend authorization endpoint has passed independent negative testing.

The following requirements still need separate implementation or verification:

- Stripe test checkout and webhook integration
- Monthly API usage recording and enforcement
- Usage dashboard and actionable plan-limit UI
- Owner/Admin audit log browsing
- Cloud deployment and production verification
- Independent backend authorization tests for all restricted operations

A successful manual acceptance test does not imply that all PRD requirements are complete.

---

**Report Status:** Manual acceptance scenarios documented.  
**Project Status:** Further Phase 2/Phase 3 requirement verification remains necessary.

## 9. Automated Backend API Integration Tests

The backend integration test suite was executed after adding project-role and cross-organization authorization coverage.

### Test Execution Results

| Check | Result | Status |
|---|---:|---|
| Backend test files | 8 passed | PASS |
| Backend tests | 67 passed, 0 failed, 0 skipped | PASS |
| Statement coverage | 79.97% | PASS |
| Branch coverage | 70.49% | PASS |
| Function coverage | 88.35% | PASS |
| Line coverage | 83.17% | PASS |
| Backend lint | 0 warnings/errors | PASS |
| Backend TypeScript build | Passed | PASS |
| GitHub Actions CI | Successful (confirmed) | PASS |

The configured backend statement coverage threshold is 70%, and the measured result exceeded it.

### Project Authorization Coverage

| ID | Scenario | Expected / Observed Result | Status |
|---|---|---|---|
| API-01 | Admin reads a project in their organization | 200 | PASS |
| API-02 | Admin updates a project in their organization | 200 | PASS |
| API-03 | Admin archives a project in their organization | 200 | PASS |
| API-04 | Admin reads, updates or archives a foreign-organization project | 404 | PASS |
| API-05 | Manager reads a project in their organization | 200 | PASS |
| API-06 | Manager updates a project in their organization | 200 | PASS |
| API-07 | Manager archives a project in their organization | 200 | PASS |
| API-08 | Manager reads, updates or archives a foreign-organization project | 404 | PASS |
| API-09 | Member attempts to archive a project | 403 | PASS |
| API-10 | Member visibility for assigned and unassigned projects | Assigned: 200; unassigned: 404 | PASS |
| API-11 | Member attempts project creation | 403 | PASS |
| API-12 | Member updates an assigned task within permitted fields | Successful | PASS |
| API-13 | Member attempts a restricted task-field update | 400 | PASS |

Additional Owner cross-organization read/update checks and project/task authorization scenarios are covered by the existing integration tests and selected manual API checks.

**Scope note:** The application does not expose a project DELETE endpoint. Project archival is the supported operation. These tests do not claim that every possible API endpoint and role combination has been exhaustively tested.

### Verification Reference

- Git commit: `8e94811`
- Commit message: `test: expand project role and tenant isolation coverage`
- GitHub Actions: Successful run confirmed after push.
- Test source: `backend/src/modules/modules.integration.test.ts`

---

**Updated Report Status:** Manual acceptance scenarios and the listed automated backend authorization checks documented.

**Overall Project Status:** Phase 2 final acceptance review is still pending. Phase 3 billing, usage tracking, audit browsing and cloud deployment requirements remain incomplete or unverified.

## 10. Updated Tenant Isolation Acceptance — 13 November 2026

A second organization was registered and used for manual tenant-isolation verification.

| ID | Test Scenario | Actual Result | Status |
|---|---|---|---|
| TEN-05 | Verify Organization A projects are hidden in Organization B | Organization A projects not visible | PASS |
| TEN-06 | Verify Organization A tasks are hidden in Organization B | Organization A tasks not visible | PASS |
| TEN-07 | Verify Organization A customers are hidden in Organization B | Organization A customers not visible | PASS |
| TEN-08 | Foreign-organization task GET and PATCH authorization | API returns 404 Not Found | PASS |

### Updated Automated Verification

| Check | Result | Status |
|---|---:|---|
| Module integration tests | 39 passed, 0 failed | PASS |
| Foreign task GET test | Passed | PASS |
| Foreign task PATCH test | Passed | PASS |
| Project tenant-isolation tests | Passed | PASS |
| Customer tenant-isolation tests (GET/PATCH) | Passed | PASS |
| Foreign customer Archive isolation test | Passed (404) | PASS |

**Updated Tenant Isolation Result:** Manual list-visibility checks and automated cross-organization authorization tests passed.

**Note:** Foreign customer GET, PATCH and Archive requests are covered by the module integration tests and return 404. These results cover the scenarios listed above, not every possible API endpoint.

---

**Updated Phase 2 Acceptance Evidence:** Tenant isolation and previously documented four-role permission scenarios verified. Final Phase 2 sign-off remains subject to review of the complete acceptance checklist.
