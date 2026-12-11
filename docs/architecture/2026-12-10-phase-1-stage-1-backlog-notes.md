# Phase 1 Stage 1 - Backlog foundation implementation notes

Date: 2026-12-11

Scope: migration `0012`, the `planning` server module, the workspace Backlog panel, and the
capability/seed changes. This note records the deliberate Stage 1 boundaries and the code choices
where the design left a status open.

## Deferred to later stages (not silently missing)

- **Planning events are deferred.** No `planning.*` event type is added and no publish happens on
  create/move/transition. No Stage 1 consumer exists (the panel refetches after each action); the
  best-effort event contract (R-72) belongs with the sprint/report stage that consumes it. This is
  the "state the deferral" option recorded here and in the implementation report.
- **`done` cannot observe linked tasks.** `tasks.backlog_item_id` is added by `0013`, so the service
  is wired with `linkedTasksOf: () => []` and Stage 1 completion requires the human/boss override
  (`item_not_completable { reason: 'no_linked_tasks' }` otherwise). The injected-reader arms for
  `no_linked_tasks` / `open_tasks` are covered by service tests.
- **The 41 D2 probes are 0013 scope.** They verify `task_approvals` / `task_bypass_authorizations`,
  which do not exist in a Stage 1 database; they are re-run on the frozen harness and on an external
  reference database, and must be re-run against the migrated database after `0013`.

## Known limitations accepted for Stage 1 (QA closure review)

- **NEW-02 - concurrent ready + acceptance-criterion clear.** `PlanningService.update` validates the
  prospective ready-AC from the row read *before* the immediate transaction. If another request marks
  the item ready in that window, the guarded `UPDATE` fails its `chk_backlog_ready_ac` CHECK and the
  request surfaces as HTTP 500. The transaction rolls the whole patch back, so the row is never
  partially written or corrupted (verified with a two-connection interleaving probe). Accepted as a
  bounded Stage 1 risk. **Required before claiming concurrency safety:** a deterministic two-connection
  test that marks the item ready between the pre-read and the write, plus a decision whether to
  re-read inside the transaction or map the CHECK failure to 400.
- **NEW-03 - the `done` gate reads linked tasks outside the write transaction.** The read
  (`linkedTasksOf`) happens before the transaction that writes `done`. Stage 1 wires
  `linkedTasksOf: () => []`, so the gate is inert and completion requires the human/boss override.
  No Stage 1 behaviour relies on a concurrency guarantee here. **Required with `0013`:** move the read
  inside the transaction (or accept the same bounded risk) when task links exist.
- **Planning events** are deferred (see above), and no Stage 1 consumer exists.

## Code choices where the design names a code but not a status

- Moving, ready-marking or completing a **dropped** item answers `409 item_dropped` (409 everywhere,
  per QA).
- Ready/drop on a **done** item, and reopen on a **ready** item, answer `409 status_conflict`; the
  lifecycle only defines transitions into and out of `done`.
- `done` from `open` answers `409 item_not_ready`. Justification: `item_not_ready` is a named
  planning code in the v7 inventory; `item_not_completable { reason }` is specified for the
  linked-task gate with the reasons `no_linked_tasks` / `open_tasks`, so reusing it for "not in the
  ready state" would overload a documented reason list.
- Reopen is human/boss only (`403 human_only`) and refuses with `409 item_scheduled` when an open
  membership exists (tested with an injected membership; the sprint tables arrive later).
- List pagination defaults to 25 and rejects `limit > 100` with `400 validation_error`.

## Seeding and overrides

- `0012` inserts the three `plan` seats unconditionally.
- `seedTaskDefaults` no longer uses the `human` row as a sentinel. It inserts the explicit matrix
  per row with `INSERT OR IGNORE`, then applies `role_seat_overrides` (`granted=0` deletes the pair,
  `granted=1` inserts it). Repeated startup is a no-op, and a settings revoke/grant survives a
  restart.
- Settings return known capabilities in the canonical `CAPABILITIES` order; unknown legacy pairs
  keep their stored order at the end.

## Project removal

`DELETE /api/projects/:id` keeps the task guard first and then refuses with
`409 project_has_planning_data` details `{ backlogItems, sprints: 0 }` while backlog items exist.
