# Phase 1 Implementation Plan - Scrum Planning Environment (Revision 2)

Date: 2026-12-09
Status: planning only. **Not authorized for implementation.**
Owner: Sumit (scrum-master). Domain review: Jap (product-architect). QA review: Nia (qa-reviewer).
Consolidated by the Boss after the ten-item reconciliation.

Authority: `docs/architecture/2026-12-09-final-decision-record.md`, its addenda, the Phase 0
checkpoint, and the ten reconciliation items accepted by the human. Where this revision changes an
earlier document, the deviation is named.

## 1. QA status (exact)

- Jap: items 1, 2, 3 and 4 agreed.
- Nia: items 1, 2, 3 and 4 agreed; items 5-10 signed. Item 1 resolved when the scoped 404 was
  documented; she withdrew the 409 suggestion and confirmed the rule.
- Item 4 record: **AGREED and confirmed.** Nia confirmed the four date lines she will test and the
  details split: `ended_at` with `completed_at` dropped; whole PATCH plan-only with
  `409 sprint_conflict{details.status}`; a malformed date is the Zod issue array
  `[{path, message:'invalid_date'}]`, while `dates_incomplete` and `date_range` are service objects
  `{reason, missing?}`; the strict per-column date CHECK. No condition remains open.
- Item 1 record: both reviewers. `after_id` is resolved within the moved item's project; an id from
  another project is indistinguishable from an unknown id and answers `404 item_not_found`. 403 stays
  reserved for a membership denial on the moved item. Nia withdrew the 409 suggestion and agreed
  item 1.
- Item 3 record: Nia asked for explicit UI acceptance: failure rendering, a carryover control, reorder
  ends as a disabled control, and a scope line. The plan adds the Done toggle; Reopen, the zero-task
  override and item delete stay API-only; the UI report renders completed sprints, with cancelled
  reports served by the API/fixture.
- Report rule: the split invariant Nia conditions on is the one in section 7: `total = count(U)`,
  the outcome partition always holds, and `committed + scope_added` chains only when started.
- Coverage: two reviewers on items 1-4; Nia on items 5-10. No single-reviewer item.
- Item 3: Nia's final correction accepts the Done/Reopen toggle. Done is enabled only when the
  precondition holds (at least one linked task, all Done); a race renders the 409. Reopen is
  human-only on done/dropped and appends per the position rule. The zero-task override, item delete
  and reopening a scheduled item stay API-only. The report endpoint serves terminal sprints; the UI
  renders completed sprints by default. Terminal (completed and cancelled, never-started included) is
  a pending human choice: one extra UI test branch, no extra code.
- v4.1 tightens the report to terminal sprints only: planned and active answer
  `409 sprint_conflict`, and live progress is the sprint board. Adopted; no `open` bucket.
- UI report decision: completed-only is the frozen default (v4.5/v4.7). Terminal (completed and
  cancelled, including never-started) is a pending human choice: one extra UI test branch, no extra
  code. Say terminal and it is a one-line change.
## 2. Outcome and scope

A human can groom a backlog, plan a sprint, watch execution on a sprint board, complete or cancel
with carryover, read a report that reconciles to the rows, and approve every transition into `Done`
with a human override. Every route is capability- and membership-gated. Agent-operated delivery
(notifications) remains Gate 2.

## 3. Sequence and dependencies

Each step ends with both typechecks clean and the suite green. Migrations run on a stopped server
after a verified copy. Only 1.3 and 1.4 may run concurrently; 1.5 onward is serial.

| # | Deliverable | Depends on | Estimate |
|---|---|---|---|
| 1.1 | Migration 0010: `backlog_items`, `sprints`, `sprint_items`, `project_counters`, indexes, CHECKs, T1-T3, counter seed, parity test, `plan` seats | Phase 0 | 1.5 d |
| 1.2 | Planning module skeleton, `PlanningStore`/`TaskReader` ports, wiring, meta | 1.1 | 0.75 d |
| 1.3 | Items: create, edit, numbering, position/reorder, ready, drop, done override, reopen | 1.2 | 2.5 d |
| 1.4 | Sprints: create, dates, start, complete, cancel, number | 1.2 | 1.75 d |
| 1.5 | Membership closure, unschedule, carryover, cancellation, notes (optional) | 1.3, 1.4 | 1.5 d (1.0 without notes) |
| 1.6 | Task-item link, sprint board, report, migration 0011 (link, revision, ref, created_by, approvals, T4/T5, approve seats, task-events index) | 1.5 | 2.5 d |
| 1.7 | Approval gate on every transition into `Done`, revision matrix, separation of duties | 1.6 | 2.5 d |
| 1.8 | Human override, A12 (approval survives a status round trip) | 1.7 | 0.75 d |
| 1.9 | Three-panel UI in `ProjectDetail` | 1.3-1.8 | 4-5 d, or 3.5-4.5 in option C |
| 1.10 | `BOARD.md`/`PROTOCOL.md`, grep parity, Gate 1 checklist | 1.9 | 0.75 d |

Estimate options (the human chooses):

| Option | Notes | UI | Total | Gate 1 (with Phase 0 4.75-6.25) |
|---|---|---|---|---|
| A | shipped in 1.5 | 4-5 d | 18.5-19.5 | 23.25-25.75 |
| B | cut to P2 | 4-5 d | 18.0-19.0 | 22.75-25.25 |
| C | cut to P2 | 3.5-4.5 d | 17.5-18.5 | 22.25-24.75 |

C is the only option at the accepted P1 ceiling, at the cost of a leaner UI and sprint notes moved
to P2. The item done-override stays in every option.

## 4. Schema

Storage keys on `project_id`; the wire keeps the project name.

### 4.1 Migration 0010

`project_counters`:

- `project_id` PK, FK `registered_projects(id)` ON DELETE RESTRICT
- `next_item_number` INTEGER NOT NULL, CHECK >= 1
- incremented inside the insert transaction; a hard delete never reuses a number

`backlog_items`:

- `id` PK; `project_id` FK RESTRICT; `number` INTEGER NOT NULL
- `position` INTEGER NOT NULL
- `title`; `description`; `acceptance_criteria` (one markdown block)
- `type` in `feature|enhancement|bug|debt|research` (CHECK)
- `estimate` INTEGER NULL, CHECK NULL or 1-13
- `status` in `open|ready|done|dropped` (CHECK)
- `done_override_actor`, `done_override_reason`, `done_override_at` (all NULL or all set, CHECK)
- `created_by`, `created_at`, `updated_at`, `dropped_at`
- `UNIQUE(project_id, number)`, `UNIQUE(project_id, position)`
- CHECK: `status <> 'ready' OR (acceptance_criteria IS NOT NULL AND length(trim(acceptance_criteria)) > 0)`;
  the route returns 400 and the CHECK is the store backstop. The `IS NOT NULL` arm is required:
  `trim(NULL)` is NULL, and SQLite passes a CHECK that evaluates to NULL.

`position` semantics: append is `COALESCE(MAX(position),0)+1` in one statement. A move is
`POST /api/backlog/:id/move {after_id: number|null}`; the server resequences every row of the project
1..N in one transaction, using an offset of `MAX(position)+1` read in that same transaction (not a
fixed constant, so it is collision-proof), because SQLite checks uniqueness per row. `after_id: null`
means first. `after_id` errors: unknown id `404 item_not_found`; an item in another project is also
`404 item_not_found` because the lookup is scoped to the moved item's project and no foreign row is
read (an id from another project is indistinguishable from an unknown id); a dropped item `400
validation_error`; `403 project_forbidden` only for a real membership denial on the item being moved.
`after_id` equal to the moved item is a no-op: 200 with the current ordered list and no write. There
is no range clamp, and no
density guarantee: reopen appends, a hard delete leaves a gap, and only a move resequences.

`sprints`:

- `id` PK; `project_id` FK RESTRICT; `number` INTEGER NOT NULL
- `name`, `goal`
- `start_date`, `end_date` TEXT NULL (both or neither; `end_date >= start_date`; each CHECK
  `date(d) IS NOT NULL AND date(d)=d`)
- `status` in `planned|active|completed|cancelled` (CHECK)
- `started_at`, `ended_at` TEXT NULL (UTC ISO; written by start/complete/cancel; immutable)
- `created_by`, `created_at`, `updated_at`
- `UNIQUE(project_id, number)`
- partial unique `(project_id) WHERE status='active'`
- `completed_at` is dropped as a duplicate of `ended_at` (deviation from assessment line 370,
  because cancellation also ends a sprint). `capacity_points` is omitted (no capacity enforcement).

`sprint_items`:

- `id` surrogate PK; `sprint_id` FK RESTRICT; `backlog_item_id` FK RESTRICT
- `added_at`, `added_by`
- `removed_at`, `removed_by`, `removed_reason` in `unscheduled|sprint_ended`
- `outcome` in `completed|carried|dropped`, `outcome_at`
- partial unique `(backlog_item_id) WHERE removed_at IS NULL`
- CHECK: `removed_at`, `outcome` and `outcome_at` are all NULL or all set
- a same-sprint re-add after removal is a new row

`sprint_notes` (option A; cut in B and C):

- `id` PK; `sprint_id` FK RESTRICT; `kind` in `review|retro`; `body`; `author`; `ts`
- appendable after completion

Seats: `plan` for human, boss, scrum-master (39 -> 42 rows).

### 4.2 Migration 0011 (at 1.6)

`tasks` (additive only): `backlog_item_id` NULL REFERENCES `backlog_items(id)` ON DELETE RESTRICT;
`revision` INTEGER NOT NULL DEFAULT 1; `implementation_ref` TEXT NULL; `created_by` TEXT NULL
(backfilled from each task's `created` event). Index `task_events (task_id, id)`.

`task_approvals`: `id` PK; `task_id` FK ON DELETE CASCADE; `revision`; `implementation_ref`;
`decision` in `approved|rejected|override`; `bypass_kind` in
`missing|rejected|stale|ref_mismatch|self_approval` (NULL for normal decisions); `actor`,
`actor_kind`, `body`, `ts`.

Seats: `approve` for human, boss, qa-reviewer (42 -> 45 rows; eight capabilities).

Triggers, hand-appended to the SQL and asserted by name through `sqlite_master` (drizzle-kit does
not generate triggers and its snapshot does not track them):

- T1 `BEFORE UPDATE ON sprints` when `OLD.status IN ('completed','cancelled')` -> `RAISE(ABORT)`
- T2 `BEFORE UPDATE ON sprint_items` when the parent sprint is terminal, including re-parenting
- T3 `BEFORE INSERT ON sprint_items` when the parent sprint is terminal
- T4 `BEFORE UPDATE ON task_approvals`
- T5a/T5b `BEFORE INSERT/UPDATE ON tasks` when `backlog_item_id` is set and its project differs
- No DELETE trigger: the approved task cascade delete must keep working.

## 5. API and capabilities

| Route | Capability | Notes |
|---|---|---|
| `GET /api/backlog?project=&status=&type=` | read | ordered by position |
| `POST /api/backlog` | create | project, title, type (unknown -> 400 validation_error); optional description, AC, estimate |
| `PATCH /api/backlog/:id` | update | item fields; ready requires AC and type |
| `POST /api/backlog/:id/move` | update | `{after_id: number or null}`; returns the full ordered list |
| `POST /api/backlog/:id/drop` | update | refused with `409 item_scheduled` while a membership is open |
| `POST /api/backlog/:id/done` | update | all linked tasks Done or human/boss override with `override_reason` |
| `POST /api/backlog/:id/reopen` | human/boss | done/dropped -> open; clears the override trio; `409 item_scheduled` |
| `GET /api/sprints?project=` | read | |
| `POST /api/sprints` | plan | name, goal, optional dates |
| `PATCH /api/sprints/:id` | plan | name, goal, dates; whole PATCH 409 `sprint_conflict` unless planned |
| `POST /api/sprints/:id/start` | plan | goal and at least one item; dates optional |
| `POST /api/sprints/:id/complete` | plan | frozen outcomes; `{carryover_to_sprint_id?: number or null}`; unknown 404 `sprint_not_found`; cross-project 409 `project_mismatch`; non-planned same-project 409 `sprint_conflict` |
| `POST /api/sprints/:id/cancel` | plan | every open row becomes dropped |
| `POST/DELETE /api/sprints/:id/items(/:itemId)` | plan | schedule; unschedule writes dropped/unscheduled |
| `GET /api/sprints/:id` | read | items, tasks, notes, counts |
| `GET /api/sprints/:id/report` | read | terminal sprints only; planned/active 409 `sprint_conflict`; closed identity in section 7 |
| `POST /api/sprints/:id/notes` | comment | review or retro (option A) |
| `POST /api/tasks/:id/approvals` | approve | decision, revision, implementation_ref, reason |
| `GET /api/tasks/:id` | read | adds revision, implementation_ref, approval |
| `POST /api/tasks` / `PATCH /api/tasks/:id` | create / update | optional backlog_item_id, same project |

Phase 1 UI uses the Done and Reopen routes as per-row controls and shows the linked-task completion
state, so the human can see what is ready to accept. Done is enabled only when at least one linked
task exists and all are Done; Reopen is human-only on done or dropped items and appends per the
position rule. The zero-task done override, item delete and reopening a scheduled item are API-only.
`GET /api/sprints/:id/report` serves terminal sprints; the UI renders completed sprints by default,
with cancelled and never-started reports API/fixture. Switching the UI to all terminal states is a
one-line change plus one test.

Refusal codes: `item_not_ready`, `item_already_scheduled`, `item_scheduled`, `item_dropped`,
`item_not_completable`, `sprint_not_ready`, `sprint_conflict`, `sprint_already_active`,
`project_mismatch`, `item_has_tasks`, `status_conflict`, `blocked_by_dependency`,
`approval_required`, `approval_stale`, `approval_rejected`, `revision_conflict` (409);
`self_approval`, `human_only`, `project_forbidden`, `missing_capability` (403); `item_not_found`,
`sprint_not_found`, `task_not_found`, `project_not_found` (404); `validation_error` (400).
`item_in_other_sprint` is superseded by `item_already_scheduled`. Details shapes, stated per endpoint:
on the planning/date endpoints, a malformed or non-calendar date is the Zod issue array
`[{path, message:'invalid_date'}]`; `dates_incomplete` and `date_range` are service
`validation_error` objects `{reason, missing?}`. The existing task-module 400s (`capability`,
`dependsOnTaskId`) keep object details; service 409 refusals use objects. `BOARD.md` documents both
mechanisms, not a global rule. No existing task error is migrated in Phase 1 (option a).

## 6. Lifecycle rules

### 6.1 Item

- `status` is stored: `open|ready|done|dropped`. `ready` requires a non-empty acceptance criteria and
  a type. `done` is an explicit act: at least one linked task, all Done; otherwise
  `409 item_not_completable` with `{reason:'no_linked_tasks'}` or `{open_tasks:[ids]}`. Human/boss may
  override with `override_reason`, written atomically with actor and time.
- Reopen (`done`/`dropped` -> `open`) is human/boss only, refused while a membership is open, clears
  the override trio. The earlier acceptance survives in the frozen sprint outcome and events.
- `done` is not cleared when a task later moves out of Done; a human decision is required to reopen.
- A zero-task item cannot be done without the override.
- There are no per-type acceptance criteria. Assessment section 369 defines only the type enum, and
  the only item-level AC rule is the ready rule: ready requires a non-empty acceptance criteria and a
  type. A type does not add fields or tests of its own.

### 6.2 Sprint

- Planned dates are optional at start. Start requires a goal and at least one scheduled item. The
  whole PATCH is plan-only; any PATCH on a non-planned sprint is `409 sprint_conflict` with
  `details.status` and no change, whatever the body contains.
- Actual timestamps are written by start/complete/cancel and immutable.

### 6.3 Membership closure

| Action | removed_at | removed_reason | outcome |
|---|---|---|---|
| Unschedule | set | `unscheduled` | `dropped` |
| Complete, `status='done'` | set | `sprint_ended` | `completed` |
| Complete, any other status | set | `sprint_ended` | `carried` |
| Cancel | set | `sprint_ended` | `dropped` |
| Carryover | new open row in the successor; no mutation of the old row | - | - |

- Completion reads the **stored** item status. The "at least one linked task and all Done" condition
  is the gate for setting `done` (the Done control or PATCH), not a completion rule. A done item
  whose task later moves out of Done is still completed in the frozen outcome.
- The dropped branch is unreachable at completion because a product drop requires unscheduling
  first; completion writes only `completed|carried`, while unschedule and cancellation write `dropped`.
- Carryover control: complete takes `carryover_to_sprint_id` or null. Null means carry with no
  successor ("leave in backlog"); it is the same report bucket as carried, and `carryover_out` is 0.
  Unknown id `404 sprint_not_found`; a sprint in another project `409 project_mismatch` with both
  projects; a same-project sprint that is not planned `409 sprint_conflict` with `details.status`.
  Omitted is null.
- Dropping an item is refused while it has an open membership, so no `dropped` outcome is written by
  a product drop.
- Closed rows are immutable; a same-sprint re-add is a new row. A sprint cancelled before start
  closes every row as dropped.

### 6.4 Approval

- Every transition into `Done` requires a current approval whose revision and implementation ref
  match. A move to a non-Done status does not bump the revision, so an approval survives
  `Done -> non-Done -> Done` when neither changed (test A12, same approval id). A revision bump or a
  ref change invalidates it. Human override is human-only, revision-bound, reason-required and
  append-only.

## 7. Reporting

The report endpoint is defined for **terminal sprints only** (completed or cancelled). A planned or
active sprint answers `409 sprint_conflict` with `details.status`; live progress is read from the
sprint board (`GET /api/sprints/:id`), which serves every state. This makes the closed identity true
by construction instead of adding an `open` bucket.

For a terminal sprint:

- When `started_at IS NOT NULL`:
  `U = rows where removed_at IS NULL OR removed_at > started_at`
- When `started_at IS NULL` (cancelled before start): `U = all rows of the sprint`
- `total = count(U)`
- `committed = count(U where added_at <= started_at)` (0 when no start)
- `scope_added = count(U where added_at > started_at)` (0 when no start)
- `completed/carried/dropped = count(U where outcome = ...)`

Invariants:

- `total = completed + carried + dropped` (every row is closed at completion or cancellation).
- When started: `total = committed + scope_added`.
- Cancelled before start: `committed = 0`, `scope_added = 0`, `dropped = total`.

A mid-sprint unscheduled row is in `U`, has `outcome='dropped'`, and stays in the `added_at <=
started_at` partition; removal never moves a row between committed and scope. A row added and
unscheduled before start never enters `U`. A re-add is a new row, so a closed sprint's numbers never
change. The report reads `started_at`, `added_at`, `removed_at` and `outcome`; `removed_reason` is
audit only. `carryover_out` is derived and is not a Gate 1 bucket.

## 8. Acceptance criteria

1.1 Migration 0010 parity on a copy (counts unchanged, `foreign_key_check` empty, second run no-op,
rows 39 -> 42, direct-store partial unique and CHECK negatives); trigger names present in
`sqlite_master`.
1.2 Meta lists seven capabilities for a scrum-master, not a developer; every route 403s without the
capability.
1.3 Create in an owned project; another project 403; number increments and never reuses after a hard
delete; append uses MAX+1; move by `after_id` resequences 1..N and returns the list; a stale
`after_id` of a dropped item is 400, an unknown one 404, an item in another project is 404 (the
lookup is scoped to the moved item's project); 403 only for a membership denial; `after_id` equal to
the moved item is a no-op 200 with no write; the resequence offset is MAX+1 read in the same transaction; an unknown type is 400 `validation_error` and the CHECK
rejects it at the store; ready without AC/type is 400, and a direct-store insert with `status='ready'`
and a NULL, empty-string or whitespace-only AC is rejected by the CHECK;
done with zero tasks 409 with `no_linked_tasks`; done with an open task 409 with `open_tasks`; human
override writes the trio; reopen is human/boss only and refused while scheduled; drop while
scheduled 409.
1.4 Start without goal or items 409; second active sprint refused by the database; another project
allowed; dates both-or-neither and end>=start at the route and the store; malformed dates refused at
the store (`2026-13-01` is NULL, `2026-02-30` normalises to 2026-03-02, `2026-1-1` is NULL, so all
three fail `date(d)=d`); the route returns the issue array for a malformed date and an object
`{reason, missing?}` for `dates_incomplete`/`date_range`; whole PATCH on a non-planned sprint 409 with no
change; completed/cancelled rows immutable (trigger abort).
1.5 The closure matrix above, direct-store; completion reads stored status, so a done item whose task
later moves out of Done is still completed; the dropped branch is unreachable at completion;
carryover inserts a new open row; null carries with no successor and `carryover_out` is 0; an unknown
target is 404 `sprint_not_found`, a cross-project target 409 `project_mismatch`, and a non-planned
same-project target 409 `sprint_conflict`; no next sprint still carries; cancel before start yields
total = dropped; closed rows never mutate; a re-add is a new row.
1.6 Link to another project's item 409/T5 trigger; link bumps revision; sprint board returns only the
sprint's items, tasks grouped by phase; the report answers 409 `sprint_conflict` for planned and
active sprints; the closed fixture satisfies `total = completed + carried + dropped`; a
cancelled-before-start sprint reports `dropped = total`; a mid-sprint unschedule is counted once; an
empty sprint returns zeros; project delete with items/sprints 409; item delete with a membership 409,
with a task 409.
1.7 Approval required for every transition into Done; stale/rejected/self-approval cases; revision
bumps on the specified fields and not on move/comment; approval route needs approve; rows 45; detail
exposes the fields.
1.8 Override A1-A10 and A12; immutable approval rows; dependencies and `expected_status` never
bypassed.
1.9 Three panels work end to end. The Done control is enabled only when at least one linked task
exists and all are Done; the row shows the linked-task state; Reopen is human-only on done/dropped
and appends per position. Every refused action
renders the envelope message and leaves state unchanged: ready without AC/type (400
`validation_error`, details per section 5), schedule non-ready (409 `item_not_ready`), schedule
already-open (409 `item_already_scheduled`), drop/remove with an open membership (409
`item_scheduled`). Reorder at either end is a disabled control, not an error. Complete offers a planned successor or explicit carry-with-no-target; a
non-planned target is 409 `sprint_conflict`. The UI report renders completed sprints by default; if
the human chooses terminal, it renders started-cancelled and never-started-cancelled as well.
Controls hide without `plan`; no new dependency; web typecheck and build clean.
1.10 `BOARD.md` matches every route and refusal; an agent with only the board completes the loop.

## 9. Migration strategy

- 0010: four tables, indexes, CHECKs, T1-T3, counter seed, `plan` seats. 0011 at 1.6: link, revision,
  implementation ref, created_by backfill, approvals, `approve` seats, T4/T5, task-events index.
- Both are additive. Server stopped, `npm run backup` verified, migrations run at the next start.
  The live database has 0 tasks, so the backfill is trivial; the parity test still covers rows.
- Triggers are hand-appended and asserted by name. Snapshots are regenerated; the snapshot does not
  record triggers.
- Rollback is coordinated: restore the pre-migration copy and the previous commit together. No
  code-only or database-only rollback.
- The Phase 0 checkpoint's stale "not committed, not pushed" line is updated in 1.1.

## 10. QA gates

- Direct-store negative tests for every invariant in section 4.2/4.1: indexes, CHECKs, T1-T5.
- Route tests for every refusal code above, including the details shape (Zod array vs service
  object), the date split (issue array for a malformed date, object for `dates_incomplete` and
  `date_range`), the carryover target codes, and the NULL/empty/whitespace AC CHECK.
- Revision-bump matrix, A1-A10 and A12.
- UI report test covers completed by default. If the human chooses terminal, it adds
  started-cancelled and never-started-cancelled (three branches; never-started is no longer
  fixture-only for the UI).
- Report fixture asserting the closed identity, the terminal-only 409 for planned/active, the
  cancel-before-start branch, the mid-sprint unschedule counted once, and the empty sprint. The
  completion fixture includes a done item whose task later left Done, and asserts `completed`.
- Three consecutive green suite runs, both typechecks clean, web build clean, one recorded restore
  drill, and grep parity between emitted refusal codes and `BOARD.md`.
- Nia's verdicts: 1, 2, 3 and 4 agreed; 5-10 signed. Jap: 1-4 agreed. Both reviewers on every item.

## 11. Remaining human decisions

| # | Decision | Options / recommendation |
|---|---|---|
| 1 | `approve` seats | human, boss, qa-reviewer (record D-D); confirm |
| 2 | U1 dead letters | move to Gate 2 (recommended) or Gate 1 cannot be signed |
| 3 | Scheduling and sprint transitions | under `plan` (recommended) or `update` (the reconciliation text) |
| 4 | Supervisor and backup activation | already done and verified; record as closed |
| 5 | Migration window | stop, verified copy, migrate, verify; 0 tasks today |
| 6 | Estimate option and sprint notes | A 18.5-19.5 ships notes; B 18.0-19.0 and C 17.5-18.5 defer them. C is the only ceiling option. |

## 12. Not in Phase 1

Notifications and dead letters (Gate 2), presence (Gate 3), burndown/velocity (Gate 3), task write UI
beyond the backlog and sprint panels, per-project RBAC, auto-assignment, scheduler, capacity
enforcement, drag and drop, deep links, item-level dependencies.

## 13. Definition of done (Gate 1)

All acceptance criteria pass; three green suites; typechecks and build clean; 0010/0011 verified on a
copy and applied with a backup and rollback path; the board contract matches; a human runs one full
sprint in the UI; and the decisions above are recorded. Agent-operated delivery is explicitly not
part of this definition.
