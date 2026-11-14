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

## Acceptance standard and result

The original PRD §8.2 says common list and dashboard queries should respond within **500 ms under local test load**. It does not specify a percentile, concurrency, dataset size, duration, or error-rate target. FlowSuite therefore adopts this **project-defined interpretation** for performance acceptance; it clarifies how this project measures the PRD target and does not change the PRD:

- P95 latency must be below 500 ms for **each** tested common list/dashboard endpoint.
- The overall error rate must be below 1%.
- P50, P99, and maximum latency are also reported for transparency; maximum latency is not the pass/fail threshold under this project-defined standard.

**Result: PASS under the project-defined standard**, based on the existing 10-client concurrent benchmark. All seven endpoint P95 values in the Results table are below 500 ms. The overall error rate was 0/4,551 = **0%**, below 1%; all 4,551 requests returned HTTP 200.

This does not mean every request completed within 500 ms. Every endpoint's maximum latency exceeded 500 ms; the observed maximum was **983.833 ms** (Tasks). The per-endpoint maxima and combined P50/P95/P99/maximum (123.440/184.107/253.821/983.833 ms) are retained above. Under a separate strict-maximum interpretation the run would not pass, but that is not the project's adopted standard.

The profile used 10 concurrent authenticated clients, a 10-second warm-up, a 60-second measurement window, and round-robin requests across seven endpoints using one authenticated Owner token. This measures concurrent read traffic, not role diversity. Repeat after material query, middleware, or database changes and record the host profile; keep Stripe out of load testing.

The prior sequential run is retained at [`api-benchmark-2026-11-13T17-14-49-919Z-6194e1b0e04989fa92f097c3e23dd9db.md`](./performance/results/api-benchmark-2026-11-13T17-14-49-919Z-6194e1b0e04989fa92f097c3e23dd9db.md); this concurrent run's raw requests and metadata are in [`api-benchmark-2026-11-13T18-08-29-390Z-7173a0e216ec92751019ad6681944491.md`](./performance/results/api-benchmark-2026-11-13T18-08-29-390Z-7173a0e216ec92751019ad6681944491.md) and its matching JSON.
