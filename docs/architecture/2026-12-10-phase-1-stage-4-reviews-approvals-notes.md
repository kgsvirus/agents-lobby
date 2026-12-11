# Phase 1 Stage 4 - Reviews, approvals and Boss bypass

Date: 2026-12-11

Scope: migration `0015`, revision-bound approvals, human-authorised Boss bypass,
sprint review/retrospective with actions, the `approve` seat, and the UI. This
note records the boundaries, hashes and the two evidence adaptations.

## Migration 0015

- `tasks` additive: `revision INTEGER NOT NULL DEFAULT 1`,
  `implementation_ref TEXT NULL`, `implementation_ref_norm TEXT NOT NULL DEFAULT ''`
  with the two harness CHECKs, and `created_by TEXT NULL` backfilled from each
  task's oldest `created` event.
- `task_approvals` and `task_bypass_authorizations` reproduce the frozen harness
  DDL (columns, CHECKs, both-direction composite uniques/FKs, K21) and its seven
  triggers verbatim (`t4_approvals`, `t12_approvals_delete`, `t13_no_delete`,
  `t16_terminal_immutable`, `t7_transitions`, `t7_bindings`, `t17_bypass_insert`).
  The two circular composite FKs are authored in the SQL because drizzle's
  `foreignKey` builder cannot express them.
- `sprint_reviews`, `sprint_retrospectives`, `sprint_retro_actions` per v4 2.6,
  plus `T6_reviews`, `T6_retros`, `T8_reviews`, `T8_retros`, `T11_retro_actions`.
- Seats: `approve` added for human, boss and qa-reviewer only (44 -> 47); the
  scrum-master keeps plan without approve; the 0012 override model is untouched.

Hashes (SHA-256):

| File | SHA-256 |
|---|---|
| `0015_phase1_reviews_approvals.sql` | `1425c5e6c7803db14e5f478f24619da9026e6ed5059ff1a475da6af960e8786f` |
| `meta/0015_snapshot.json` | `51a1815a2dcb21bd9015654d3bb6a6861d3724c97a30c0f96ac92a93afbe63d7` |

Unchanged: `0010` `42e8f76c...`, `0011` `403c775b...`, `0012` `df9bbdcc...`,
`0013` `c16627fc...`, `0014` `dd8d2109...`.

## Approval / bypass semantics

- Decisions bind to the task's current `(revision, implementation_ref_norm)`.
  Any bump-matrix change (title, description, assignee, tag_id, phase,
  backlog_item_id, implementation_ref) increments `revision` and re-derives the
  norm in the same transaction, so old evidence is stale.
- The Done gate uses `latest_for_pair`; `latest_overall` only classifies a
  bypass kind. Refusals: `approval_required`, `approval_rejected`,
  `approval_stale` (a decision exists only for another pair).
- Self-approval for `approved` is refused when the actor is the task's assignee
  or creator. A `rejected` decision is always allowed (append-only), which is how
  a settled pair becomes unsettled again.
- Bypass creation is human-only, bound to the current pair, `expires_at >
  authorized_at`; creation follows the eligibility table (settled ->
  `approval_exists`; live -> `bypass_authorization_exists`; expired -> T7
  supersede then create; revoked/superseded/consumed -> create).
- Consumption is boss-only and named-boss-only. It inserts the approval FIRST
  (FK1/T17), then conditionally consumes the authorisation (FK2); a zero-row
  update rolls the approval back. The clock bounds are the v8-r1 harness ones.

## Review / retrospective

Terminal sprints only (`409 sprint_not_terminal`), one immutable record each
(T6/T8), participants as a JSON array. Actions are mutable and delete-protected
(T11); each action may become a backlog item once, in one transaction, else
`409 action_already_linked`.

## QA fixes (F-S4-1..F-S4-4)

- **F-S4-1 (T7 clock skew).** Revoke, consume and supersede now source
  `terminal_at` from the database clock directly in the statement
  (`strftime('%Y-%m-%dT%H:%M:%fZ','now')`); the consume WHERE and the supersede
  WHERE use the same database clock for `expires_at`. Approval `ts` is also the
  database clock. The T7 trigger bodies are byte-identical; the fix is entirely
  in the repository SQL. Measured 4000/4000 revokes and 4000/4000 supersedes
  with zero aborts (`docs/architecture/evidence/stage4-t7-clock-measurement.ts`).
- **F-S4-2 (busy family).** The approval service now maps the whole
  `SQLITE_BUSY*` prefix to `503 database_busy`, matching the chat module; a
  synthetic `SQLITE_BUSY_RECOVERY` / `_TIMEOUT` / `_SNAPSHOT` unit test covers it.
- **F-S4-3 (probe coverage).** The external Stage 4 variant has one additional
  probe (42 total) that performs revoke and supersede with the database clock.
  With `PRE_FIX_TERMINAL=1` it emulates the old JS timestamp and aborts
  (`SQLITE_CONSTRAINT_TRIGGER`), so it would have caught F-S4-1; without the
  flag it passes.
- **F-S4-4 (doc traceability).** `2026-12-10-phase-1-v7-data-model.md` describes
  FK (1) with the 4-column form; the normative model is the RFC v8-r1 6-column
  form (adds `human_authorizer`/`boss_actor`). The old document is not edited;
  0015 follows the frozen harness and the v8-r1 corrections. Treat v8-r1 as
  normative for FK (1).

## Evidence adaptations

- `docs/architecture/evidence/stage4-d2-probes-external.cjs` is generated from the frozen harness.
  Only `fresh()`/fixtures changed: each probe runs on a real migrated 0000..0015
  in-memory database, and the five REF probes' direct task inserts carry the
  real NOT NULL fixture columns. Probe values and assertions are unchanged.
  Results: external 42/42 (41 original probes plus the T7-CLOCK probe added
  below); frozen harness 41/41.
  Hashes: frozen `fa18679e29f56bc49f3caf92577c01c6d3fe91d28009d32c774742926d7ce524`;
  external `b0f04424b4a12c7a5567df68db9a3f3d6f8c662da89094cce47790d3c2efa653`.
- T7-CLOCK is the one added probe: 200 revokes and 200 supersedes written with
  strftime('%Y-%m-%dT%H:%M:%fZ','now') as 	erminal_at, expected to be
  accepted. With PRE_FIX_TERMINAL=1 the same probe substitutes a JS timestamp
  and fails, which is what makes it discriminating. It is a DB-level probe: it
  guards the trigger/clock contract, not the service path (the service can no
  longer supply a timestamp at all).
- Concurrency: two independent `better-sqlite3` connections. Because the driver
  is synchronous, the interleave is deterministic: the first connection commits
  and the second observes the committed terminal state (a recording store proxy
  asserts the observation). The revision-bump race uses a proxy that bumps on
  the second connection immediately before the consume transaction, proving the
  in-transaction pair re-read refuses rather than applying to the newer revision.

## Deferred (not silently missing)

Reporting dashboards, planning events, analytics and automation remain out of
scope. No `0016`.
