# Historical metrics and OPS-06 instrumentation

Date: 2026-12-13. Read-only reporting work plus diagnostics. No migration, no new
table, no second event store, no capability change.

## Metrics

Computed from the stored rows only: `task_events` (moves), `task_approvals`,
`task_deliveries`, `task_blockers`, `task_handoffs`, `backlog_items`, `sprints`
and `sprint_items`. Exposed as `metrics` on `GET /api/reporting/scrums` and
rendered in the project Reports panel.

### Definitions (exact start and end)

| Metric | Start | End | Excluded |
|---|---|---|---|
| `cycle_time` | first `moved` event into `On-going` | **last** `moved` event into `Done` | tasks with no On-going or no Done move |
| `lead_time` | `backlog_items.created_at` | last Done move among the item's linked tasks | items with no Done linked task |
| `review_turnaround` | latest `moved` into `For approval` at or before the decision | `task_approvals.ts` (approved or rejected) | decisions with no recorded move before them |
| `blocker_duration` | `task_blockers.created_at` | `resolved_at` | open blockers |
| `delivery_to_ack` | `task_deliveries.created_at` | `acked_at` | deliveries never acked |
| `delivery_to_processed` | `task_deliveries.created_at` | first task event by `to_agent` after the delivery | failed transports; deliveries never processed |
| `handoff_turnaround` | `task_handoffs.created_at` | `resolved_at` | pending handoffs |
| `commitment` | recorded item outcomes across `completed` and `cancelled` sprints (`committed = completed + carried + dropped`; every closed membership counts, including an item unscheduled mid-sprint and the open items of a cancelled sprint, both recorded as dropped) | | sprints with no closed membership |

Rules applied to all of them:

- **Missing is not zero.** A missing endpoint yields no interval; an interval of
  zero is a real measurement and is kept.
- **Small samples are labelled.** Below `min_sample` (3) complete intervals
  `sufficient` is false and the UI shows the sample size instead of an average.
  This is why the numbers below are mostly "insufficient data" today.
- **Reopened tasks** are measured from the first On-going to the last Done move,
  so the reopen wait is included rather than hidden.
- **Delivery states are not mixed.** Stored states are `accepted`, `failed` and
  `acked`; `processed` is derived from a later agent event and is never written
  into the row. Ack latency and processing latency are separate metrics.
- All timestamps are the stored UTC ISO strings.
- Sample sizes are per project; projects with different recording coverage must
  not be compared.

### Live data coverage at release (Agents-Lobby)

Read from the deployed API after deployment:

| Metric | Sample | Sufficient |
|---|---|---|
| cycle_time | 2 | no |
| lead_time | 1 | no |
| review_turnaround | 2 | no |
| blocker_duration | 0 | no |
| delivery_to_ack | 0 (no delivery was ever acknowledged) | no |
| delivery_to_processed | 1 | no |
| handoff_turnaround | 0 | no |
| commitment | 1 sprint, 1 of 1 item completed | no |

The values are real: cycle time covers the two completed tasks, and delivery to
processed is the 93.7 s between the accepted delivery and the agent's first
event. They are not yet representative, and the UI says so.

**When each becomes meaningful:** cycle time and review turnaround at three
completed tasks; delivery-to-processed at three processed deliveries; commitment
at three closed sprints; blocker and handoff durations at three resolved records
of each.

### Deliberately deferred

- No throughput or velocity trend (the sample is one sprint; a rate over one
  sprint is noise).
- No per-agent performance ranking (explicitly out of scope, and workload is
  already shown in the Coordination panel).
- No prediction or scoring.
- No metric over an inferred event: nothing is back-filled.

## OPS-06 instrumentation

Server: `server/src/infrastructure/diagnostics/event-loop.ts` starts
`monitorEventLoopDelay` (10 ms resolution) at boot. Once per minute it reads the
histogram, resets it, and writes **one** line only when the interval maximum
reached 500 ms:

```
[diagnostics] event loop lag max=<ms>ms p99=<ms>ms p50=<ms>ms interval=<ms>ms
```

`interval` is the measured time between two readings, so a max far below
`interval` attributes the stall to one block rather than a throttled timer.

The timer is unref'd, nothing is written to the database, no request data is
touched, and a quiet server logs nothing. The monitor is stopped on shutdown.

Supervisor: the readiness probe now records its own duration and failure cause,
so a stall is distinguishable from a refused connection:

```
[supervisor] readiness failed (1/2) after 5001ms (TimeoutError)  <- timeout
[supervisor] readiness failed (1/2) after 2ms (TypeError)        <- refused
```

This changes no health semantics: `/api/health` and `/api/ready` are untouched,
the probe timeout and the failure threshold are unchanged, and recovery is
unchanged.

**Root cause: still not established.** The earlier evidence (a DB-free
`/api/health` stalling for 6.19-6.45 s, no request served during the gap) rules
out a database-only lock but cannot separate a blocked event loop from a starved
probe process on a shared host. The instrumentation is what settles it: the next
stall either logs a lag line (event loop blocked, with the percentile shape) or
does not (the process was kept alive while the loop still served; then the probe
path or the host was starved). **Next diagnostic trigger:** the first readiness
failure or health stall after this release - read the matching
`[diagnostics] event-loop lag` line in `.data/supervisor.log` and compare its
timestamp with the probe timings.

No timeout was raised, no health check weakened, and no supervisor restart was
suppressed.
