# Phase 4 Performance Report

Date: 13 November 2026

## Method

Ran `npm.cmd exec -- tsx scripts/performance/benchmark.ts --concurrent` from `backend/` against a randomized Compose project and verified run-specific database. The fixture contains 1 organization, 25 active members, 24 active projects, 288 tasks, 100 customers, 20 pending invitations, and one Professional subscription. It exercises seven authenticated list/dashboard endpoints at page size 100. The harness verified container labels, database name/user/server identity, and its dedicated named volume before migrations and fixture creation. No database/API ports are published; no development data is used.

## Results

| Endpoint | Requests | P50 ms | P95 ms | P99 ms | Maximum ms | Failures |
|---|---:|---:|---:|---:|---:|---:|
| Projects | 651 | 127.695 | 188.313 | 251.963 | 964.282 | 0 |
| Tasks | 650 | 145.955 | 211.491 | 286.255 | 983.833 | 0 |
| Project tasks | 650 | 121.725 | 178.901 | 268.767 | 961.747 | 0 |
| Customers | 650 | 126.762 | 187.689 | 269.101 | 970.569 | 0 |
| Members | 650 | 105.714 | 156.985 | 219.683 | 951.142 | 0 |
| Invitations | 650 | 110.465 | 166.032 | 240.107 | 961.297 | 0 |
| Dashboard | 650 | 121.126 | 178.652 | 245.191 | 958.201 | 0 |

**Actual load:** 10 concurrent clients; 10-second warm-up; 60-second measurement window; round-robin across endpoints using one authenticated Owner token; 4,551 measured requests; no retries. All 4,551 returned HTTP 200. Combined nearest-rank P50/P95/P99 were 123.440/184.107/253.821 ms; maximum was 983.833 ms. During the run, a Docker stats sample showed the isolated API at about 193% CPU and 80 MiB memory, PostgreSQL at about 34% CPU and 70 MiB; host load was not recorded.

## Acceptance interpretation

The original PRD §8.2 says common list and dashboard queries should respond within **500 ms under local test load**. It specifies no dataset size, concurrency, duration, percentile, or error-rate target.

### Proposed profile and comparison

- Profile assumption: 10 concurrent authenticated clients represent a modest local test load; one Owner token is reused so this measures concurrent read traffic, not role diversity.
- Warm-up: 10 seconds. Measurement: 60 seconds. The clients rotate across all seven endpoints and results are reported per endpoint. This profile was executed in the isolated stack above.
- Proposed acceptance interpretation: P95 below 500 ms for each endpoint and error rate below 1%, while also reporting P50/P99/max. By that proposed interpretation, all seven P95s and the 0% failure rate pass. This is not a PRD-defined or product-owner-approved percentile.
- Under a strict interpretation that every observed request must be under 500 ms, this run fails: each endpoint had an outlier maximum between 951.142 and 983.833 ms. The PRD does not say whether 500 ms is a maximum or percentile threshold.
- Repeat after material query, middleware, or database changes, with a recorded host profile. Keep Stripe out of load testing.

Formal PRD performance status remains **NOT ASSESSED** until the owner clarifies the acceptance statistic and approves a representative workload. The prior sequential run is retained at [`api-benchmark-2026-11-13T17-14-49-919Z-6194e1b0e04989fa92f097c3e23dd9db.md`](./performance/results/api-benchmark-2026-11-13T17-14-49-919Z-6194e1b0e04989fa92f097c3e23dd9db.md); this concurrent run's raw requests and metadata are in [`api-benchmark-2026-11-13T18-08-29-390Z-7173a0e216ec92751019ad6681944491.md`](./performance/results/api-benchmark-2026-11-13T18-08-29-390Z-7173a0e216ec92751019ad6681944491.md) and its matching JSON.
