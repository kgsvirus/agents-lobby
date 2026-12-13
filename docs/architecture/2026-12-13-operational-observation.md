# Operational observation record - post-deployment baseline

Date: 2026-12-13 (snapshot at 00:19 +08)

Window: 2026-12-12 23:29:30 +08 (OPS-05 cutover) to 2026-12-13 00:19 +08
(reporting cutover 23:40:56 +08). About 50 minutes. This is a baseline, not a
verdict on long-run behaviour.

Method: read-only only. `.data/supervisor.log` parsed by timestamp, `.data/dev.db`
queried read-only, `GET` on `/api/ready`, `/api/health` and the reporting
endpoints. No new monitoring, no scheduled polling, no writes.

Corrected 2026-12-13 00:37 and 00:42 +08 after independent review: the probe-failure
recurrence and the request counts were recomputed; every total now states its
cutoff time.

## Baseline state

| Item | Value |
|---|---|
| Canonical commit | `673bfe1` (detached), clean |
| Branch tip | `fe1d540` (docs-only ahead of canonical) |
| Listener | pid 31424 on 127.0.0.1:3005 |
| `/api/ready`, `/api/health` | 200, 200 |
| Supervisor task | Running |
| Database | 17 migrations, integrity ok, foreign keys 0 |

## Supervisor and reliability

28 supervisor lines through 16:34Z since the first cutover; the server's own JSON lines are
written to the same file and counted separately.

- 15:29:30Z old child exited (code 3221225786) during the cutover; restart attempt 1.
- 15:29:50Z child pid 23976 started, watching readiness.
- 15:32:05Z and 15:32:15Z readiness failed 1/2 then 2/2 during the integrated
  build - a genuine >5 s stall, not a boot race. Child SIGTERMed (not SIGKILLed),
  pid 24284 started 15:32:16Z.
- 15:33:25Z and 15:34:25Z single 1/2 probes on pid 24284; neither repeated.
- 15:39:52Z cutover for the reporting deployment; child pid 31424 started
  15:40:56Z.
- 16:18:03Z a 1/2 probe on pid 31424. It had not repeated at the 00:19
  snapshot, but by 16:34Z it had recurred almost every minute at :03/:04
  (16:18-16:28, then 16:34, 16:36, 16:37), always 1/2, never 2/2, never a restart.

Totals for 15:29:30Z-16:18:05Z: **0 SIGKILL**, 1 restart (correct, from two
genuine failures), 3 child starts (two of them deliberate cutovers), 5
readiness-failure lines, no `attempt 2`, no give-up, no probe-timeout line. At
16:34Z the same totals are 28 supervisor lines and 16 readiness-failure lines;
SIGKILL 0, restarts 1, child starts 3.

Evidence on the recurring 1/2: at each failure no `/api/ready` request reached
the server. Every readiness request the server did receive since the cutover
completed 200 in well under a second (example 14 ms at 16:18:04Z; none above
1 s), and the child answered the next probe normally. The probe therefore did
not reach the server, and the swallowed error means the cause is unlogged; the
15:32 failures share that signature, so neither proves a slow read. The child
was healthy throughout. Impact so far: none - two consecutive failures
would restart the child. The caught error is not logged, so the exact cause
cannot be pinned from the current logs.

Interpretation: the stale-timer kill (17 occurrences in the preceding history)
did not recur; per-child failure isolation holds (a lone 1/2 does not carry to
the next probe cycle); genuine failure detection still works.

## API health

At the snapshot cutoff (16:19:30Z): 312 incoming and 306 completed request lines
(the other six are `/api/events` SSE streams that never complete), plus three
`Server listening` lines. All 306 completions returned 200; 0 error-level lines;
0 non-200. 290 of the incoming requests are the supervisor's 10 s readiness
poll (two off-grid requests at 15:41:38Z and 15:42:10Z fit the live-verification
burst); the remainder is the UI, three portfolio reads, one scrums read and
`/api/messages`.

## Reporting consistency

| Project | Portfolio tasks | Report tasks | Blocked | Review queue | Consistent |
|---|---|---|---|---|---|
| Agents-Lobby | 1 | 1 | 0 / 0 | 0 / 0 | yes |
| TaskFlow | 0 | 0 | 0 / 0 | 0 / 0 | yes |
| second-project | 0 | 0 | 0 / 0 | 0 / 0 | yes |

Portfolio visibility: human and boss see all three registered projects; the Mani
agent sees Agents-Lobby only. No write path exists in the reporting module.

## Adoption and usage

- Tasks: 1 (the pilot task, Done, revision 3, approved by Nia on 2026-12-11);
  last task event 2026-12-11T18:47:26Z.
- Backlog items 0, sprints 0, sprint items 0, retrospectives 0, sprint reviews 0,
  task dependencies 0, bypass authorizations 0, escalations 0, rounds 0.
- Lobby messages: last message is this human-to-boss instruction
  (2026-12-12T16:17:33Z); no project-agent traffic in the window.
- The coordination tables hold transport bookkeeping from earlier phases
  (1322 delivery rows), not live agent workflow.

Conclusion: there is no evidence yet of genuine workflow friction, because there
is no agent workflow traffic in this window. Adoption is the open variable, not
quality.

## Classification

- **Confirmed defects:** none in the window.
- **Accepted limitations observed:** the 5 s readiness boundary (one correct
  restart under build load); periodic 1/2 probe failures at the minute boundary
  that never escalate and cause no restart (see the evidence above: the probe
  does not reach the server and the cause is unlogged); 35-45 s detection for a
  child that hangs right after spawn; fixed 20 s startup grace; no dedicated
  test for the force-kill branch.
- **Governance decisions pending:** OD-1 (agent self-assignment and handoff),
  OD-2 (agent QA approval authority), OD-3 (notification policy), OD-4
  (escalation and cross-project allocation). The successful pilot and these
  deployments are not approval of any of them; Universal Coordination Rules
  remain draft.
- **Potential improvements without sufficient evidence** (do not act on these):
  the supervisor swallows the probe error (`catch { return false }`), so a
  recurring 1/2 cannot be diagnosed - logging the cause is one line and needs
  authorization; probe timeout equals the SQLite busy timeout; the portfolio
  costs one full project report per visible project; the stale list is limited
  to `updated_at`; the ghost-agent empty-portfolio case is covered by an
  automated test only.

## Phase status

| Phase | Status |
|---|---|
| Phase 0 | Complete |
| Phase 1 | Deployed; human browser acceptance pending |
| Phase 2 | Mechanics validated; operational adoption continues |
| Phase 3 | Reporting deployed |
| Phase 4 | Read-only portfolio reporting deployed |
| Phase 5 | Partial; recurrence and trend analysis need operational history |

## Follow-up

The next checkpoint is human-triggered; no polling was introduced. At that point
compare against this baseline: SIGKILL count, restart count, 1/2 readiness lines
(and whether the minute-boundary recurrence continues, widens or stops),
error-level lines, portfolio-versus-report consistency, and adoption counts
(tasks, backlog, sprints, approvals, reviews).

## Checkpoint 2: 2026-12-13 01:00-01:10 +08

State at the checkpoint: canonical `673bfe1` (detached, tracked clean, 14 pre-existing untracked
docs), branch tip `b22bcea` (docs-only), listener pid 31424 with the chain
started 23:40:56, `/api/ready` and `/api/health` 200, task Running, database 17
migrations / integrity ok / foreign keys 0, tasks 1, approvals 1, backlog and
sprints 0.

### OPS-06: what changed

New findings are appended; the baseline text above is preserved as written.

- The recurrence did not stop at 16:37Z: one more failure at 16:45:04.947Z, 18
  in total since deployment, then **none for the 35 minutes to 17:20Z**, while
  the server kept writing delivery rows (16:47:59Z, 17:04:59Z). Three of the 18
  are from the OPS-05 window (15:32:05Z, 15:33:25Z, 15:34:25Z); the other 15
  belong to the reporting child pid 31424 and run 16:18:03Z-16:45:04Z.
- For the reporting child the failures are isolated: one single 1/2 per event,
  minimum spacing 60.0 s, no 2/2, no restart, no child exit, no SIGKILL. None
  falls within 20 s of a child start, so startup grace is not involved. The
  single 2/2 and the restart in the wider window are the pre-reporting
  15:32:05Z/15:32:15Z pair already documented in the baseline.
- **Refinement of the baseline:** for the 16 failures that show this shape
  (15:33:25Z, 15:34:25Z and the 14 between 16:18Z and 16:37Z) the failing probe's
  request is not absent - it reaches the server 0.12-0.64 s
  after the abort, on the same keep-alive port as the previous probe. The abort
  fires exactly 5.0 s after the request was sent, so the supervisor's timer ran
  on schedule; the child did not parse those requests for about 5.1-5.6 s. Two
  failures do not fit that shape and are named: at 16:45:04Z the request arrived
  0.003 s **before** the abort (a 4.997 s stall), and at 15:32:05Z no request
  arrived at all - that stalled child was SIGTERMed by the 2/2 restart before it
  served the probe.
- **Mechanism evidence (not proof):** `.data/dev.db` runs `journal_mode=delete`,
  `busy_timeout=5000`, `synchronous=FULL`, so readers and writers serialize and a
  synchronous database call can park the event loop for the full 5 s. The server
  runs two 60 s synchronous sweeps whose tick phase matches the failure times
  (`chat.sweepReplies` and `correlation.reconcile`, `server/src/app.ts:186,445`),
  and captured-message delivery rows carry the same :59 phase (16:19:59Z,
  16:23:59Z, 16:39:59Z, 16:45:59Z, 17:04:59Z; rows are per message, not per
  minute). The only external database access visible in this session's records
  was read-only inspection by this session and its QA reviewer; the failures
  occurred in those minutes and stopped when they did. That correlation is a
  hypothesis, not proof.
- **Historical context (new):** the same signature runs through the whole
  archived log - 427 single 1/2 lines over four days (12-09: 12, 12-10: 285,
  12-11: 98, 12-12: 32) in long bursts (e.g. 00:00-00:33, 04:12-04:46 and
  13:40-14:37 on 12-10). There are 18 pairs of failures under 20 s apart, but
  all 18 straddle a restart and the second failure lands 0.7-4.9 s after a child
  start, so they are restart artifacts, not evidence of two stalls for one
  child; under the current 20 s grace such a second failure would not count.
  OPS-05 removed the stale-timer kill, not this stall.
- **Not identified:** which connection or statement held the lock, or why the
  wait lasted seconds. That is invisible in the current logs, and the swallowed
  probe error would only restate the timeout.
- **Impact:** no restart in the reporting child. It was not serving for ~5 s in the affected
  minutes; outside them every probe completed 200 (max 155.5 ms), and the window
  carried no other traffic that could show user-visible impact.

### Supervisor safety review

- The failure counter resets on every successful probe, and in the reporting
  child the failures are never adjacent (minimum spacing 60.0 s); the one
  10.029 s pair at 15:32 belongs to the pre-reporting window and to the restart
  it caused. So two losses cannot accumulate into a 2/2 without two stalls
  inside about 20 s.
- Probe interval 10 s, probe timeout 5 s, startup grace 20 s, failure limit 2,
  backoff and bounded give-up are all unchanged; the per-child identity gate and
  the timer clear/re-arm from OPS-05 remain in the deployed code.
- Restart risk is unchanged and low, not zero; no restart has occurred since the
  reporting cutover.

### Adoption

No agent workflow traffic: last task event 2026-12-11T18:47:26Z, tasks 1,
approvals 1, backlog/sprints/sprint items/reviews/retrospectives/dependencies 0.
Messages since the baseline are only human-to-boss conversation rows. Portfolio
and project report agree for all three projects. No agent attempted work and was
refused, so there is no friction evidence either way - the absence is lack of
use, not a defect.

### Decision

Observe further (A). The failure class is established (timeout after a
server-side stall), no restart has been indicated in the reporting child, and
probe-error logging would only restate the timeout, so no supervisor change is
justified now. If the pattern returns, the useful instrument is server-side
(event-loop lag or sweep duration), which is a separate change and needs its own
authorization.

## Checkpoint 3: 2026-12-13 02:15 +08 (OPS-06 quiet)

Zero supervisor lines between 16:45:05Z and 18:15Z - 89 minutes with no
readiness failure, no restart, no child exit and no SIGKILL. No consecutive
failure, no availability impact and no new evidence; the anomaly has not
returned. Classification and evidence remain as recorded in checkpoint 2. Next
checkpoint stays human-triggered.

## Checkpoint 4: 2026-12-13 03:25 +08 (OPS-06 recurrence with restarts)

The anomaly returned under heavy local build/test load, and this time it
reached 2/2 and restarted the canonical child three times:

- 19:01:11Z and 19:01:21Z 1/2 then 2/2 -> restart, child pid 14572.
- 19:09:51Z and 19:10:01Z 1/2 then 2/2 -> child pid 26616.
- 19:15:22Z-19:24:22Z one 1/2 per minute, then 19:24:32Z 2/2 -> child pid 9560.

In every case the child was SIGTERMed (no SIGKILL), restarted after the 1 s
attempt-1 delay, and served 200 again; the database was not written by any of
these events. The window coincides with `next build` and 900-test runs in an
isolated worktree (separate database, same host), which is exactly the load
class the documented 5 s probe boundary describes: a synchronous database call
or a CPU-starved event loop that outlasts the probe.

Supervisor protections held as designed (bounded attempt 1 restarts, identity
gate, no stale-timer kill). Impact: three short restarts of a healthy child,
no data change and no observed user-visible failure (no project traffic in the
window).

This is the first time the accepted limitation produced actual restarts on the
deployed release. OPS-06 stays open. The useful next instrument is server-side
(event-loop lag or sweep duration), which the owner has not authorized; the
recommendation stands at observe-and-record until it is.

## Checkpoint 5: 2026-12-13 04:20 +08 (load-induced restarts continue)

After the OD-1 deployment the supervisor restarted the canonical child three
more times while independent QA ran the 117-file suite on the same host:

- 19:54:41Z: child exit at the deployment stop (STATUS_CONTROL_C_EXIT) - the
  controlled cutover, not a fault; the release child started 19:56:18Z.
- 20:07:44Z 1/2, 2/2 -> restart, child pid 6668.
- 20:10:14Z 1/2, 2/2 -> child pid 23776.
- 20:14:44Z 1/2, 2/2 -> child pid 12512 (current).

Each restart is the designed path (SIGTERM, attempt 1, child healthy after);
there was no SIGKILL and no data change. The pattern is now clearly tied to
host CPU contention from local builds/tests - the canonical server shares the
machine with worktree builds. It is the same 5 s probe boundary documented in
OPS-06, not a new defect.

Consequence for operations: do not run full suites or production builds on this
host while the canonical runtime must stay untouched, or accept these restarts.
A durable fix would be either isolating the runtime host or raising the probe
tolerance (a deliberate reliability trade-off), and remains an owner decision.

## Checkpoint 6: 2026-12-13 05:00 +08 (ACM deployed, first agent lifecycle)

- Deployment of 341427a (18 migrations) and the web-only follow-up f19a6e8.
  Runtime healthy after the cutover: ready/health 200, listener 24156, database
  18 migrations, integrity ok, FK 0.
- Supervisor restarts continued while local builds/tests ran: 20:07:44Z,
  20:10:14Z, 20:14:44Z, 20:43:06Z (2/2 -> SIGTERM -> attempt 1). The 20:44:20Z
  child exit was the controlled deployment stop. Every restart was bounded, no
  SIGKILL, and the child served 200 again; OPS-06 stays open and is still tied
  to host load, not to a product regression.
- OPS-08 is validated: delivery id 1 was accepted in 48 ms, the Mani agent
  processed it in 93.7 s, commented three findings, set implementation_ref
  341427a and moved the task to For approval. Approval was bound to revision 2
  and the task completed through the Done gate; the backlog item is done and
  the sprint closed with a review, retrospective and action.
- The agent finding (Coordination panel showed all registry agents in a project
  view) was real and is fixed in f19a6e8 with a regression test.

## Checkpoint 7: 2026-12-13 07:12 +08 (terminal fix deployed, OPS-06 diagnosed as event-loop block)

- Released `7ba3403`: delivery to a Done task is refused with 409 `task_terminal`
  and writes no delivery row or prompt; the Coordination picker excludes Done
  tasks. TaskFlow path normalized to an absolute path. Runtime ready/health 200,
  listener 31112, 18 migrations, integrity ok, no data lost.
- OPS-06 bounded diagnostic: `/api/health` (which does not touch the database)
  stalled 6.45 s at 22:54:37.7-22:54:44.2Z and 6.19 s at 22:55:37.7-22:55:43.9Z.
  The server request log has no arrival line at all inside those windows and the
  first request after the gap completes in under 1 ms, so requests were not
  served: the main thread was blocked. A database-only lock cannot explain a
  stalled health route. The supervisor shows a 1/2 -> 2/2 restart at 22:53:20Z
  (child 20816) but no failure during the two stalls; the probe and the server
  share this host, so client starvation cannot be fully excluded without a
  second witness.
- Root cause is not established by existing logs. OPS-06 stays open. Next
  instrument, if authorized: server-side event-loop lag (monitorEventLoopDelay
  histogram, logged per minute) plus the supervisor probe send/abort timestamps.
  Do not raise timeouts or suppress failures.

## Checkpoint 8: 2026-12-13 09:36 +08 (first readings from the OPS-06 instrumentation)

- The event-loop monitor produced two lines after the 09:32 restart, one minute
  apart:

  ```
  [diagnostics] event loop lag max=6778ms p99=19ms p50=16ms   (2026-12-13T01:33:13.790Z)
  [diagnostics] event loop lag max=6698ms p99=19ms p50=16ms   (2026-12-13T01:34:13.801Z)
  ```

- Shape: a single ~6.7 s block inside each minute, with p50 16 ms and p99 19 ms
  either side. That is not sustained lag; it is one long synchronous stall per
  minute, and it matches the pre-instrumentation /api/health stalls (6.19 s and
  6.45 s, also ~59 s apart).
- What it does not yet show: the request log for the same window has no gap. The
  readiness probe completed every 10 s at 13-15 ms across 01:33:00-01:35:00Z,
  including 01:33:12.437Z and 01:33:22.441Z around the first diagnostics line.
  So either the block happened in a window with no arriving request, or the
  process (not the loop) was throttled and the histogram attributed it to lag.
  The monitor cannot separate those two yet.
- Next measurement, not yet made: log the monitor interval's own wall-clock
  duration next to the lag reading (expected 60000 ms), and record the probe
  timestamp immediately after the diagnostics line. A short interval with a
  large max means the loop was blocked; a long interval with a large max means
  the process was throttled. OPS-06 stays open until that is separated.

## Checkpoint 9: 2026-12-13 10:30 +08 (OPS-06 separated and traced, sprint #2)

- The interval field settled the question checkpoint 8 left open. On pid 28112:

  ```
  max=6845ms p99=19ms p50=16ms interval=60011ms
  max=6291ms p99=16ms p50=16ms interval=60003ms
  ```

  The timer fired on time (60.011 s, 60.003 s) while the loop maximum inside the
  interval was 6.3-6.8 s. A throttled process would delay the interval; it did
  not. The main thread was blocked, once per minute, for about 6.3-6.8 s.
- Cause, traced by the product-architect agent and verified by independent QA:
  the 60 s coordination reconcile sweep (`server/src/app.ts:468`) runs two
  synchronous phases on the main thread. `reconstructMissing` lists every
  message with no limit and calls `listByMessage` + `refreshMessageProjection`
  per message, and `coordination_deliveries` has no `message_id` index, so each
  call is a full scan (O(messages x deliveries) per minute).
  `correlateSessionRows` opens the OpenCode database read-only per call.
  Correlation check: diagnostics lines appear in the minutes when a new message
  exists and are absent in minutes without one.
- Remediation is task #14 (message_id index, set-based reconstruction, one
  OpenCode open per sweep, phase timings first). OPS-06 stays open until that
  lands and the lag drops; no timeout, health check or restart was weakened.
- Sprint #2 evidence and its disclosed process error (sprint completed before the
  items were marked done, so its outcome row reads 0 completed / 3 carried):
  `2026-12-13-sprint-2-record.md`.

## Checkpoint 10: 2026-12-13 11:05 +08 (OPS-06 resolved, sprint #3)

- The reconcile sweep was de-blocked and deployed as `12fe263` (migration 0018,
  `idx_coord_message`). Measured on a real-database copy: 6719-7092 ms before,
  116-130 ms after. `EXPLAIN` uses the new index.
- After the deploy the monitor wrote zero diagnostics lines across ten
  consecutive 60 s intervals with 64 requests. Before the fix the same monitor
  wrote a line every minute at 6.3-6.7 s. Silence means no interval reached the
  500 ms threshold.
- Falsifier for silence-as-evidence: the monitor code is unchanged from the build
  that emitted lines, it is unit-tested, and the process was restarted from the
  merged commit on the same host. Same code, different behaviour.
- OPS-06 is resolved: the block is gone and its cause (per-message scans with no
  message_id index, plus a per-call OpenCode connection) is fixed. The monitor
  stays in place; a future line above 500 ms reopens the question with evidence.
- Sprint #3 record, including the boss merge-order mistake and the human-token
  attribution: `2026-12-13-sprint-3-record.md`.
