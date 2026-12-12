# Product development backlog - Phases 2-5 remainder

Date: 2026-12-13 (02:20 +08)

Status: assessment only. Nothing here is authorized for implementation. Each
item names the problem, the evidence, what the platform already does, the
smallest effective change and the owner decision it needs, so the owner can fund
or refuse an item without another analysis pass.

## How items were filtered

- A candidate stays only if a real operational problem is evidenced in the
  deployed system or in accepted documentation.
- If existing functionality already covers it, it is listed as covered, not as
  work.
- Phase 5 items that need history no project has produced are deferred, not
  designed.
- No orchestration engine, new data model or speculative feature is proposed.

## A. Confirmed gaps that need an owner decision, not code yet

### A1. A developer cannot take work (OD-1)

- **Problem:** every task must be created and assigned by the boss or a
  coordinator; an agent cannot claim an unassigned task or hand one on.
- **Evidence:** `role_permissions` - `developer` holds
  `comment, move, read, update`; `assign` exists only for boss, human,
  coordinator and scrum-master. The OD-1 line in the issue register records the
  same: "Default today: human assigns."
- **Impact:** the boss becomes the queue for every assignment, which is the
  manual intervention Phase 2 is meant to remove.
- **Already covered:** task assignment, audit events, dependency gates and the
  approval workflow all exist and work.
- **Smallest effective change if funded:** give the `developer` role a
  self-assignment capability scoped to its own project, enforced in the existing
  task assignment path (no new table): one permission row, a project check, and
  a task event. Handoff to another agent stays out of scope.
- **Decision:** OD-1 (owner).
- **QA:** permission tests (self yes, other project no, other agent no), audit
  row present, existing 403 tests unchanged.

### A2. Assignment delivery is pull-only (OD-3)

- **Problem:** an assignment does not notify the agent; the agent learns about
  it at its next turn.
- **Evidence:** OD-3 in the issue register - "pull at turn start (current, zero
  cost) or push a prompt per assignment (token cost, needs delivery wiring)";
  coordination deliveries are transport bookkeeping only (over 1,300 rows, no agent
  retrieval in the portfolio window).
- **Impact:** unknown until agents actually run; pull is adequate when a session
  is active, useless when it is idle.
- **Already covered:** messages, delivery rows and the peer-auth path exist.
- **Smallest effective change if funded:** none before adoption. Choose pull or
  push on evidence from a real pilot.
- **Decision:** OD-3 (owner).

### A3. Autonomous QA authority (OD-2)

- **Problem:** a qa-reviewer agent holds `approve` but is not authorized to
  approve without the human/boss.
- **Evidence:** `role_permissions` (`qa-reviewer: approve, ...`); OD-2 in the
  register: "Capability exists; authority does not."
- **Already covered:** the approval workflow and the done gate are deployed.
- **Smallest effective change:** a written policy decision, not code.
- **Decision:** OD-2 (owner).

### A4. Cross-project escalation and allocation (OD-4)

- **Problem:** no rule for who is notified when work is stale or blocked, and no
  authority to move work between projects.
- **Evidence:** OD-4 in the register; `coordination_escalations` and
  `coordination_rounds` are empty; the portfolio exposes blocked and stale
  counts, nothing acts on them.
- **Already covered:** detection and visibility; nothing that acts.
- **Smallest effective change:** a policy decision first; a mechanical
  notification only if a real stale case occurs.
- **Decision:** OD-4 (owner).

## B. Conditional technical item

### B1. OPS-06 stall visibility (only if the anomaly returns)

- **Problem:** when a readiness probe times out, the swallowed error cannot say
  whether the cause is the supervisor or the server, and the server has no
  timing signal for its own event loop.
- **Evidence:** `2026-12-13-operational-observation.md`, checkpoint 2: request
  arrives 0.12-0.64 s after a 5 s abort on the same keep-alive connection;
  `journal_mode=delete`, `busy_timeout=5000`; 60 s synchronous sweeps.
- **Impact:** currently none (no recurrence in about 90 minutes, no restart).
- **Smallest effective change if funded:** a server-side signal (event-loop lag
  or sweep duration logged once per sweep). Probe-error logging is not
  recommended: it would restate a timeout already established.
- **Decision:** authorization for a code change; not requested now.

## C. Covered already - do not rebuild

- Operations reporting, portfolio, membership-scoped visibility, blocked and
  review queues, stale list, dependency gate, approvals, revision checks,
  message transport, task audit trail.
- The supervisor reliability fix (OPS-05) and the deployment/rollback records.

## D. Speculative - deferred until data exists

- Historical delivery analysis and trend reporting: one task, no sprints, no
  reviews ever recorded; anything built now would be untested by reality.
- Agent workload analysis: no per-agent work history exists.
- Review bottleneck detection: zero review events in the portfolio.
- Notification push, resource allocation, project-head accountability: depend on
  OD-1 to OD-4 being decided and on real work existing.

## E. Recommended order

1. Owner decision pack: OD-1, OD-2, OD-3, OD-4 - zero code, unblocks everything
   else.
2. Human browser acceptance of the Phase 1 panels - still pending.
3. Decide whether ImmigApp joins the portfolio.
4. Define at least one real work item for one project so adoption starts from
   demand, not from a demonstration.
5. If a code increment is funded, A1 (developer self-assignment) is the smallest
   valuable one: one permission, one project check, one audit event, tests.
6. B1 only if OPS-06 returns.

## Delivered since this backlog was written

- OD-1 scoped developer self-claim: released `8395aef`, verified live (claim by
  the Mani agent, revision bump, assigned event, second claim refused).
- Agent Coordination Management: released `341427a` (migration 18) with
  presence, delivery, handoff, blockers/escalation, portfolio and history
  endpoints plus the Coordination panel; the first real agent lifecycle
  completed (delivery 48 ms, processed 93.7 s, independent QA, approval, Done,
  sprint review/retrospective).
- The panel project-scope defect found during that lifecycle is fixed in
  `f19a6e8`.

## Remaining candidates (evidence-based)

1. Scrum polish: a backlog drop stores no reason (only `dropped_at`);
   retrospective actions support status changes but no delete. Small, low
   priority, no operational harm observed yet.
2. Operational intelligence: cycle time, lead time, review turnaround, blocker
   duration and commitment-vs-completion are not computed. The event history
   now exists; add the smallest metric set on real data rather than a dashboard.
3. OPS-06 server-side event-loop/sweep diagnostic only if restarts recur without
   local build load.
4. ACM follow-ups: delivery read endpoint and portfolio reliability from the
   derived processed state; handoff acceptance by a real agent; presence page
   cap (300 of 557 sessions).
5. Cross-project resource allocation (OD-4) stays deferred; the portfolio and
   conflict view are read-only and Boss retains authority.
