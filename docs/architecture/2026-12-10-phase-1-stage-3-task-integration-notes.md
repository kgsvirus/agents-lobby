# Phase 1 Stage 3 - Task to backlog integration implementation notes

Date: 2026-12-11

Scope: migration `0014`, `tasks.backlog_item_id`, the T5 project-scope triggers,
the real completion gate, linked-task projections in the sprint/backlog read
models, and the board link control. This note records the Stage 3 boundaries,
the baseline hashes, and the concurrency techniques used in the evidence.

## Migration 0014

- Adds exactly `tasks.backlog_item_id` INTEGER NULL with
  `REFERENCES backlog_items(id) ON DELETE RESTRICT`.
- Adds two triggers:
  - `T5a_tasks` BEFORE INSERT: abort when `NEW.backlog_item_id` is set and no
    backlog item with that id belongs to `NEW.project_id`.
  - `T5b_tasks` BEFORE UPDATE: the same check against `NEW.project_id`, so both
    relinking and moving a linked task to another project abort.
- No revision, implementation_ref, approval/authorisation tables or approve
  seats: those are Stage 4. No task_events index.
- Generated with `drizzle-kit generate`; the generated `ADD COLUMN` dropped the
  target's `ON DELETE restrict`, so the statement was corrected to match the
  declared schema, then the two triggers were appended.

Hashes (SHA-256):

| File | SHA-256 |
|---|---|
| `migrations/0014_phase1_task_integration.sql` | `dd8d2109317e73816e5c6a28715b87b7a7c0b5c1521859bd10831f2c96e538e4` |
| `migrations/meta/0014_snapshot.json` | `60af17ecf174a01115bf1764e8a074c48e0a016b11649ae17a54c10a7fa3790f` |

Unchanged baselines: `0010` `42e8f76c...`, `0011` `403c775b...`, `0012`
`df9bbdcc...`, `0013` `c16627fc...` (the Stage 2 recorded values).

## Completion gate

`PlanningService.done` reads the linked tasks inside the immediate write
transaction. Semantics are unchanged:

- no linked task -> `409 item_not_completable` `{reason:'no_linked_tasks'}`
- any linked task not `Done` -> `409 item_not_completable` `{reason:'open_tasks'}`
- human/boss with a non-empty `override_reason` writes the override trio and
  completes; an agent override -> `403 override_forbidden`
- status precedence is unchanged: dropped -> `item_dropped`, done -> no-op,
  open -> `item_not_ready`.

Every refusal writes nothing; the tests compare the full `backlog_items` row
before and after.

## Linked-task projections

- `GET /api/backlog` items add `linked_tasks`, `linked_tasks_done`, and
  `sprint` (the open membership's sprint, or null).
- Sprint detail items add `linked_tasks`, `linked_tasks_done`.
- Task list/detail items add `backlog_item_id` and `backlog_item`
  (`{id, number, title, sprint}`), joined through the open sprint membership.
- Existing response fields are unchanged.

## Board

`FlowBoard` keeps its presentational layout. A card shows its backlog item
(`Backlog #N title` plus `Sprint #M name` when scheduled). A caller with
`update` gets a link control that sends `PATCH /api/tasks/:id`
`{backlog_item_id}`; the empty option sends `null` (unlink). `BacklogPanel` and
`SprintPanel` render `done/total` linked-task counts.

## Hard delete of a linked backlog item

There is no API hard-delete path for a backlog item. The FK RESTRICT is the
refusal: a direct `DELETE FROM backlog_items` for a linked item aborts at the
store, and no route can turn that into a 500. This is asserted in the migration
test. Project removal keeps its existing guards (`project_has_tasks` first,
then `project_has_planning_data`), so it cannot orphan a link either.

## Concurrency evidence technique

- Cross-sprint scheduling: connection B commits an open membership first; a
  store proxy on connection A returns a stale "no open membership" for the
  pre-check. A's insert hits the real partial unique and maps to `409
  item_already_scheduled`. The test asserts B's row exists on disk at the
  interleave and that exactly one open membership remains.
- Completion gate race: a store proxy flips the linked task's status on a second
  connection immediately before the write transaction starts. Both directions
  are covered: Done -> On-going (refusal `open_tasks`) and To do -> Done
  (completion succeeds). The in-transaction read is what decides, not the
  pre-read.

## Deferred (not silently missing)

- Approvals, bypass authorisations, revision and `implementation_ref` are Stage
  4. No approval table, seat, or task column from that stage was added here.
- Planning events remain deferred.
- Review/retrospective and reporting are later stages.
## Accepted non-blocking findings (Stage 3 QA)

- **F-S3-1 - unused exported types.** LinkedTaskStatus and the pre-existing
  MembershipState are exported from planning/domain/backlog.ts and referenced
  nowhere. Harmless dead types; remove them if that file is next materially
  changed.
- **F-S3-2 - the link pre-check runs before the task write transaction.** The
  service validates the backlog item before opening its transaction; T5 is the
  authority inside the write. This is benign only while acklog_items.project_id
  is immutable and no backlog-item delete route exists - both structural
  assumptions. If either changes, move the check inside the transaction or map
  `SQLITE_CONSTRAINT_TRIGGER` to `409 project_mismatch`, because the tasks
  paths have no constraint mapping and would surface a 500.
- **F-S3-3 - the projection fields are not in the v8 API contract.** The set
  (linked_tasks, linked_tasks_done, sprint, acklog_item) is described in
  this note but not in 8-api.md; server and web types agree. Traceability gap
  only.
- **F-S3-4 - a nonexistent backlog item id aborts with the cross-project
  message.** T5a/T5b use one NOT EXISTS, so a missing item is refused as a
  project mismatch. The service returns `404 item_not_found` first, so no caller
  sees it.
- **F-S3-5 - a task may be linked to a terminal (done/dropped) backlog item.**
  No contract rule forbids it and the completion gate still applies to the item;
  the board's candidate list is not filtered by status. Deliberate: filtering is
  a UX decision, not an integrity rule.
- **F-S3-6 - one unreproducible full-suite failure.** One run in the QA window
  reported 855/856; the failing test was not captured. Eight consecutive full
  runs afterwards (QA 3, boss 5) were 856/856 green. Recorded as open evidence,
  not as closed. If it recurs, capture the full output - a data-integrity suite
  failing once is worth a name.

## Stage 4 numbering

The design's migration `0013` bundled this stage's linkage with the approval
and bypass tables. The real sequence split it: `0013` is sprints (Stage 2),
`0014` is linkage (Stage 3), so Stage 4's approvals/bypass/evision/
implementation_ref/pprove seats belong in **`0015`**. Do not renumber
`0010`-`0014`.