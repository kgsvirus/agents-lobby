# Phases 2-5 program record

Date: 2026-12-12

**Phase status:** Phase 2 **PASS (mechanics)** - a synthetic lifecycle drill, not
delivered feature work. Phase 3 **PASS**. Phase 4 **PASS (read-only)** -
escalation/allocation not implemented. Phase 5 **PARTIAL** - signals exist,
recurrence needs history. OD-1..OD-4 remain unresolved owner decisions; the
Universal Coordination Rules remain draft and unapproved.

Worktree: `phases-2-5` on branch `feat/phases-2-5` from `cc73c43` (the deployed
release). Committed as `2436208` on `feat/phases-2-5`, pushed, then integrated onto the OPS-05 release and deployed 2026-12-12 as `673bfe1`. Canonical runtime and database
untouched; no migrations added.

## Phase 2 - Agent-operated Scrum

### Evidence reviewed

- Zero-code pilot: task #1 assigned to Mani (`developer`), completed through
  Done with Nia's approval of revision 3
  (`2026-12-12-phase-2-pilot-evidence.md`).
- Bounded validation 2 (this program, on the deployed runtime): a dependency
  gate refused a forward move with `409 blocked_by_dependency` and the exact
  blocker; both fixture tasks were then deleted, leaving only pilot #1.

### Findings

- The existing workflow covers assignment, discovery, execution, comments,
  evidence, review request, approval and completion. **No implementation change
  was needed or made.**
- Real friction, recorded rather than fixed: assignment is silent (pull works),
  the developer role cannot self-assign, evidence submission invalidates the
  approval, and a completed task with an audit row cannot be deleted. Each is
  either by design or an owner decision (P2-01..P2-04 in the register).

### Acceptance

| Criterion | Result |
|---|---|
| A bounded lifecycle drill completes through the lifecycle | Pass (pilot #1, Done; synthetic work, not a delivered feature) |
| Assignment, execution, evidence, review, approval, completion auditable | Pass (events, comments, 1 approval row) |
| Permission boundaries and revision binding enforced | Pass (409 before approval; 403/409 paths tested) |
| Gaps fixed or documented | Pass (register) |

## Phase 3 - Operational Intelligence

### What was missing

The project report covered backlog, sprints, reviews, approvals and activity,
but nothing about the **task-level** work state an operator needs: what is in
progress, what is blocked, what is waiting for review, what has gone stale.

### What was added

`operations` on the existing `GET /api/reporting/scrums?project=` payload:

| Field | Definition |
|---|---|
| `tasks.total` | tasks in the project |
| `tasks.by_status` | count per board status |
| `tasks.unassigned` | tasks with no assignee |
| `blocked` | tasks with at least one dependency whose parent has not reached the gate status, using the same index predicate as the move gate |
| `review_queue` | tasks at `For approval` with their current `revision` and `implementation_ref` |
| `stale` | not-Done tasks with `updated_at` at least 7 days before now |
| `stale_after_days` | the threshold, explicit in the payload |

Limitations are stated in the payload and the UI: `stale` is derived from
`updated_at` (a row that has not been written), not a stored fact; there is no
agent-presence signal, so workload is shown as assigned tasks only.

### UI

The Reports panel gained an **Operations** section (task counts, blocked,
review queue, stale) and a **Portfolio** section (below), both read-only.

### Acceptance

| Criterion | Result |
|---|---|
| Operators can understand current health and outstanding work | Pass (operations + existing sections) |
| Metrics have explicit definitions and limitations | Pass (table above; `gaps`) |
| Data traceable to authoritative rows | Pass (SQL over `tasks`/`task_dependencies`; no new store) |
| Reporting does not mutate | Pass (existing read-only test plus portfolio twice-read test) |
| Access control | Pass (membership-scoped; existing 403 tests) |

## Phase 4 - Multi-project Operations

### What was added

`GET /api/reporting/portfolio` - one compact row per project the caller may see:

`project`, `backlog`, `active_sprint`, `tasks`, `blocked` count,
`review_queue` count, `approvals` count, `last_activity`.

Visibility is the caller's membership: human/boss see every registered project;
an agent sees only its own (tested: dev sees TaskFlow, outsider sees Other).
The rows are built from the same project report, so the two views share one
source and cannot diverge in their inputs. Read-only, no new tables.

### Deliberately not built

Cross-project reassignment, resource allocation, escalation and project-level
authority changes. None has an approved authority (OD-4); they are not
technical gaps.

### Acceptance

| Criterion | Result |
|---|---|
| Boss understands portfolio health and material risks | Pass (counts, blocked, review queue, last activity) |
| Project heads retain accountability | Pass (project view unchanged; portfolio is read-only) |
| Cross-project information respects membership | Pass (tested per caller) |
| Escalation has explicit authority and auditability | Not implemented (owner decision) |

## Phase 5 - Continuous Improvement

No predictive model, score or automatic process change was built. What the data
supports today:

| Observation | Evidence | Recommendation |
|---|---|---|
| Work stalls when an agent is not told, not when the tooling fails | Pilot: discovery worked once prompted | Keep pull; adopt a turn-start check; revisit push only with evidence of missed work (OD-3) |
| Review is the only gate that can block completion | Done gate refuses without a decision | Track review-queue age (now visible in `operations.review_queue`) rather than adding a new queue |
| Evidence invalidates approval by design | Pilot revision 1 -> 3 | Tell agents to submit evidence **before** requesting review; one re-approval instead of two |
| Blockers are dependencies, not reasons | Validation 2 | If blocker causes are needed, add a structured reason field (owner decision, P5-02) |
| Stale work is invisible unless measured | `operations.stale` | Use the 7-day list as a weekly review prompt; do not automate nudges |

Limits: one synthetic lifecycle drill and one dependency-gate validation are not a dataset. Every statement above is a process
observation, not a statistical claim. Estimation accuracy and delivery trends
need months of real work before they mean anything.

### Acceptance

| Criterion | Result |
|---|---|
| Platform can identify recurring operational problems | Partially: the signals exist (blocked, review queue, stale); recurrence needs history |
| Recommendations traceable to evidence | Pass (table above) |
| Limitations and confidence explicit | Pass (this section and P5-01) |
| Humans retain control | Pass (no automatic change) |

## Program-level gates

| Gate | Result |
|---|---|
| Full suite | 115 files / 919 tests passed (after the QA follow-up tests) |
| Server tsc | exit 0 |
| Web tsc --noEmit | exit 0 |
| Web build | exit 0 (2/2 exported) |
| Migrations | unchanged (0 migration files touched) |
| Canonical runtime/DB | untouched |

## Deployment (completed 2026-12-12)

Source-only, no migration. OPS-05 was deployed first (`974aeb3`), then this work
was cherry-picked onto it (`d238ea9`, `673bfe1`) and deployed; `web/out` was
rebuilt from that release. The database stayed at 17 migrations throughout, so
rollback for either release is a code checkout (with a `web/out` rebuild for this
one) and no database restore. No data migration or backfill was involved.

## Remaining owner decisions

OD-1 (agent `assign`), OD-2 (agent QA authority), OD-3 (notification policy),
OD-4 (escalation/resource allocation). None blocks the delivered work; each
blocks a specific autonomous behaviour.

## Appendix - bounded validation 2 (dependency gate)

Run on the deployed runtime 2026-12-12 02:47 +08 against the canonical database:

- created task 2 (prerequisite) and task 3 (dependent);
- `POST /api/tasks/3/dependencies {depends_on_task_id: 2, gate_status: "Done"}` -> 200;
- `POST /api/tasks/3/move {to_status: "On-going", expected_status: "To do"}` -> **409**
  `{"error":{"code":"blocked_by_dependency","message":"an unsatisfied dependency gate blocks this move","details":{"blockers":[{"task_id":2,"status":"To do","gate_status":"Done"}]}}}`;
- task 3 unchanged (status To do, revision 1);
- `DELETE /api/tasks/3` and `DELETE /api/tasks/2` both succeeded (no approval rows);
- remaining tasks: pilot #1 only.

This is the blocker path the pilot did not cover. It needed no implementation change.

## QA disposition (Phases 2-5)

Independent QA: **ACCEPT WITH NON-BLOCKING FINDINGS**. Applied in this worktree:

- `blocked` now imports `gateSatisfied` (one source for the predicate) and skips
  Done tasks, so a post-completion dependency cannot make a terminal task look
  blocked. The over-stated "cannot disagree" comment was replaced with the
  precise statement.
- `stale` gained positive-path tests: a backdated non-Done task is listed, a
  backdated Done task is not, and the 7-day threshold is explicit.
- Portfolio visibility now keys on `caller.kind` rather than a null `projects`,
  so a malformed agent caller cannot read every project; an agent with no
  registered project returns an empty portfolio (tested).
- `REPORT_GAPS` now states the stale/updated_at limitation and the absence of
  any agent-presence signal, so the payload and the UI's "Not recorded" list are
  accurate.
- Program record wording corrected: the Phase 2 task is a synthetic lifecycle
  drill, not delivered feature work.

Not changed (non-blocking): the UI reads `report.operations` without a
forward-compatibility guard (client and server ship together); the per-task
dependency query inside one project is an N+1 that matters only for a very large
project; `last_activity` assumes ISO timestamps from the platform writers.

## View difference (documented after QA)

GET /api/tasks/:id still returns blocked_by for a completed task if a
dependency was added after completion, while the report never labels a Done
task blocked. They are answering different questions: the task view shows raw
dependency state, the report shows whether work can still move. Both are
correct; do not try to make them identical.