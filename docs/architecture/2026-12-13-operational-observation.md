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
