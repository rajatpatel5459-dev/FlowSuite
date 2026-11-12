
# FlowSuite — Manual Acceptance Test Report

**Project:** FlowSuite  
**Testing Date:** 12 November 2026  
**Environment:** Local Docker Compose  
**Status:** Manual acceptance checks completed for tested scenarios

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
