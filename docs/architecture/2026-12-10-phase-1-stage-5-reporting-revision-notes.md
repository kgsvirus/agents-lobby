# Phase 1 Stage 5 - Scrum reporting and revision hardening

Date: 2026-12-11

Scope: the read-only project Scrum report (`GET /api/reporting/scrums`), the
Reports UI, and migration `0016` (the revision guard). No new tables, no
analytics store, no planning-events table.

## Migration 0016 - revision invariant only

`0016_phase1_revision_guard.sql` contains only `T18_revision_guard` (no tables,
no columns). Justification for the number: the design's migration list is
already split across stages (0012 backlog, 0013 sprints, 0014 task integration,
0015 reviews/approvals), and the hardening is required by the revision
invariant, not by reporting. `0010`-`0015` are unchanged.

`T18_revision_guard` (BEFORE UPDATE ON tasks) aborts when:
- a bump-matrix field changed (`title`, `description`, `assignee`, `tag_id`,
  `phase`, `backlog_item_id`, `implementation_ref`, compared with `IS NOT`) and
  `NEW.revision <> OLD.revision + 1`; or
- no matrix field changed and `NEW.revision <> OLD.revision`.

The service's `TaskRepository.update` was consolidated into ONE UPDATE that
carries every changed field, `revision = revision + 1`, the derived
`implementation_ref_norm`, and `updated_at`; the separate `bumpRevision` call
and its prepared statement are gone. Status-only `move()` stays outside the
matrix (revision unchanged) and is allowed.

Layers:
- DB: T18 forbids under-bumping and spurious bumping, including direct SQL.
- DB: `chk_tasks_implementation_ref_norm` keeps the norm derived from the ref.
- Service: only actual field changes reach `update` (no-op PATCH does not bump).
- Outside the boundary: `status`, `project_id`, `created_by`, `created_at`,
  `updated_at` are not revision content. `project_id` moves while linked are
  already refused by T5b; status moves are deliberate and excluded.
- `implementation_ref_norm` is derived, not a matrix field; it is bound
  explicitly in the same UPDATE because SQLite evaluates SET expressions against
  the old row.

## Reporting - metric definitions (as implemented)

All backlog counts are counts of **backlog items**, not tasks.

- `total`: items in the project.
- `open`, `ready`, `done`, `dropped`: items by stored status.
- `linked_to_tasks`: items with at least one `tasks.backlog_item_id` row.
- `with_incomplete_linked_tasks`: items with at least one linked task whose
  status is not `Done` (this implies at least one link).
- `scheduled_now`: items with an OPEN sprint membership (`removed_at IS NULL`).
- `carried_ever`: items with at least one CLOSED membership whose outcome is
  `carried`.
- Counts are not mutually exclusive: one item can be done and linked, etc.

Sprint outcomes (`completed`, `carried`, `dropped`) are read only from CLOSED
membership rows (`removed_at IS NOT NULL`), grouped by `outcome`.
`open_memberships` is a separate number and is only meaningful for the active
sprint. Closed sprints are immutable (T2/T9/T10), so their outcome totals never
change after later edits. No velocity, burndown or other derived metric is
computed.

`authorizations.expired_now` = `terminal_kind IS NULL AND expires_at <= DB now`.

The wire is snake_case, consistent with the rest of the API.

## Activity sources and gaps

The feed is derived only from stored rows, newest first, bounded to **100**
entries. Sources: backlog_items.created_at/by; sprints created/started/ended;
sprint_items added/removed/outcome; sprint_reviews and sprint_retrospectives
author/created_at; sprint_retro_actions created/updated_at; task_events
(created/updated/assigned/moved/commented); task_approvals (approved/rejected);
task_bypass_authorizations (authorized/consumed/revoked/superseded, with the
consumed approval's boss actor). `actor`/`actor_kind` are null where the row
stores none; nothing is inferred.

`gaps` lists what is not recorded so the UI can say "not recorded":
- backlog ready/drop/reopen transitions have no actor (drop only has a time);
- backlog reordering is not recorded;
- backlog item edits after creation are not recorded;
- sprint start/completion/cancellation timestamps have no actor;
- retro action updates have `updated_at` but no updater;
- bypass supersession has no actor;
- task dependency events are stored but are not part of the feed.

## UI and permissions

`ProjectDetail` gained a "Reports" button next to Backlog/Sprints; `ReportsPanel`
renders overview, active sprint, sprint history (outcomes, carryover, review
presence), review/retro history with actions and backed items, approval and
authorization audit, the activity feed with "actor not recorded", and the gap
list. Empty states are distinct ("No sprints yet.", "No history.", "No recorded
activity."). The view needs `read` plus project membership. The contract has no
human-only audit rule, so none was invented.

## QA precision notes (F-S5-2 / F-S5-3)

- **F-S5-2 - `settled`/`superseded_by` meaning.** Those fields are computed
  against the task's CURRENT pair `(revision, implementation_ref_norm)`. They
  answer "is this decision the settled one for the current pair", not "was this
  decision replaced later". An approval whose revision has moved on can
  therefore report `settled: false` and `superseded_by: null` (the task has no
  decision for its new pair yet). No behaviour change; the server and web
  payload types carry the same comment.
- **F-S5-3 - the 0016 snapshot has no schema delta.** Drizzle does not model
  triggers, so the 0016 snapshot's table payload is identical to 0015. It is
  recorded as a valid successor (a fresh snapshot `id`, `prevId` = 0015's
  `id`) rather than a byte-identical copy: a duplicate `id`/`prevId` makes
  `drizzle-kit generate` refuse the snapshot graph as a collision. With the
  successor id pair, `drizzle-kit generate` reports "No schema changes, nothing
  to migrate" (verified), creates no 0017, and the schema does not drift. The
  trigger lives only in the migration SQL and is asserted by name in
  `migration-0016-revision-guard.test.ts`.

## Verification additions

The 0016 trigger is covered by `migration-0016-revision-guard.test.ts` and
`revision-guard.test.ts` (per-field matrix, no-op, status-only move, direct SQL
negatives, atomicity). Reporting is covered by `reporting.test.ts` and
`web/test/reports-panel.test.tsx`. The frozen 41-probe harness and the 42-probe
external variant remain green; the Stage 4 clock measurement remains 4000/4000.
