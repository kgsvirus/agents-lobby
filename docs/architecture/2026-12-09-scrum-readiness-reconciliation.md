# Addendum - Scrum Readiness Assessment Reconciliation

Date: 2026-12-09
Status: assessment and planning only. No source, schema, migration, configuration, agent
instruction or runtime data was modified. No commit, no push.
Supersedes: `docs/architecture/2026-12-09-scrum-readiness-assessment.md`, sections 11.1 (ordering),
12 (D-A row), 13 (roadmap), 14 (dependencies), 16 (MVP), 17 (decision table).
Everything else in that report stands.

Evidence marks as before: **[F]** verified, **[A]** assumption, **[R]** recommendation,
**[DECISION]** requires the human's approval.

---

## 1. What changed, and why

| # | Topic | Assessment position | Reconciled position | Reason |
|---|---|---|---|---|
| 1 | Cross-project authorization | P2 | **P0, blocks P1** | It is a live hole today; P1 would add endpoints that inherit it |
| 2 | Approval bypass | `approve` only for `For approval -> Done` | **`approve` for every transition into `Done`, tied to a task revision** | Arbitrary forward jumps make the narrow rule bypassable |
| 3 | Project identity | D-A: defer, documented trigger | **D-A reversed: migrate `tasks.project` to `project_id` in P0** | With items already using `project_id`, deferring creates a mixed identity inside the new module |
| 4 | MVP vs agent-operated | One MVP list | **Two gates: planning environment (Gate 1), agent-operated (Gate 2)** | A board that plans work nobody is told about is not an agent-operated Scrum |
| 5 | `plan` capability | Mentioned in a decision row | **Explicit schema, seed, migration, API, UI, docs and test plan** | A capability that exists only in prose does not exist |

---

## 2. Issue 1 - Cross-project authorization

### 2.1 The hole, precisely

**[F]** `Caller` carries `{name, kind, role}` and no project (`application/caller.ts:10-14`). The task
store's by-id statements key on `id` only (`task-repository.ts:64,81-87,123`). List, counts by
project, create validation and dependency-same-project are the only project-aware paths.

**[F]** Consequently, any caller with the matching capability can:

| Operation | Route | Today |
|---|---|---|
| Read a foreign task | `GET /api/tasks/:id` | allowed, returns events and dependencies |
| Edit a foreign task | `PATCH /api/tasks/:id` | allowed with `update`/`assign` |
| Move a foreign task | `POST /api/tasks/:id/move` | allowed with `move` |
| Comment on a foreign task | `POST /api/tasks/:id/comments` | allowed with `comment` |
| Add, change or remove a dependency | dependency routes | allowed with `update`, both sides |
| Delete a foreign task | `DELETE /api/tasks/:id` | allowed if creator or human/boss |
| Read all project counts | `GET /api/tasks/counts` | allowed, returns every project |
| List another project | `GET /api/tasks?project=X` | allowed with `read` |

**[F]** Two related leaks that a REST-only fix does not close:

- `GET /api/events` is unauthenticated and unfiltered; `task.created` and `task.deleted` payloads
  carry the project name, `task.moved` carries the task id and statuses
  (`shared/schemas/events.ts:16-63`).
- `GET /api/projects` requires `read` but returns every registered project to every agent.

### 2.2 Design

**[R] Membership definition.** An agent's project is the `project` string on its `agents.json` entry.
Human and boss are global. This is the smallest rule that closes the hole without a second role
system.

**[R] Caller carries the project.** Extend `Caller` with `project: string | null`, resolved in
`presentation/caller.ts` through a `projectOf(name)` lookup alongside the existing `roleOf`. The three
constructor branches (identity, shared-token, open) set it; human and boss get `null` and are exempt.

**[R] One assertion, every path.** Add `assertProjectAccess(caller, projectName)`:

- human and boss: pass.
- agent: pass only when `caller.project === projectName`; otherwise throw
  `403 project_forbidden` with `details: { project }`.
- agent whose registry project is missing, empty, or not registered: deny (fail closed).

Apply it **after the row is loaded and before any mutation or serialization**, in every method:
`getTask`, `updateTask`, `moveTask`, `addComment`, `deleteTask`, `addDependency`, `setGate`,
`removeDependency`, `createTask` (on the input project), `listTasks` (on the filter project), and
`counts`.

**[R] Counts.** `counts()` is global today. For an agent, return only its own project key; human and
boss keep the full map. The response shape is unchanged; the key set differs by caller. Document it.

**[R] Dependency paths check both sides.** A dependency add is already same-project between the two
tasks; the membership check must run on the task that owns the route (and the parent, for a clear
refusal).

**[R] Error choice: 403, not 404.** Ids are sequential and listable within the caller's own project;
hiding existence buys nothing. A named refusal matches `PROTOCOL.md` ("a refusal stops the task and
is reported"). The alternative, 404 everywhere, was rejected because it turns a security refusal into
a puzzle an agent will retry.

**[R] What remains open by design:** the SSE stream cannot be filtered because it has no principal.
Either accept it on loopback, or add token-authenticated, project-filtered SSE later. It must be
stated in the docs; otherwise "isolation" overclaims.

### 2.3 Coverage and tests (explicit)

**[R]** Each row below needs a test with an agent bound to project A acting on a task in project B,
and the mirrored positive test for human and boss.

| # | Path | Test |
|---|---|---|
| T1 | `GET /api/tasks/:id` | 403 `project_forbidden`, no body leak |
| T2 | `PATCH /api/tasks/:id` (title) | 403, task unchanged |
| T3 | `PATCH /api/tasks/:id` (assignee) | 403 even with `assign` |
| T4 | `POST /api/tasks/:id/move` | 403, status unchanged, no event |
| T5 | `POST /api/tasks/:id/comments` | 403, no row, no event |
| T6 | `POST /api/tasks/:id/dependencies` | 403 on either side |
| T7 | `PATCH .../dependencies/:dependsOnId` | 403 |
| T8 | `DELETE .../dependencies/:dependsOnId` | 403 |
| T9 | `DELETE /api/tasks/:id` | 403 even for the creator from another project |
| T10 | `GET /api/tasks?project=B` | 403 (not an empty list) |
| T11 | `GET /api/tasks/counts` | only the caller's project key |
| T12 | `POST /api/tasks` with `project: B` | 403 |
| T13 | agent whose registry project is unregistered | deny every task route |
| T14 | human and boss | full access across projects, unchanged |
| T15 | existing suite | all current tests pass with fixtures bound to the same project |

**[A]** T10 fails today by returning `[]`; that is the one behavioral change visible to an agent, and
it is the correct one: an empty list hides the refusal.

### 2.4 Placement and cost

**[R] P0, before P1.** Reasons: the hole exists now; P1's sprint report and task-item link would be
built on unscoped reads; the change is independent of the planning schema, so it cannot block it.

**[A] Cost:** one helper, one field in `Caller` and three constructors, one call per service method
(twelve sites), counts scoping, and fifteen tests. **0.5 to 1 day.** No schema change.

---

## 3. Issue 2 - Approval bypass and revision binding

### 3.1 The bypass, precisely

**[F]** There is no transition allow-list. "Forward" means a higher status index, and there is no
maximum jump (`domain/gates.ts:18`; `test/tasks-move.test.ts` includes `To do -> Done`). So a
developer with `move` can go from `To do` straight to `Done`, and the proposed narrow rule
(`For approval -> Done`) would never fire.

**[F]** `move` is the only capability checked; the actor is the token holder; there is no notion of
who did the work or who reviewed it.

### 3.2 Design: approval is a fact about a revision

**[R] Every transition into `Done` requires a current approval**, from any prior status, for any
caller including the boss. The human keeps an explicit override (logged), because the human is the
source of authority, not a peer reviewer.

**[R] New columns on `tasks`:**

| Column | Type | Meaning |
|---|---|---|
| `revision` | INTEGER NOT NULL DEFAULT 1 | bumped on every change to what is being delivered |
| `implementation_ref` | TEXT NULL | the artifact the implementer says is ready: a commit sha, a path, a build id |
| `created_by` | TEXT NULL | principal name from the `created` event, added so ownership does not depend on event replay |

**[R] Revision bump rule.** Bump on: title, description, assignee, tag, phase, backlog item link,
implementation ref, dependency add, dependency remove, gate change. Do **not** bump on: status moves,
comments. Rationale: those change what is delivered, not how it is discussed or where it sits.

**[R] New table `task_approvals`:**

| Column | Meaning |
|---|---|
| id | PK |
| task_id | FK to tasks, ON DELETE CASCADE (a deleted task has no approvals, same as its events) |
| revision | the `tasks.revision` that was reviewed |
| implementation_ref | the ref reviewed, copied from the task at approval time |
| decision | `approved` or `rejected` |
| actor, actor_kind | token-derived |
| body | reviewer note, 1-2000 |
| ts | insertion time |

**[R] Move to Done checks, in order:**

1. `move` capability (existing).
2. `expected_status` (existing).
3. Forward-move dependency gates (existing).
4. **Approval:** the latest approval for the task has `decision = approved`, `revision =
   tasks.revision`, and (`implementation_ref IS NULL` or equals `tasks.implementation_ref`).
   Otherwise `409 approval_required` or `409 approval_stale`, with `details { revision, approvedRevision }`.
5. **Separation of duties:** the approver is not the task's assignee and not `created_by`. Otherwise
   `403 self_approval`. Human override bypasses 4 and 5 with a logged `approval_override` event.
6. Apply the move, write `task.moved` and `task.approved_used` (the approval id used).

**[R] Invalidation is implicit and therefore total.** Any revision bump makes every earlier approval
stale by comparison. No deletion, no state to keep in sync, full history retained. A stale approval
is shown on the task detail as `approved at r3, current r5`.

**[R] What this does not prove.** A task revision proves "the task record has not changed since
approval"; it does not prove "the reviewer read the code". `implementation_ref` closes that gap only as
far as the implementer's honesty: the approver approves a named artifact, and the system refuses the
move if the artifact name changes. This is the strongest guarantee available without a code-hosting
integration, and it should be documented that way rather than dressed up as verified review.

**[R] Backlog items.** Item `done` requires all linked tasks `Done` or a human/boss override; items do
not carry their own approvals in the MVP.

**[R] Events and contract.** Add `task.approved`, `task.rejected`, `task.approval_override` to the
event schemas and `BOARD.md`. `GET /api/tasks/:id` gains `revision`, `implementation_ref`,
`approval: {decision, revision, actor, ts} | null`. Additions only.

### 3.3 Cost and placement

**[A]** Schema: three nullable or defaulted columns via `ALTER TABLE` (no rebuild needed), one table,
one index `(task_id, id)`. Service: revision bumps at each mutation, approval service method, one
branch in `move`. API: `POST /api/tasks/:id/approvals`. UI: task detail is not built yet; the board
shows an "approval stale" badge when a task is in a state where it matters.

**[A] Cost: 1.5 to 2.5 days including tests.** **P1, before `Done` is used in a real sprint.** The
release that introduces sprints must include it; otherwise the first sprint records self-approved
work.

---

## 4. Issue 3 - Project identity, re-examined

### 4.1 The case for migrating now (recommendation reversed)

**[R] D-A is reversed: migrate `tasks.project` to `project_id` in P0.**

The decisive argument is not the empty board by itself. It is this: **[F]** items and sprints in the
new module FK `registered_projects(id)`. If tasks keep a name, then **every** join between the
planning module and the board - task-item link validation, sprint report scope, member filtering,
counts - needs a name-to-id resolution. That is more code than the migration, introduced at the worst
time (while the planning module is being built), and it leaves two identities in one service.

Secondary arguments:

- **[F]** `registered_projects` ids already skip a number (1, 2, 4), so deletion and re-use are real.
  A name-based task would re-attach to a re-registered project of the same name; an id would be
  refused by the FK.
- **[F]** The unique index `(project, external_ref)` becomes `(project_id, external_ref)`, which is
  the same guarantee with a stable key.
- **[A]** Cost grows later: the code change is constant, but a later migration must backfill and
  verify real rows, and any bug in a backfill corrupts live work.

### 4.2 Impact inventory (what actually changes)

| Area | Files | Change | Wire impact |
|---|---|---|---|
| Schema | `schema.ts` | `project` text -> `projectId` integer NOT NULL, FK `registered_projects(id)` ON DELETE RESTRICT; unique `(projectId, external_ref)` | none |
| Migration | new `0009` | rebuild `tasks` (SQLite 12-step, FK off, ids preserved) for `project_id` only; approval columns arrive later by `ALTER` | none |
| Repository | `task-repository.ts` (10 statements) | select needs a join for the name; insert/filter/counts/countByProject use the id; mapping unchanged | none |
| Service | `task-service.ts` (~10 sites) | resolve name -> id once at create/list; dependency compare by id; duplicate ref by id; event payloads get the name from the joined record | none |
| Projects service | `projects-service.ts` | delete guard counts by id | none |
| Wiring | `app.ts` | replace `listProjects(): string[]` with a registry lookup returning id + name | none |
| Event payloads | `events.ts` | unchanged keys; `project` stays the name | none |
| Web | none | the dashboard reads names from the wire and never sees ids | none |
| Tests | ~6 files | store-level inserts take an id; route tests keep using names | none |

**[F] External consumers of the name:** agent sessions reading `BOARD.md` (which documents
`project` as a name), the dashboard, and the test suite. **[F]** There is no third-party client and no
published SDK. Because the wire keeps `project` as the name, the migration is **wire-compatible**;
this is the fact that makes it cheap.

### 4.3 Estimate and risk

**[A] 1.5 to 2.5 days**, mostly mechanical: one repository file, one service file, wiring, migration,
and test updates. The web workspace needs no change.

**[F] Migration risks:**

1. Rebuilding `tasks` while foreign keys are on is refused by SQLite in some paths; use the 12-step
   procedure with `PRAGMA foreign_keys=OFF` inside a transaction, and restore it after.
2. `task_dependencies` and `task_events` reference task ids only; ids are preserved, so they survive.
   No other table references `tasks`.
3. The drizzle snapshot must be regenerated, or the migration parity test fails.
4. A name with no matching registered project would break the backfill. Today there are zero tasks;
   the migration must still fail loudly (not silently drop rows) if it ever runs with data.
5. The server must be stopped for the restart-only migration window, and the DB copied first.

**[R] Fallback if the human rejects the migration:** keep the name, but then items and sprints store
the **name** too, not the id. Mixed identity is worse than either consistent choice. If D-A is
rejected, D-A1 below applies.

**[DECISION] D-A1 (only if D-A is rejected):** planning tables use `project` text with unique
`(project, number)` and a check against the registry in the service, exactly like tasks. This keeps
one identity but gives up the FK integrity the report recommended.

---

## 5. Issue 4 - Planning environment versus agent-operated Scrum

### 5.1 Definitions

**[R] Scrum planning environment.** The data model and APIs exist and a human can run the full loop:
groom items, plan a sprint, watch execution, review, report. Agents participate **when a human or the
boss messages them**. Assignment is a message, and the board is a record.

**[R] Agent-operated Scrum environment.** The system itself delivers board work to the accountable
agent without a human relaying it, within the authority rules, and the loop survives restarts without
losing or duplicating a notification. The board becomes the work queue, not a mirror of the chat.

**[A]** P1 delivers the first. It must not be described as the second, in docs, in the UI, or in any
status report.

### 5.2 The delivery requirement, stated testably

**[R]** Agent-operated requires, at minimum:

1. An assignment event reaches the assignee exactly once (dedupe by event id), through the existing
   prompt port, without the tasks module depending on it directly.
2. A refused forward move caused by a dependency notifies the assignee of the blocked task, and an
   unblock notifies them once.
3. The message carries no authority (`Board:` is advisory, documented in `PROTOCOL.md`).
4. Delivery survives a server restart: the outbox row is either sent or still pending, never lost.
5. A stop switch suppresses all notification traffic immediately.

**[R] The guarantee is at-least-once, not exactly-once.** A crash between "prompt accepted" and
"outbox marked sent" resends once on restart. That is the only honest guarantee without coupling the
OpenCode side effect to the SQLite transaction, and it is acceptable because the message is
idempotent by design ("check the board for task N"); a duplicate costs one turn, a loss costs the
sprint. Gate 2 asserts no loss and at most one duplicate in the restart test.

**[R] Presence is not required for delivery reliability.** Delivery is reliable because of the outbox,
dedupe, supervisor and readiness check. Presence is observability: it tells the human whether the
agent is working, not whether the work was delivered. Therefore presence can ship with or after the
bridge, and its absence does not block Gate 2.

**[A]** Presence does become necessary for accountability once more than one sprint runs: without it,
a dead session and a long turn look identical. That is why Gate 3 requires it.

---

## 6. D-I and the `plan` capability, made explicit

**[F]** Capabilities are a fixed list `read, create, update, assign, move, comment`
(`domain/capabilities.ts:1`), seeded only when `role_permissions` is empty (`infrastructure/seed.ts:15`),
mirrored in the web matrix (`web/src/lib/tasks.ts:91`), and returned by `GET /api/tasks/meta`.

**[R] `plan` must be added in five places, not one:**

| Place | Change |
|---|---|
| `domain/capabilities.ts` | add `'plan'` to `CAPABILITIES` (order matters: meta and the matrix use it) |
| Migration `0010` (data) | `INSERT` seats into `role_permissions`: human, boss, scrum-master; coordinator optional and rejected by default. The seed is empty-only, so a migration is mandatory |
| `tasks/application` | sprint routes check `plan`; item scheduling uses `update`; item creation uses `create` |
| `web/src/lib/tasks.ts` | add `plan` to the client list; Settings matrix renders seven checkboxes |
| Docs | `BOARD.md` capability list and route table; `PROTOCOL.md` "your capabilities come from your role" |
| Tests | matrix count test (39 -> 42 rows, +3 seats), meta includes `plan`, a scrum-master can start a sprint, a product-architect cannot |

**[F]** The current seed test asserts exactly 39 rows (`test/tasks-schema.test.ts:16`). Adding seats in
a migration without updating that test leaves the suite red; adding them to the seed alone would never
run against an existing database. Both facts must be handled in the same change.

**[R] Seats:** human, boss, scrum-master. Not coordinator (legacy TaskFlow role, no Scrum meaning),
not product-architect (plans product, does not run sprints). This is a policy call, listed as D-I.

---

## 7. Revised decision table (D-A to D-M)

| ID | Decision | Revised recommendation | Priority | Cost | Consequence if rejected |
|---|---|---|---|---|---|
| D-A | Migrate `tasks.project` to `project_id` | **yes, now**; keep `project` name on the wire | P0 | 1.5-2.5 d | mixed identity in the planning module; use D-A1 |
| D-A1 | Fallback: planning tables keyed by project name | only if D-A is rejected | P0 | 0.5 d less | no FK integrity; name re-attach risk after re-registration |
| D-B | Add a task-project FK without the id column | moot; folded into D-A | - | - | two identities |
| D-C | Allow `phase` to change after create | yes, for callers with `update` | P0 | 0.5 d | mis-phased tasks deleted, history lost |
| D-D | Approval for `Done` | **every transition into `Done`, bound to revision and implementation ref; human override logged** | P1 | 1.5-2.5 d | self-approved work, arbitrary jumps |
| D-E | Per-project roles | **project membership rule now (P0), per-project roles later, never by default** | P0 | included in D-E work | cross-project reads and writes |
| D-F | Migration rollback | restore the pre-migration copy; no down migrations | P0 | documented | an untested down path run under stress |
| D-G | Backlog write UI | yes, minimal (create, edit, order, schedule), P1 | P1 | 3-5 d | the human cannot groom without an API client |
| D-H | Assignment notification bridge | **required for Gate 2**, flag-gated, trigger list, dedupe, outbox | P2 | 2-4 d | a planning environment, not an agent-operated one |
| D-I | Who may plan sprints | `plan` capability: human, boss, scrum-master | P1 | 0.25 d | planned in prose, absent in code |
| D-J | Item deletion | soft-drop; hard delete only if never scheduled and unlinked | P1 | 0.25 d | history loss or table rot |
| D-K | Presence | P2, non-blocking for Gate 2; required for Gate 3 | P2/P3 | 1 d | no observability of agent state |
| D-L | Contract docs | update `BOARD.md` (`plan`, `approve`, `Board:`, approval rules), fix the `GET /api/projects` claim | P0/P1 | 0.5 d | agents follow a wrong contract |
| D-M | Scheduler | no | - | - | the first component of an orchestration engine |

---

## 8. Revised roadmap

### P0 - Foundation and safety (Gate 1 prerequisite)

| Item | Why | Deps | Est. |
|---|---|---|---|
| `/api/ready` with a 1 s DB read; `/api/health` stays liveness | the outage was silent | none | 0.25 d |
| Supervisor plus restart policy (nssm service or watchdog) | survive stale handles | ready endpoint | 0.5 d |
| Daily backup with integrity verification, off-volume, keep 7 | the DB is the only copy | none | 0.5 d |
| Single-instance lock (pid + start time) | two writers corrupt chat capture | supervisor config | 0.25 d |
| Fix the flaky `use-messages` test and the 3 `tasks-client` tsc errors | green must mean green | none | 0.5 d |
| Allow `phase` in `PATCH` (D-C) | agents will mis-phase | none | 0.25 d |
| **Project membership on every by-id task path, counts scoping (D-E)** | closes a live hole | none | 0.5-1 d |
| **Migrate `tasks.project` to `project_id`, add `created_by` (D-A)** | one identity before planning | none | 1.5-2.5 d |
| Update `BOARD.md` and `PROTOCOL.md` for membership and the new refusals (D-L, part) | agents must see the refusal they will hit | membership | 0.25 d |

### P1 - Scrum planning environment (Gate 1)

| Item | Why | Deps | Est. |
|---|---|---|---|
| Planning module skeleton, `plan` capability seats, migration 0010 | one home for backlog and sprints | P0 | 1 d |
| Backlog items: CRUD, order, ready rule, type, estimate, AC | the product axis | module | 2 d |
| Sprints: create, start, complete, cancel, carryover, one active | time box | module | 2 d |
| Sprint membership with history and partial unique index | scope and carryover | items, sprints | 1 d |
| Task-item link, same-project, sprint board, report | connect plan to execution | membership | 2 d |
| Approval: revision, implementation ref, `task_approvals`, `approve` seats, move gate, migration 0011 | stop self-approval and jumps | P0, move | 1.5-2.5 d |
| Review and retro notes | ceremony records | sprints | 0.5 d |
| Minimal backlog and sprint UI | the human is the Product Owner | APIs | 4-6 d |
| BOARD.md and PROTOCOL.md updates for items, sprints, approval | agent contract | all | 0.5 d |

---

**[A] Estimate summary** (focused working days, not calendar, and not a commitment): P0 4.5-6,
P1 14.5-17.5, P2 4-5 plus 2-4 if the optional task write UI is taken, P3 4.5. Total without the
optional UI: **23.5-28 days**. The planning environment (Gate 1) is therefore a **19-23.5 day**
commitment including the reliability floor; agent-operated (Gate 2) adds 4-5.

### P2 - Agent-operated (Gate 2)

| Item | Why | Deps | Est. |
|---|---|---|---|
| Notification outbox, dedupe by event id, stop switch | deliver work | P1 | 1 d |
| Assignment and blocker triggers through the prompt port | work reaches the agent | outbox | 1 d |
| Approval-request trigger to reviewers | approval is a delivery problem too | approval + outbox | 0.5 d |
| Membership-aware notification targeting | no cross-project prompts | D-E | included |
| Presence endpoint and Agents tab (D-K) | observability, not delivery | none | 1 d |
| Restart-continuity test for the outbox | reliability proof | supervisor | 0.5 d |
| Optional task write UI | human hands-on work | board | 2-4 d, defer unless needed |

### P3 - Sustained office (Gate 3)

| Item | Why | Deps | Est. |
|---|---|---|---|
| Burndown from events with scope-change annotation | the time-based truth we already store | report | 1 d |
| Velocity and cycle time after three sprints | planning input, history only | report | 1 d |
| Activity timeline per project | project history | events | 1 d |
| Event retention policy, >= 90 days | bound the table | backup | 0.5 d |
| Coverage tooling, pre-push script | measure before growth | none | 1 d |

---

## 9. Updated feature dependencies

```mermaid
flowchart LR
  READY["/api/ready + supervisor + backup + lock"] --> P0DONE["P0 gate"]
  MEM["project membership"] --> P0DONE
  PIDA["tasks.project_id"] --> P0DONE
  PHASE["phase editable"] --> P0DONE
  GREEN["green suite"] --> P0DONE
  P0DONE --> MOD["planning module + plan seats"]
  MOD --> ITEM["backlog items"]
  MOD --> SPR["sprints"]
  ITEM --> MEMB["sprint membership"]
  SPR --> MEMB
  PIDA --> LINK["task-item link"]
  ITEM --> LINK
  MEMB --> BOARD["sprint board"]
  LINK --> BOARD
  MEMB --> REP["sprint report"]
  LINK --> REP
  MEMB --> APPROVE["approval + revision gate"]
  LINK --> APPROVE
  APPROVE --> GATE1["Gate 1: planning environment"]
  BOARD --> GATE1
  REP --> GATE1
  GATE1 --> OUT["notification outbox"]
  MEM --> TARGET["membership-aware targeting"]
  OUT --> NOTIFY["assignment + blocker + approval request"]
  TARGET --> NOTIFY
  NOTIFY --> GATE2["Gate 2: agent-operated"]
  OUT --> GATE2
  PRES["presence"] -.-> GATE2
  GATE2 --> BURN["burndown"]
  GATE2 --> VEL["velocity / cycle time"]
  GATE2 --> PRES2["presence required"]
  BURN --> GATE3["Gate 3: sustained office"]
  VEL --> GATE3
  PRES2 --> GATE3
  ACT["activity timeline"] --> GATE3
```

---

## 10. Gate acceptance criteria

### Gate 1 - Scrum planning environment

A sprint can be planned, worked and reported by a human through the UI and by an agent through the
API, with no self-approved work and no cross-project access.

1. Backlog item: create, edit, order, mark ready, drop. Scheduling an item that is not `ready`
   returns `409 item_not_ready`; scheduling an item with an open membership returns
   `409 item_in_other_sprint`.
2. Sprint: create, start, complete, cancel. Start without a goal or without a scheduled item returns
   `409 sprint_not_ready` naming what is missing. A second active sprint is refused by the database
   constraint, proven by a direct-store test.
3. Completion with carryover: open items get `removed_at` and a new membership in the next planned
   sprint; completed sprint rows are immutable; the report counts committed, completed, carried,
   dropped and scope changes, and matches a fixture exactly.
4. Task-item link: a task and item from different projects are refused; the sprint board shows tasks
   across phases for the sprint only.
5. Approval: no caller, including an agent with `move`, can move any task into `Done` without a
   current approval for the current revision and implementation ref; self-approval is refused;
   changing title, description, assignee, phase, tag, item link or dependencies invalidates an
   existing approval; a human override is logged and visible in the task events.
6. Membership: the fifteen tests in section 2.3 pass; counts return only the caller's project for an
   agent; human and boss are unchanged.
7. Reliability: `/api/ready` returns 503 when the DB is unreadable; a killed process restarts under
   the supervisor; a backup restores to a temp path and row counts match; a second instance refuses
   to start; `npm test` is 100 percent (no known flake); `tsc` is clean in both workspaces.
8. Migration: `0009`, `0010` and `0011` applied to a copy of the live DB leave message and event
   counts unchanged; the documented rollback (restore copy, previous commit) is exercised once.
9. Contract: `BOARD.md` and `PROTOCOL.md` describe items, sprints, `plan`, `approve`, `Board:`,
   refusal codes, and membership; `GET /api/tasks/meta` lists every capability the caller holds.

### Gate 2 - Agent-operated Scrum

The system delivers board work to the accountable agent, within authority, reliably across restarts.

1. One assignment event produces exactly one prompt to the assignee; replaying the same event id
   produces none.
2. A refused forward move caused by a dependency produces one notification to the blocked task's
   assignee; the later unblock produces one; fifty rapid events produce at most the notifications the
   trigger list allows, never one per update.
3. Notification bodies carry no authority and use the documented `Board:` prefix; `PROTOCOL.md`
   states it is advisory.
4. Restart test: stop the server with a pending notification, start it, and the notification is
   delivered at least once and not lost; a crash in the accept/mark window may duplicate it once, and
   the duplicate is harmless because the body tells the agent to read the board.
5. Stop switch: with notification disabled, zero prompts are sent and the board still records
   everything.
6. A registered agent with a token can complete the full loop unaided: receive an assignment, read
   the board, move through statuses, request approval, be approved, move to `Done`.
7. An agent whose session is stopped stays visible as assigned and blocked; no automatic
   reassignment, no silent loss.
8. Presence is **not** required to pass Gate 2; if present, it must not be the mechanism that makes
   delivery work.

### Gate 3 - Sustained office

Two consecutive sprints run with agent delivery, no manual database intervention, and no lost or
duplicated notification.

1. Presence reports busy, idle or unknown correctly within one turn; after a restart every agent is
   `unknown`, never stale `busy`.
2. Burndown is derived from task events and annotated with scope changes; the report reconciles with
   sprint rows to the item.
3. Activity timeline shows item, sprint, task and approval history for a project.
4. Event retention keeps at least 90 days and pruning never breaks a report inside that window.
5. Backup verification runs weekly and a restore drill is recorded.
6. Metrics come from real sprints only; no target-setting or forecasting feature exists.

---

## 11. Additional architectural consequences discovered in this reconciliation

| # | Consequence | Why it matters | Action |
|---|---|---|---|
| C1 | SSE is unauthenticated and unfiltered; task payloads carry project names and ids | REST isolation does not stop observation on loopback | accept and document, or add filtered SSE later |
| C2 | `counts` is global | a membership hole remains if only by-id paths are fixed | scope counts (T11) |
| C3 | `task_events` has no `task_id` index | approval history and reports read events per task | add `(task_id, id)` index in `0009` |
| C4 | `created_by` does not exist; delete infers the creator from the `created` event | approval separation of duties needs a stable owner, and a legacy task may lack the event | add `created_by` by `ALTER` in the approval migration, backfill from the event where present |
| C5 | The capability seed runs only when the table is empty | a new capability cannot be added by seed alone | seats go in a data migration; the 39-row test becomes 42 |
| C6 | Membership ties office agents to `Agents-Lobby` | Sumit and the others cannot work TaskFlow tasks until they are registered per project | staffing a project becomes a prerequisite; document it |
| C7 | Notification targeting must be membership-aware | otherwise the bridge creates cross-project prompts | filter in the outbox, not in the prompt port |
| C8 | Approval requests are a delivery problem | a reviewer who is never told cannot approve | add the approval trigger to the P2 list |
| C9 | `plan` must reach the web cap list and the settings matrix | a matrix that omits a real capability lies to the human | one release for schema, API, UI and docs |
| C10 | Sprint completion with unfinished items is normal | Gate 1 must not require 100 percent completion | carryover is part of the definition of done for the sprint |
| C11 | `GET /api/tasks?project=unknown` returns `[]` | indistinguishable from an empty project, and it is the current cross-project list behavior | return 403 for non-members and `[]` only for members; keep 404 off the table |
| C12 | Subtask deletion vs approvals | `ON DELETE CASCADE` removes approval history silently | accepted: the audit trail for deletes already lives in `events` |
| C13 | Rebuilding `tasks` drops any future triggers or views | none exist today; the migration test must assert the new schema matches the drizzle snapshot | covered by the parity test |

---

## 12. Open questions for the human

1. **[DECISION] D-D scope:** does the human want to be exempt from the revision check when acting as
   approver, or only to have a logged override? The addendum assumes a logged override that skips
   the check.
2. **[DECISION] C6:** should office agents be registered per project now (one scrum-master entry per
   registered project), or is the office intended to stay on `Agents-Lobby` only?
3. **[DECISION] C1:** is unauthenticated SSE acceptable permanently on loopback, or should it become
   token-authenticated and project-filtered in P2?
4. **[DECISION] D-A1:** if the `tasks.project` migration is rejected, do planning tables take the name
   (consistent, weaker) or keep ids and accept a resolution boundary (inconsistent, stronger)?

---

## 13. What this addendum does not change

- The rejected model points stand: no `backlogs` entity, no `tasks.sprint_id`, no ceremony screens,
  no scheduler, no capacity enforcement, no burndown before three real sprints.
- The module split stands: a new planning module that reads tasks through a narrow port.
- The reliability split stands: `/api/health` is liveness, `/api/ready` is the DB signal.
- The wire contract stands: `project` remains the project name in every task payload.
