# Agents-Lobby - Scrum and SDLC operating rules

Status: **approved by the human owner on 2026-12-13**; binding from this commit.
It describes the deployed platform (migration 18, terminal-delivery fix
`7ba3403` included). Rules are tagged where the distinction matters:

- **[code]** enforced by the deployed API, service or database; a violation is
  refused.
- **[policy]** an agreed working rule, enforced by operating discipline and
  review, not necessarily by code.
- **[owner]** reserved to the human owner.
- **[gap]** a known gap, cap or defect; do not assume the capability exists.

Related documents: `PROTOCOL.md` (messaging, identity, refusals),
`BOARD.md` (board/API contract),
`.opencode/agents/boss.md` (Boss behavior), the governance decision pack
(`2026-12-13-governance-decision-pack.md`, OD-1 to OD-4) and the Phase 1
acceptance checklist (`2026-12-13-phase-1-acceptance-checklist.md`).

## 1. Roles and authority

| Role | Decides | Capabilities |
|---|---|---|
| **Human owner** | Governance, permissions, registrations, OD decisions, exclusions | approve, assign, create, update, move, plan, read, comment |
| **Boss** | Portfolio priorities inside approved governance, coordination, release and deployment, approval | same as human |
| **Scrum-master** (project head) | Backlog items + sprint goal/plan, task breakdown, assignment or delivery to peer agents, project reporting; does not approve | assign, create, update, move, plan, read, comment |
| **Coordinator** | Task creation and assignment, moves, comments | assign, create, update, move, read, comment |
| **Product-architect** | Requirements (Phase 2), System Design (Phase 3), and Implementation plan (Phase 4) in `docs/superpowers/plans/`; may create backlog items but has no `plan` capability to ready them | create, update, read, comment |
| **Developer** (regular developer seat) | Implementation (Phase 5): takes simple and medium tasks; owns work and may self-claim eligible tasks; routing is the scrum-master's assignment | read, update, move, comment, claim |
| **Senior developer** | Implementation (Phase 5) for complex tasks (per the plan's complexity label and escalation condition) and failed-task takeovers; owns work and may self-claim eligible tasks; routing is the scrum-master's assignment | read, update, move, comment, claim |
| **QA reviewer** | Owns Ready for testing and Testing (Phase 6); per-criterion verdict with evidence; moves `Testing` -> `For approval` on a pass and stops there (D47: QA does not approve) | read, update, move, comment |
| **DevOps maintainer** | Deployment (Phase 7) as its own work item, and Maintenance (Phase 8); deploy evidence for QA re-verification | read, move, comment |
| **System** | Event bookkeeping | read, comment |

- **[code]** Capabilities come from the role matrix; a role-less agent has none.
  An agent acts only inside its registered project(s) on work routes; a missing
  capability or membership is refused there. Some reads are open - see section 10.
- **[policy]** Only the human owns permissions, registrations and governance.
  Boss exercises executive authority within those boundaries; Boss and Human are
  not interchangeable. **[owner]** Role, permission, registration and governance
  changes require the human.

## 2. Work item lifecycle

**Phases [code].** `GET /api/tasks/meta` returns the board's phase list as stored 0-based indices; the labels shown on the board are 1-based (index + 1):
0 Planning (Phase 1), 1 Requirements (Phase 2), 2 System Design (Phase 3), 3 Implementation plan (Phase 4),
4 Implementation (Phase 5), 5 Testing (Phase 6), 6 Deployment (Phase 7), 7 Maintenance (Phase 8).

**Backlog item [code]:** open -> ready -> done, or dropped. Item types:
`feature`, `bug`, `chore`, `research` and `deploy` - deploy work items are
created with type `deploy` and run the ops profile. Only a ready item can
be scheduled into a sprint. An item is done only when it has at least one linked
task and every linked task is Done, unless the human or Boss overrides with a
recorded reason. A drop records the time and an optional reason (stored as
`dropped_reason`); a reasonless drop stores none. The list orders by `position`
unless `sort=newest|oldest` asks for `created_at`; that order pages on the
`(created_at, id)` pair, so items sharing a timestamp still page deterministically.

**Task [code]:** To do -> On-going -> Ready for testing -> Testing -> For
approval -> Done. Every move carries `expected_status` and a forward move
requires every dependency gate. Editing a bump-matrix field (title, description,
acceptance_criteria, implementation_ref) increments the revision; ownership and
phase changes and status-only moves do not. Known limit: in a project without a
`qa-reviewer`, a move to `Ready for testing` or `Testing` keeps the current
assignee; the stage still walks, but the owner there is not a tester.

**Workflow 1:1 [code]:** One identity - a work item is a backlog item, and its
work row is the task with the same id (`task.id = item.id`); creating an item
creates its work row, and a deploy is its own item, never a task linked to the
item it deploys (`item_already_has_work_row`). Stage ownership: work starts by
moving `To do` -> `On-going` (`work_not_started`, `stage_not_allowed`);
`On-going` -> `Ready for testing` sets the phase (Phase 6 - Testing) and moves the owner
to the stage's `qa-reviewer` role - the acting `qa-reviewer` self-assigns on the
move (D52); any other mover hands to a registered `qa-reviewer` - except on the
ops profile (deploy items), which keeps its
stored phase 6 (Deployment) through Ready for testing, Testing, For approval and
Done; `Ready for testing` -> `Testing` belongs to the tester;
`For approval` is unowned and is the acceptance gate: the human owner accepts
there, with Boss as delegate (D47; supersedes OD-2). A per-criterion verdict
(`POST /api/tasks/:id/verdicts`, pass/fail with evidence) is required before `For
approval`, and an approval (`POST /api/tasks/:id/approvals`) cites `verdict_id`;
a fail verdict is a one-act rejection that records the verdict and a rejected
approval and returns the task to `On-going` for the last owner to rework. Bump
fields are `title`, `description`, `acceptance_criteria` and
`implementation_ref` only; ownership, phase and status-only moves do not bump
the revision. Acceptance wakes: a move into `Done` delivers one short Boss
prompt to the project's scrum-master (coordinator fallback, never the mover),
so an acceptance cannot leave the project idle; a failed delivery never fails
the move.

**Approval pair rule [code]:** a pair with a failed or rejected verdict (the
verdict plus the rejected approval recorded by the fail act) can never be
approved afterwards. Rework must change the artifact to make a new
revision/pair: a new `implementation_ref` (a new commit) or a bump edit to
`title`, `description` or `acceptance_criteria`. An evidence-only rework -
rerun tests, new comment, same commit - leaves the closed pair in place; a pass
verdict recorded on it is meaningless and cannot be submitted for approval
(`409 approval_rejected`). Precedent: task 121's pair rev 3 / `f17c559c` was
rejected by verdict 78, and the evidence-only rework had to be redone as a new
revision before approval.

## 3. Definition of Ready

**Backlog item:** **[code]** `project` and `type` are required at creation; a
non-empty acceptance criterion is required before the item can be marked ready
(creation itself allows none). **[policy]** a meaningful description; estimate
optional.

**Task [policy]:** a clear title, description with acceptance criteria, project,
assignee (or an explicit self-claim target), and the implementation context
needed to start; plan tasks follow the format below. A task without acceptance
criteria is not ready; do not start work on it.

**Implementation plan task format [policy]:** every task in an implementation
plan has:

- ONE deliverable - the single outcome the task ships;
- explicit acceptance criteria;
- a verification command or procedure that proves the criteria;
- its dependencies (other tasks or `none`);
- a complexity label: `simple` | `medium` | `complex`;
- an escalation condition: "needs a senior when ..." or `none`.

The complexity label is plain text in the plan task line and in the task
description. It is NOT a new board field - the platform has type, estimate and
tags only, and this rule adds no schema or API change. Notes for routing: a task
touching migrations, concurrency, cross-module refactors or ambiguous acceptance
criteria is complex by default.

Do not over-split: a task must be independently understandable and verifiable.
If splitting would add more coordination than implementation, keep one task and
mark its complexity honestly.

Worked example - replace the broad task "implement X and fix Y" with:

- "Add X parser" - deliverable: parser module; acceptance: inputs parse as
  specified; verification: targeted parser tests pass; dependencies: none;
  complexity: simple; escalation: none.
- "Wire X parser into the API" - deliverable: API uses the parser; acceptance:
  endpoint returns parsed output; verification: API tests pass; dependencies:
  X parser; complexity: medium; escalation: none.
- "Fix Y regression in the X path" - deliverable: Y scenario passes;
  acceptance: regression test green; verification: regression and full suite
  pass; dependencies: X parser and API wiring; complexity: complex; escalation:
  needs a senior when the fix touches migrations, concurrency or a cross-module
  refactor.

## 4. Definition of Done

- **[code]** Approval bound to the task's exact revision and
  `implementation_ref_norm`; dependencies satisfied; Done only through the move
  gate; refusals `approval_required`, `approval_rejected`, `approval_stale`.
- **[policy]** `implementation_ref` set to the commit or artifact that contains
  the work; evidence in a task comment; tests and builds reported; the
  implementer never marks its own work Done because coding finished.
- **[code]** A developer cannot approve (no `approve`); self-approval by the
  assignee or creator is refused even when the role allows approval.
- **[code]** A backlog item completes only when it has at least one linked task
  and every linked task is Done; otherwise completion is refused
  `item_not_completable`. The human or Boss may override with a recorded reason.
- **[policy]** The sprint is closed with a review and retrospective.

## 5. Sprint rules

- **[code]** One active sprint per project: starting a second answers
  `sprint_already_active`. Adding items to a *planned* sprint is allowed while
  another sprint is active; only a second active sprint is refused.
  **[policy]** Keep one active sprint deliberately.
- **[code]** The sprint list is `number ASC` unless `sort=newest|oldest` asks for
  `created_at`; that order pages on the `(created_at, id)` pair, so sprints
  sharing a timestamp still page deterministically. `limit` bounds either order.
- **[code]** A sprint needs a name and a non-empty goal; it starts only with at
  least one scheduled item, and every scheduled item must still be `ready`.
  Readiness is rechecked at start: an item done or dropped after it was scheduled
  refuses the start `sprint_items_not_ready` and the sprint stays `planned`.
- **[code]** Terminal sprints accept one immutable review and one retrospective;
  retrospective actions carry an owner and a status and may be deleted; the
  deletion is audited on the event stream as `sprint.retro_action.deleted`, and
  a backlog item the action produced stays. The records themselves stay
  immutable.
- **[policy]** Sprint review and retrospective are mandatory for every completed
  sprint. Dates are planned; actual start/end are timestamps. Carryover is
  recorded, never invented.

## 6. Assignment and delivery

- **[policy]** Fan out by the dependency graph: the scrum-master reads the plan's dependency map or each task's Dependencies line and the board gates, then assigns and delivers every unblocked task to an idle agent of the matching role at once (regular developer seats for simple and medium tasks, senior seat for complex tasks). Task numbers are not an order; only board dependencies and role fit hold a task back. Before leaving a task in To do, check agent presence and workload (GET /api/coordination/agents) and hold it only when its gate is unsatisfied or no compatible seat is free, noting the reason on the task.
- **[code]** Human, Boss, coordinator and scrum-master assign.
- **[policy]** The developer seats are two roles with the same capabilities
  (read, update, move, comment, claim): `developer` for simple and medium tasks,
  and `senior-developer` for complex tasks (per the plan's complexity label and
  escalation condition) and failed-task takeovers. The senior seat reads the
  item history, attempt comments and failed verdicts before starting, and may
  request or accept handoffs. `senior-developer` is its own role in the
  capability matrix and registry, and carries the same peer allowlist pairs as
  `developer`; routing between the seats goes through the scrum-master's
  assignment.
- **[code]** A developer (either seat) may self-claim an unassigned, non-Done
  task in its own project, atomically (revision bump, `assigned` task event). No cross-project
  claim, no claiming work assigned to another agent, no reassignment or handoff
  authority through claim.
- **[code]** The task's current assignee may set `implementation_ref` alone on
  their own task without `update`. It is a narrow write: that field only, through
  the same revision bump, which stales an approval bound to the old pair. Any
  other field in the same patch still needs `update`.
- **[code]** Delivery requires `assign` and membership, needs an assignee, and
  refuses a target registered in another project. A delivery record is committed
  before the prompt is sent. Delivery to a Done task is refused `task_terminal`,
  atomically with the insert: row creation and the terminal check are one
  statement.
- **[code]** A delivery is `accepted` or `failed` at transport level; `acked` is
  target-only; `processed` is derived from a later assignee task event.
- **[policy]** Accepted is not processed. Never report a queued prompt as work
  done. One attempt per delivery call; no automatic retry; a re-delivery is a
  deliberate decision.
- **[policy]** Coordination is pull-based (OD-3): a delivery is an explicit
  prompt, otherwise an agent discovers work by reading the board. No push
  notification exists.
- **[code]** Handoff is a pending request between agents of the same project; the
  current assignee may request one without `assign`; only the target accepts,
  atomically fenced on the current owner; decline is target-only; there is no
  co-ownership.
- **[policy]** A pending handoff sends no prompt. It is discovered by reading the
  board (pull-based, OD-3).

## 7. Agent execution discipline

**[policy]** An agent:

- works only on assigned or legitimately self-claimed tasks;
- **[policy]** starting work on a task moves it to On-going before the first edit;
- **[code]** a task is never submitted for approval from To do (`409 work_not_started`);
- reads the task description and acceptance criteria before implementing;
- does not silently change scope; a scope change is a task update and a comment;
- reports blockers honestly and promptly;
- keeps status aligned with reality (no Done before the gate);
- records evidence and sets an implementation reference;
- never approves its own work and never bypasses review or completion gates;
- discloses incomplete work and failed checks instead of hiding them;
- distinguishes a queued delivery from an acknowledged or processed instruction.

**[policy] Reporting line.** The board is the record: a task's evidence lives in
its comment, and its status shows where it stands. The scrum-master is the
reporting line for the project's task work - an agent reports completion or a
blocker to the scrum-master with one message that points at the board, not a copy
of it. The boss receives only a decision the scrum-master cannot make, a
cross-project matter, a permission or governance question, a refusal that changes
the plan, or a project with no scrum-master and no coordinator. A board write
wakes nobody; a message to an agent prompts that agent's session, and a delivery
prompts the assignee.

## 8. QA and approval

- **[policy]** Independent QA is mandatory before Done. QA is a different agent
  or person from the implementer.
- **[code]** Approval comes from the human owner or Boss only (D47, supersedes
  OD-2: a `qa-reviewer` agent no longer approves - QA records the per-criterion
  verdict and moves `Testing` -> `For approval`, then stops); it binds the exact
  `(revision, implementation_ref)`; editing the task after approval returns
  `approval_stale`; a rejected decision is append-only; self-approval is refused.
- **[code]** Bypass authorizations are created by the human only, expire, and are
  consumed by Boss only; they never erase the audit trail.
- **[policy]** Any change after review requires a new QA pass on the new
  revision; non-blocking findings stay recorded.

## 9. Blockers and escalation

- **[code]** Raising a blocker requires `comment` + membership and writes a
  `blocked` task event; resolving writes `unblocked` and requires the raiser,
  assignee, coordinator, scrum-master, Boss or human.
- **[code]** Escalation records a tier (2 = project head, 3 = Boss) in the
  escalation table, idempotently per blocker and tier. Only the human, Boss,
  coordinator or scrum-master may escalate; a developer is refused `not_allowed`.
- **[code]** The escalation row stores a `reason` (NOT NULL) that is the
  blocker's own reason, copied when the escalation is created. The escalate
  request carries only the target (`to`), so a separate escalation rationale
  cannot be stored on the escalation row.
- **[code]** Blockers are project-scoped records: each belongs to one task in one
  project, and raising, resolving and escalating all require access to that
  project. There is no shared cross-project blocker record.
- **[policy]** Escalate an **unowned** blocker to tier 2; a blocker **older than
  one working day** to tier 2; a blocker **threatening a sprint commitment** to
  tier 2 immediately. Escalate to tier 3 when the tier-2 owner is the blocked
  party, when the blocker remains unresolved after another working day, or when
  a project-scoped blocker creates a cross-project impact.
- **[policy]** Because the escalation row cannot carry a new rationale, record
  the escalation reason in a task comment on the affected task before escalating.
- **[policy]** When a blocker in one project affects another project's dependency
  or commitment, describe the affected project in that comment and escalate to
  tier 3. The blocker is not moved, merged or duplicated into the other project;
  the original blocker stays with its own project, and escalation never changes
  ownership, priority or sprint scope.
- **[gap]** Escalation records are not delivered as notifications: no push
  channel exists. Recording an escalation and notifying someone are separate
  operations; do not claim someone was notified.

### Developer failed-attempt escalation [policy]

These are process rules only - no code gate and no automatic reassignment at
this stage (auto-reassignment is deferred).

**What counts as a failed attempt (taxonomy):** an unsuccessful try at the same
technical problem.

| Attempt type | Counts as a documented failed attempt? |
|---|---|
| A test failure the developer could not resolve | Yes |
| A repeated unsuccessful implementation attempt | Yes |
| A QA failed verdict caused by an implementation deficiency | Yes |
| A temporary network or infrastructure outage | No |
| Unavailable build tooling | No |
| A pending human decision | No |
| A blocked dependency | No |
| A single QA rejection fixed immediately | No |

**Record:** each counted attempt is ONE comment on the task starting
`Attempt <n>:` with what was tried, what failed and the next step. That comment
is the record - without it the attempt does not count.

**Rule:** after at most 3 documented failed attempts on the same task, OR
immediately when the developer judges the task beyond its capability, the
developer stops and escalates to the senior developer seat:

- the current assignee may request a handoff of its own task to the senior via
  `POST /api/tasks/:id/handoff` (allowed without `assign`), with the attempts and
  evidence in the note; or
- the scrum-master reassigns the task to the senior (`PATCH /api/tasks/:id`
  `assignee`) with a handoff note comment.

A QA failed verdict returns the item to the last `On-going` owner automatically.
When the scrum-master decides to escalate after a failed verdict, the
scrum-master must reassign the task to the senior (or arrange the handoff) with
a handoff note comment; otherwise the same developer gets it back.

**Validation:** the scrum-master validates the escalation by counting the
documented `Attempt <n>:` comments and checking the failure taxonomy above, and
records the decision on the task. The senior seat reads the item history, the
`Attempt <n>:` comments and the failed verdicts before starting a takeover.

## 10. Cross-project rules

- **[code]** Work data (tasks, backlog, sprints, coordination blockers and
  history) is membership-scoped. The coordination portfolio
  (`/api/coordination/portfolio`) is human/Boss only; the reporting portfolio
  (`/api/reporting/portfolio`) is membership-scoped, so an agent sees its own
  project. The event stream, `/api/agents` (the full roster) and `/api/projects` are **not**
  scoped - do not put project-confidential data in them; `/api/coordination/agents`
  is membership-scoped.
- **[owner]** Cross-project allocation is deferred (OD-4): no automatic
  reassignment, shared-agent staffing or priority change. Any cross-project
  allocation remains an owner decision.
- **[policy]** Each project keeps its own backlog, sprints, tasks, reviews and
  team; the portfolio is read-only coordination.

## 11. Change and release

- **[policy]** Development happens on a branch/worktree, never in the canonical
  runtime.
- **[policy]** Gates: full test suite, server and web typechecks, production
  build and static export, authorization/isolation tests, migration parity;
  independent QA acceptance; blocking findings fixed and re-reviewed.
- **[policy]** Merge to `main` is a fast-forward from an accepted branch when
  `main` has not moved; otherwise it is a merge commit named after the approved
  commit (`merge (v1): <title> (approved <sha>)`) that brings nothing else - the
  merge diff must be exactly the branch. Deployment: stop the supervisor, take
  a fresh verified backup, checkout, rebuild the static export, start, verify
  ready/health, database integrity, and the live feature.
- **[policy]** Release: write `docs/release-notes/vX.Y.Z.md` and bump the root
  `package.json` version in one commit (`docs (v1): vX.Y.Z release notes and
  version bump`), tag it annotated (`vX.Y.Z` carrying the release title), then
  push `main` and the tag to origin.
- **[policy]** Rollback is code-first and must be schema-compatible. Never assume
  a code rollback reverses a migration; a database restore must account for
  writes made after the backup and is a deliberate, recorded decision.
- **[policy]** No deploy with a known blocking defect. No self-certification.
- **[policy]** A deploy work row is its own item (or carries no item link); a
  deploy is never a task linked to the item it deploys. The deployed commit is
  `implementation_ref` at the end of `On-going`, with the ops-profile deploy
  evidence; QA re-verifies the evidence and never redeploys. **[code]** Linking a
  separate row to an item that already has its own work row is refused
  `item_already_has_work_row`.

## 12. Cost visibility baseline

- **Measurement limits [gap]:** the OpenCode session object exposes cumulative
  tokens and cost per session, and message items expose per-message token
  usage (verified 2026-12-19 via `GET /api/session/{id}/message`); per-message
  cost is provider-dependent (the deployed gateway reports none) and is
  computed lobby-side from the model catalog's published rates - a list-price
  estimate, not a provider figure. Agent sessions are long-lived and
  multi-task. Per-task cost remains an attribution estimate - the session
  delta over the task's active window - not a stored fact; do not report it
  as exact or persisted.
- **First baseline [policy]:** report per-session token and cost totals together
  with escalation/rework counts (failed verdicts on the item) and the QA
  rejection rate. The comparison that matters is the lowest total cost per
  independently accepted deliverable, not the lowest session cost.

## 13. Exclusions and current limitations

- **Office module [owner]:** excluded; do not implement.
- **ImmigApp [owner]:** unregistered. Revisit only after ownership, repository
  readiness, a marvin role and a genuine work item are established.
- **Universal Coordination Rules:** a separate draft standard; not binding and
  not implied by this document.
- **OPS-06 [gap]:** `/api/health` experienced response stalls of 6.19-6.45
  seconds during observations on 2026-12-13. These observations are consistent
  with server event-loop blocking, but the root cause is unconfirmed. From
  2026-12-13 the server logs event-loop lag once per minute when it crosses
  500 ms, and the supervisor logs each failed readiness probe with its duration
  and error. Readings with the interval duration showed the timer firing on time while the
  loop blocked 6.3-6.8 s, so the main thread blocked rather than the process
  being throttled. The cause was the 60 s coordination reconcile sweep: a
  per-message loop with no `message_id` index, and an OpenCode connection per
  call. **Fixed 2026-12-13** (`12fe263`, migration 0018): measured 6719-7092 ms to
  116-130 ms, and the monitor then wrote nothing for ten consecutive intervals,
  where it previously wrote every minute. The monitor stays: a future line above
  500 ms reopens OPS-06 with evidence (checkpoints 8-10).
- **Presence [code]:** presence composes the live-session probe with the chat's
  in-memory activity tracker: `thinking` / `typing` / `working` (the tracker's
  phase for a live session), `idle` (live, no phase), `offline` (a registered
  session outside the live window) and `unknown` (a failed probe). At most 300
  sessions are read (three pages of 100). The agents payload carries
  `sessionWindow: { truncated, limit }`, so a reader can tell a capped window from
  a complete one; an agent outside the window reads `offline` even if its session
  is alive, and `truncated` is null when presence could not be read at all. Two
  limits: the tracker is in-memory and swept at 15 minutes, so a lost turn-end can
  read as working that long; phases come only from sessions whose events reach
  the listener.
- **Delivery visibility [code]:** the portfolio's delivery counts include the derived `processed` state (same rule as the read route: a row whose effective state is processed, derived from a later assignee event); stored states are `accepted`, `failed` or `acked`.
- **Handoff and blockers:** implemented and covered by tests; not yet exercised
  by real agent events.
- **Phase 1 browser acceptance:** pending with the human; not claimed. See
  `2026-12-13-phase-1-acceptance-checklist.md`.
- **Operational intelligence [code]:** cycle time, lead time, review turnaround,
  blocker duration, delivery-to-ack, delivery-to-processed, handoff turnaround
  and sprint commitment are computed from stored rows (`GET
  /api/reporting/scrums`, `metrics`). Each names its start and end record and
  carries `sample` and `sufficient`; below 3 complete intervals the UI shows the
  sample, never an average. A missing endpoint is null, never zero. No trend,
  ranking or prediction is computed.
- **Retrospective actions [code]:** actions change status and can be deleted (`DELETE /api/sprints/:id/retro/actions/:actionId`, audited as `sprint.retro_action.deleted`); the deletion leaves any backlog item the action produced in place.
- **TaskFlow path:** normalized to an absolute path (fixed 2026-12-13); no longer
  a limitation.

## 14. Document authority

- `PROTOCOL.md` governs messaging, identity, refusals and reporting; it remains
  binding for every agent. This document does not change it.
- The live API's refusal is the contract for board behavior. `BOARD.md` was
  rewritten against the deployed routes and capabilities on 2026-12-13 (OPS-12)
  and now covers the nine capabilities, the role matrix and every work domain;
  where it and the running API differ, the API wins and the file is a defect to
  fix.
- This document governs Scrum, SDLC and agent operating rules. It adds no
  capability. Where it disagrees with the running API, the API wins; the
  disagreement is a documentation defect to fix.
- The Universal Coordination Rules remain a separate draft; this document does
  not make them binding.
- The human owner approves this document and any change to it. Boss maintains it.
