# Operational observation record - post-deployment baseline

Date: 2026-12-13 (snapshot at 00:19 +08)

Window: 2026-12-12 23:29:30 +08 (OPS-05 cutover) to 2026-12-13 00:19 +08
(reporting cutover 23:40:56 +08). About 50 minutes. This is a baseline, not a
verdict on long-run behaviour.

Method: read-only only. `.data/supervisor.log` parsed by timestamp, `.data/dev.db`
queried read-only, `GET` on `/api/ready`, `/api/health` and the reporting
endpoints. No new monitoring, no scheduled polling, no writes.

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

17 log lines since the first cutover (supervisor events plus server output).

- 15:29:30Z old child exited (code 3221225786) during the cutover; restart attempt 1.
- 15:29:50Z child pid 23976 started, watching readiness.
- 15:32:05Z and 15:32:15Z readiness failed 1/2 then 2/2 during the integrated
  build - a genuine >5 s stall, not a boot race. Child SIGTERMed (not SIGKILLed),
  pid 24284 started 15:32:16Z.
- 15:33:25Z and 15:34:25Z single 1/2 probes on pid 24284; neither repeated.
- 15:39:52Z cutover for the reporting deployment; child pid 31424 started
  15:40:56Z.
- 16:18:03Z one 1/2 probe on pid 31424, no repeat, no restart.

Window totals: **0 SIGKILL**, 1 restart (correct, from two genuine failures),
3 child starts (two of them deliberate cutovers), 5 readiness-failure lines in
three isolated incidents, no `attempt 2`, no give-up, no probe-timeout line.

Interpretation: the stale-timer kill (17 occurrences in the preceding history)
did not recur; per-child failure isolation holds (a lone 1/2 does not carry to
the next probe cycle); genuine failure detection still works.

## API health

- 612 request log lines, 306 completed responses, **all 200**; 0 error-level
  lines; 0 non-2xx responses.
- Traffic is dominated by the supervisor's 10 s readiness poll (290 requests);
  the rest is the UI, three portfolio reads, one scrums read, `/api/events` SSE
  and `/api/messages`.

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
  restart under build load); 35-45 s detection for a child that hangs right
  after spawn; fixed 20 s startup grace; no dedicated test for the force-kill
  branch.
- **Governance decisions pending:** OD-1 (agent self-assignment and handoff),
  OD-2 (agent QA approval authority), OD-3 (notification policy), OD-4
  (escalation and cross-project allocation). The successful pilot and these
  deployments are not approval of any of them; Universal Coordination Rules
  remain draft.
- **Potential improvements without sufficient evidence** (do not act on these):
  probe timeout equals the SQLite busy timeout, so one busy read can count as a
  failure; the portfolio costs one full project report per visible project; the
  stale list is limited to `updated_at`; the ghost-agent empty-portfolio case is
  covered by an automated test only.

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
compare against this baseline: SIGKILL count, restart count, 1/2 readiness lines,
error-level lines, portfolio-versus-report consistency, and adoption counts
(tasks, backlog, sprints, approvals, reviews).
