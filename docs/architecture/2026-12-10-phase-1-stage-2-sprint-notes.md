# Phase 1 Stage 2 - Sprint foundation implementation notes

Date: 2026-12-11

Scope: migration `0013`, the sprint half of the `planning` server module, the
Projects workspace Sprint panel, and the QA fixes accepted after the Stage 2
review. This note records the deliberate Stage 2 boundaries, the 0012 baseline
hashes that make "unchanged" claims checkable, and the QA fixes.

## Baseline hashes (SHA-256)

Migration `0013` is additive and does not rewrite the Stage 1 migration. The
following hashes are the Stage 1 baseline a future "0012 unchanged" claim must
match:

| File | SHA-256 |
|---|---|
| `migrations/0012_phase1_backlog.sql` | `df9bbdcc2ed9c13b774e1777d89f889d9ffdb40cc0a88921abd4e593effc8075` |
| `migrations/meta/0012_snapshot.json` | `544a4ac06c0fe50084627fab6ff542cab1defafe3ba76fbf3f9583ebe3a0ea90` |

Stage 2 files, for the same purpose:

| File | SHA-256 |
|---|---|
| `migrations/0013_phase1_sprints.sql` | `c16627fcfa468b7814ab7b17d52779f2220abd87e124a38cfb806e111978b78b` |
| `migrations/meta/0013_snapshot.json` | `76b326e42a31dde6d431047bba2e9bc860b9c1effba1b4b1e36aa02e992b2e07` |

`0010` and `0011` are unchanged from their Stage 0/1 state and have no rows in
`0013`.

## Migration 0013

- `sprints`: project FK RESTRICT, number from `project_counters.next_sprint_number`
  inside the insert transaction, dates both-or-neither with `date(d)=d`,
  `UNIQUE(project_id, number)`, partial unique `(project_id) WHERE status='active'`,
  self-FK `carryover_to_sprint_id` RESTRICT.
- `sprint_items`: sprint/item FKs RESTRICT, one open membership per item (partial
  unique `(backlog_item_id) WHERE removed_at IS NULL`), removal/outcome block
  all-NULL or all-set.
- Triggers: `T1_sprints`, `T2_sprint_items` (OLD and NEW parent), `T3_sprint_items`,
  `T9_sprints`, `T10_closed_items`.

## QA fixes after the Stage 2 review

- **P1-1 (membership gate unwired).** `app.ts` now wires `membershipsOf` to
  `BacklogRepository.membershipsOf`, a real `sprint_items` lookup, and the stale
  "no sprint tables" comments are gone. Drop/reopen still check inside the write
  transaction, so a scheduled item answers `409 item_scheduled` with no row change.
- **P1-2 (cross-sprint 500).** Scheduling now looks up any open membership for the
  item across all sprints (not just the target sprint). The unique backstop maps
  SQLite's column text (`sprint_items.backlog_item_id`,
  `sprints.project_id`) rather than an index name, so a bypassed pre-check still
  answers 409, never 500.
- **P2-1 (carryover classification).** Completion classifies by stored status:
  `done -> completed`, `dropped -> dropped`, otherwise `carried`; only carried
  (open/ready) rows are copied into the successor.
- **P2-3.** The terminal-membership refusal test now asserts the closed row is
  unchanged, not only the refusal status.
- **P2-4.** The 0012 baseline hashes above are recorded here.
- **P2-5.** Stale Stage 1 comments were swept from the planning module.

## Deferred to later stages (not silently missing)

- **Task integration (`tasks.backlog_item_id`)** is not part of Stage 2. The
  planning service still receives `linkedTasksOf: () => []`, so `done` keeps the
  human/boss override path; the `no_linked_tasks` / `open_tasks` reader arms stay
  covered by service tests.
- **Planning events** remain deferred; no Stage 2 consumer exists (the panel
  refetches after each action).
- **Review/retrospective, reporting, approvals/bypass, automation** are out of
  scope for Stage 2 and were not started.

## UI

The Projects workspace keeps one shell: `ProjectDetail` gained a "Sprints" button
that opens `SprintPanel` next to `BacklogPanel`. Reads need `read`; every write
control needs `plan`, matching the server. The panel shows the open sprint list,
create/edit, start/complete-with-carryover/cancel, membership add/remove, and a
history section with outcome tallies.
## Accepted minor findings (Stage 2 QA re-verification)

None of these change behaviour; they are recorded so they are not rediscovered as new.

- **N2 - membershipsOf is injected, not part of the BacklogStore port.** The
  member query lives on the repository and is passed to PlanningService as a
  separate dependency, so an unwired `() => []` still type-checks. That was the
  exact failure mode of the Stage 2 P1-1 defect; it is now guarded by route tests
  only. Structural fix (move it onto the port and derive the dependency from the
  store) is deferred: it touches every test fake for no behaviour change.
- **N3 - a corrupt project_counters.next_sprint_number surfaces a raw
  `SQLITE_CONSTRAINT_UNIQUE` as 500.** Unreachable today: the counter only
  increments inside the same immediate transaction that allocates the number.
- **N4 - `web/tsconfig.tsbuildinfo` is a tracked build artifact** and is rewritten
  whenever the web type-check's incremental state changes (a no-op `next build`
  leaves it byte-identical). Tracked since before Stage 1 (`3a9a4c5`) and the only
  tracked `*.tsbuildinfo` in the repo - an accident, not a convention. It should be
  untracked and gitignored in a separate housekeeping change, not committed with
  the Stage 1/2 or Stage 3 change sets.
- **Trigger ordering is service-enforced.** Nothing structurally prevents a direct
  terminal transition while memberships are still open; T2 then freezes the rows.
  The route paths close memberships first and are tested.