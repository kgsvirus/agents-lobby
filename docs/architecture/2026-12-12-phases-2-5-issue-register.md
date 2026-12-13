# Phases 2-5 - issue register

Date: 2026-12-12

Concise index of issues found while delivering Phases 2-5. Detailed evidence is in
`2026-12-12-phases-2-5-program-record.md` (sections named below) and the Phase 1
documents. Dispositions: **fixed** (verified), **accepted** (intended/ tolerable),
**deferred** (known, not now), **owner** (needs an owner decision),
**open observation** (tracked by the operational observation record).

| ID | Issue | Evidence | Impact | Blocks phase | Disposition | Follow-up |
|---|---|---|---|---|---|---|
| P2-01 | Assignment does not notify the agent; discovery is pull-only | Pilot step 3; program record P2 | Agent must be told or must poll at turn start | No | accepted | Revisit only if real use shows missed work (owner, OD-3) |
| P2-02 | `developer` role has no `assign`, so agents cannot self-claim or hand off | `/api/tasks/meta` for Mani: read,update,move,comment | Human must assign; agent-to-agent handoff impossible | No | owner (OD-1) | Grant `assign` per role, or keep human-driven |
| P2-03 | A completed task with approval audit cannot be deleted | `DELETE /api/tasks/1` -> 409 `task_has_approval_audit` | Pilot task #1 stays in Done permanently | No | accepted (audit by design) | Keep as pilot record |
| P2-04 | Submitting `implementation_ref` bumps `revision` and invalidates prior approvals | Pilot revision 1 -> 2 -> 3 | Agents must expect re-approval after evidence | No | accepted (revision binding) | Documented for agent authors |
| P2-05 | Dependency-gated moves are refused with a structured blocker | Validation 2: 409 `blocked_by_dependency` with blocker ids | None; works as designed | No | accepted | - |
| P3-01 | Project report had no task-level operations (work in progress, blocked, review queue, stale) | Pre-change `ScrumsReport` fields; program record P3 | Operators could not see active work state from reports | No | **fixed** | `operations` section added, tested |
| P3-02 | `stale` is a wall-clock age derived from `updated_at`, not a stored fact | `#operations` implementation | Can only say the row has not been written; may lag a real pause | No | accepted (documented) | Revisit if a heartbeat is ever stored |
| P3-03 | Activity feed is bounded (100) and `last_activity` is `activity[0]`, not a heartbeat | `ACTIVITY_LIMIT`, portfolio mapping | `last_activity` is "newest recorded event", not liveness | No | accepted (documented in UI and portfolio gaps) | - |
| P3-04 | Agent availability could not be measured at the time: the registry held sessions, not liveness | Registry has sessions, not liveness | Workload-by-agent was shown as assigned tasks, never as presence | No | **superseded 2026-12-13** | ACM reads presence from live OpenCode sessions (`live`/`unavailable`/`unknown`, newest 300 sessions) and the Coordination panel shows it; workload remains assigned tasks. Nothing is inferred from configuration |
| P4-01 | No cross-project view existed; reports required one project | Pre-change reporting routes | Boss had to open projects one by one | No | **fixed** | `GET /api/reporting/portfolio`, membership-scoped |
| P4-02 | Portfolio builds one full project report per visible project | `portfolio()` loops `scrums()` | Linear query cost in project count | No | accepted (`shortcut:` in code) | Add a compact aggregate if projects grow past a few dozen |
| P4-03 | Cross-project reassignment/resource allocation is not implemented | No endpoint or authority | Portfolio is read-only; no resource moves | No | owner (OD-4) | Requires an authority decision, not code |
| P5-01 | No historical volume yet (1 synthetic lifecycle drill, 1 gate validation) to support trend or estimation metrics | `reporting` data: tasks 1, approvals 1 | Recommendations must stay qualitative | No | accepted | Revisit after real usage accumulates |
| P5-02 | Recurring-blocker detection has no recorded blocker reason | Blockers are dependency gates + comments | Cannot cluster blocker causes | No | deferred | Needs a structured blocker reason (owner decision) |
| OPS-01 | F-1: 18 h with 0 readiness failures, then the machine slept 06:22-20:26 and the repetition trigger restored the service at 20:29 | supervisor log; Kernel-Power 131; task LastRunTime | Durability fix proved on the exact failure mode that caused the original outage | No | accepted (positive) | Complete the 24 h note in the closure record |
| OPS-02 | A full-suite run before `web/out` exists fails `ui-static`, by design of that test | Phase 2-5 gate run | Test ordering, not a defect | No | accepted | Build the web export before the suite when the worktree is fresh |
| OPS-03 | Human browser acceptance of the Phase 1 panels is still pending; browser tools are denied to the boss agent | Phase 1 closure record | Phase 1 human acceptance not granted | No (program work proceeds) | pending human | Human runs the five-area checklist |
| OPS-04 | The Phase 1 deployment runbook omitted the frontend static-export step | Deployment of 2026-12-12 served a stale UI until rebuilt | Would ship a stale UI on the next deploy | No | **fixed** (doc) | `2026-12-12-phase-1-deployment-runbook.md` |
| OPS-05 | Supervisor killed healthy children: (a) the SIGKILL timer in stopChild dereferenced the mutable child, so it killed the replacement spawned inside the 5 s grace; (b) probes started at birth, so two probes could land during a slow tsx boot; (c) the failure counter leaked across children | Canonical log: 17 stale-timer SIGKILLs 2.9-4.1 s after SIGTERM on 1-2 s-old replacements (2 on 12-09, 11 on 12-10, 1 on 12-11, 3 on 12-12); startup failures 0.8-7.5 s after spawn; the 13:27:16 2/2 had one own probe. Boot times median 3.2 s, p90 11.9 s, max 12.8 s | Up to ~30 s unavailability and restart churn under load | No | **fixed**, deployed 2026-12-12 at `974aeb3`, then carried in the integrated `673bfe1` | See `2026-12-12-ops-05-supervisor-reliability.md`: stored/cleared/identity-gated force timer, failures reset per child, 20 s startup grace; red/green tests; independent QA ACCEPT WITH NON-BLOCKING FINDINGS (F1 closed) |
| OPS-06 | Recurring readiness probe failures: one 1/2 per affected minute, 18 in total from 15:32:05Z to 16:45:04Z (15 of them in the reporting child, 16:18-16:45Z; at :03/:04 for that burst, at :05/:25 for the three OPS-05-window lines) | Checkpoint 2 (2026-12-13 01:07 +08): for the 16:18-16:37Z failures the request is not missing, only delayed - it reaches the server 0.12-0.64 s after the 5 s abort on the same keep-alive port, and the abort fired on schedule, so the child served nothing for ~5.1-5.6 s. Exceptions: the 16:45:04Z request arrived 3 ms before its abort; at 15:32:05Z nothing arrived because the 2/2 SIGTERMed the child first. `.data/dev.db` runs `journal_mode=delete` with `busy_timeout=5000`; the 60 s synchronous sweeps phase-match; every readiness request the server saw returned 200 (max 155.5 ms). Archived log: 427 1/2 lines over four days, 18 pairs under 20 s, all straddling a restart and inside today's startup grace | Checkpoint 4 (2026-12-13 03:25 +08): recurrence under local build/test load escalated to three 2/2 restarts (19:01Z, 19:10Z, 19:24Z); each child was SIGTERMed, restarted at attempt 1 and served 200 again; no SIGKILL and no data change. Earlier: no restart in the reporting child and no 2/2 after 15:32Z | No | **open observation** | Checkpoint 6 (2026-12-13 05:00 +08): restarts continued under local build/test load (20:07Z, 20:10Z, 20:14Z, 20:43Z); each was a bounded attempt-1 SIGTERM restart with no SIGKILL and no data change. The 20:44Z exit was the deployment stop. Diagnostic 2026-12-13: `/api/health` (DB-free) stalled 6.45 s and 6.19 s at 22:54:37Z and 22:55:37Z; no request was served in the gap, so a blocked main thread is the mechanism, not a database-only lock. Root cause not established. **Instrumentation deployed 2026-12-13**: a once-per-minute `monitorEventLoopDelay` line when the interval maximum reaches 500 ms, plus probe duration and error name on every failed readiness line. Readings with the interval field 2026-12-13T02:03Z-02:08Z: `max=6845ms interval=60011ms`, `max=6291ms interval=60003ms` - the timer fired on time while the loop was blocked 6.3-6.8 s, so the main thread blocks, it is not throttling. **Cause traced (QA-verified)**: the 60 s coordination reconcile sweep runs synchronously on the main thread; `reconstructMissing` lists every message without a limit and calls `listByMessage` + `refreshMessageProjection` per message, and `coordination_deliveries` has no `message_id` index; `correlateSessionRows` opens the OpenCode DB per call. **Resolved 2026-12-13**: released as `12fe263` (message_id index, set-based reconstruction, one OpenCode open per sweep). Measured 6719-7092 ms -> 116-130 ms on a real-DB copy; post-deploy the monitor wrote zero lines across ten 60 s intervals with 64 requests, where it previously wrote every minute at 6.3-6.7 s (falsifier: same monitor code, restarted process). The monitor stays: a future line above 500 ms reopens it with evidence |
| OPS-07 | Portfolio had no actionable work: 1 Done task (the pilot), 0 backlog items, 0 sprints and 0 reviews across the three registered projects | Live portfolio and per-project reports 2026-12-13 02:15 +08; TaskFlow and second-project worktrees carry only tooling and doc noise (17 and 9 entries, no source edits); last task event 2026-12-11T18:47:26Z | Operational adoption cannot start from the backlog; a task could only be invented, which the operating rules forbid | No | **open observation** | Owner defines one real work item (or confirms the projects are idle); see `2026-12-13-portfolio-assessment.md` |
| OPS-08 | Agent delivery path unexercised since the pilot, so session liveness is unverified | No message sent to an agent since 2026-12-11; verifying needs a prompt send; `config/agents.json` lists 10 sessions and `role_permissions` defines their capabilities | An assignment could fail silently against a stale session; every adoption step depends on this path | No | **resolved 2026-12-13** | Verified end to end: delivery accepted in 48 ms, agent processed in 93.7 s, task evidence and completion recorded. Handoff acceptance is still test-only |
| OPS-09 | The Coordination panel rendered every registry agent in a project view while the project header counted the project team (found by the Mani agent during the first lifecycle) | Task 6 comments 2026-12-13 20:47:36Z; 10 rows vs the "5 agents" header | Misleading project-scoped reporting | No | **fixed** | Project-scoped filter in `CoordinationPanel` plus a regression test, released in `f19a6e8` (web only) |

| OPS-10 | Delivery to a Done task was accepted and prompted the assignee; the Coordination picker offered Done tasks (found by the scan: delivery id 2, task 6, 2026-12-12T22:27:46Z) | Conditional INSERT on `status <> 'Done'` plus a UI filter; 409 `task_terminal`, no row, no prompt; load-bearing API and panel tests | A completed task could be re-prompted; the delivery history looked active after Done | No | **fixed** | Released `7ba3403`; live check returns 409 and the row count stays 2 |
| OPS-11 | TaskFlow was registered with the legacy relative path `projects\TaskFlow` while other projects are absolute; path resolution depended on the working directory | `registered_projects` id 2 before the fix; registration now accepts only offered absolute paths (characterization test) | Fragile path resolution if the server ran from another directory | No | **fixed** | One-off in-place update to the absolute path at deployment; identity, membership, tasks and reports unchanged; integrity ok |

| OPS-12 | `BOARD.md` is stale: it lists six capabilities and none of the claim/sprint/backlog/review/approval/coordination routes; agents that fetch `/board.md` get an old contract | Compared `BOARD.md` with the live routes and the capability matrix on 2026-12-13 | Agents following the document can misread their capabilities and miss routes | No | **resolved 2026-12-13** | `BOARD.md` rewritten against the deployed routes, nine capabilities, the role matrix, backlog/sprint/review/approval/coordination/reporting contracts and the expanded refusal codes; it now names `PROTOCOL.md` and `docs/SCRUM-OPERATIONS.md` as the binding documents. Served live at `/board.md` from release `3981a15` |

| OPS-13 | The sprint detail (with its live controls) stayed on screen after switching project, and the Coordination delivery selection kept its task id across a switch - a human/boss could act on another project's record from the wrong view | Browser acceptance 2026-12-13: TaskFlow rendered Agents-Lobby sprint #1 with its review, retrospective and action after a switch | Cross-project data display and a wrong-project write path in the UI | No | **fixed** | Selection and edit state reset on project change in `SprintPanel` and `CoordinationPanel`; both regressions have load-bearing tests (they fail without the reset) |
| OPS-14 | The Reports portfolio footer claimed the platform has no reliable presence signal, which stopped being true when ACM shipped | Browser acceptance 2026-12-13; `ReportsPanel.tsx`; the server portfolio `gaps` carried the same stale line | Misleading capability statement in the UI | No | **fixed** | Copy now points to the Coordination panel for presence, in the panel and in the portfolio gaps |

## Owner decisions required

Consolidated decision pack (recommendation, alternatives, consequences, minimum
implementation): 2026-12-13-governance-decision-pack.md. Awaiting owner decision;
nothing below is approved.

- **OD-1** - **APPROVED 2026-12-13**: developers may claim an unassigned task in
  their own registered project (atomic, revision-bound, task event). No handoff,
  no cross-project claim, no reassignment authority.
- **OD-2** - **APPROVED 2026-12-13**: `qa-reviewer` agents may approve under the
  existing revision-bound workflow; no other agent role gains approval.
- **OD-3** - **APPROVED 2026-12-13**: pull-based assignment retained. Push is
  reconsidered only on evidence of a missed assignment or unacceptable delay.
- **OD-4** - **DEFERRED 2026-12-13**: no escalation automation, no cross-project
  allocation, no automatic priority change; read-only portfolio stays as is.

Universal Coordination Rules remain draft and unapproved; none of the above is
enabled on their basis.

## OPS-05 detail

The full record - incident evidence, root causes (stale timer, probes from
birth, failure-counter leak), the fix, red/green test discrimination, runtime
experiments and residual risks - is `2026-12-12-ops-05-supervisor-reliability.md`
in worktree `ops-05` (`fix/ops-05-supervisor`, base `cc73c43`).

Independent QA: **ACCEPT WITH NON-BLOCKING FINDINGS**. The important finding
(the first regression test killed the child externally and never armed the
timer) was fixed: the test now drives a natural 2/2 and fails on the original
code (a third child appears). QA reproduced the red/green itself and restored
the file byte-for-byte.

Remaining limitations, accepted: detection of a child that hangs right after
spawn moved from 15-25 s to 35-45 s (the price of the grace); a host that needs
more than ~30 s to boot could still be killed mid-boot; the force-kill branch
itself has no dedicated test; the identity guard is pinned by its unit test plus
one end-to-end outcome test.

The canonical supervisor still runs the unfixed code until a deployment is
authorised.
