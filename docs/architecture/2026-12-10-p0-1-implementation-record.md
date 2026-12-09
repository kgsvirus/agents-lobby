# P0.1 Implementation Record - Persistence and Schema Foundation

Date: 2026-12-10

Status: **IMPLEMENTATION EVIDENCE - P0.1 ONLY. VERSION 2 AFTER INDEPENDENT REVIEW. NOT P0.2 AUTHORIZATION.**

Audience: the human authorizing P0.1, Nia (independent QA), Jap (domain reviewer).

This document records what P0.1 implemented, what it deliberately deferred, the changed-file inventory and the
migration details. The test evidence is in `2026-12-10-p0-1-test-evidence.md`; the migration evidence is in
`2026-12-10-p0-1-migration-evidence.md`; the QA handoff is in `2026-12-10-p0-1-qa-handoff.md`.

Companion documents:

- `2026-12-10-p0-1-test-evidence.md`
- `2026-12-10-p0-1-migration-evidence.md`
- `2026-12-10-p0-1-qa-handoff.md`
- `2026-12-10-p0-1-completion-report.md` (created after independent QA)
- `2026-12-10-p0-implementation-plan.md`
- `2026-12-10-p0-migration-and-rollback-plan.md`
- `2026-12-10-p0-test-qa-matrix.md`

## 1. Scope implemented

| Area | Implemented |
|---|---|
| Coordination domain | Delivery keys, transport states, transition invariants, projection 0/1/2/3, resolution matrix, confidence, dead causes |
| Schema | `coordination_deliveries`, `coordination_delivery_attempts`, `coordination_delivery_resolutions`, `coordination_rounds`, `coordination_escalations`; indexes, FKs, CHECKs |
| Migration | `0010_large_maelstrom.sql`; drizzle journal entry; snapshot; `system` role INSERT |
| Repositories | Delivery insert/find/claim/result/expire/resolve/requeue/stale/touch/projection; rounds; escalations |
| Module | `createCoordinationModule(sqlite)` composition only; no routes, worker or observation consumer |
| System actor | `Caller.kind` includes `system`; `roleOfCaller`; `KNOWN_ROLES`; settings immutability; web matrix lock |
| Seed compatibility | Fresh-matrix seed detects the immutable `human` sentinel so the `system` insert cannot suppress other roles |
| Tests | Domain, schema, repository, module, system actor, migration parity; existing suite updated where the system seat changes expected counts |

## 2. Existing behavior, new behavior, deferred behavior

| Class | Detail |
|---|---|
| Existing behavior preserved | Message send paths, message schema, task schema, project registry, settings routes, role matrix semantics. No prompt, worker, retry or reconciliation behavior was changed. |
| New behavior | Additive coordination tables and constraints; `system` role seat with read/comment only; repository persistence primitives; seed recognizes a fresh matrix after `0010`; web settings locks `human` and `system`. |
| Deliberately deferred | Delivery recorder, send-path claim, authority save-before-prompt, D3 authority idempotency, peer retry source, worker, leases in operation, reconciliation, observation/correlation, resolve/requeue HTTP routes, events, dashboard, notices, activity, Phase 1, P2, P3. |

## 3. Changed-file inventory

P0.1 is an uncommitted isolated worktree version. Branch: `feat/p0-1-coordination-foundation-v2`. Base
commit: `dc0a240e2a5b5fe01efe926c21b4dd130612fd7d`. No implementation commit was made; the version is frozen
by the hashes below.

| File | Lines | SHA-256 |
|---|---|---|
| `server/src/infrastructure/database/migrations/meta/_journal.json` | 83 | `9b3e33c92073db40eed2c7cec0e942c76dc0bc254bda0fbb50c644b038f00864` |
| `server/src/infrastructure/database/schema.ts` | 350 | `add9483716266d015c6bc0cf6ff2bff337284f122be25116be9a05bf094dc6fe` |
| `server/src/modules/tasks/application/caller.ts` | 64 | `14ec02fbce8657a19e65c8da70336d6abf72190de41d504a37efc7c2fa3a8ed4` |
| `server/src/modules/tasks/application/task-service.ts` | 713 | `cdfc4a2aef8c18c05433680b380079ba4f10bbfc8a0532b25f300887f0164561` |
| `server/src/modules/tasks/domain/roles.ts` | 15 | `64d5d11af27542e5467e564c552a7c024585e4b9f287179d7dc1927eb7df5624` |
| `server/src/modules/tasks/domain/task.ts` | 65 | `c4d43b2bcd4c1fc26a56ae162413932087ce08db9cbcfadc04d8a7b150629d72` |
| `server/src/modules/tasks/infrastructure/seed.ts` | 36 | `43af752e337434ea7ca2e78d6ea15ae35ec4d43ed49f3b27c73681c7b115a248` |
| `server/test/tasks-schema.test.ts` | 31 | `b86f269ea77c66e8edf8ff634ad70746784a63eab7ed6337ce228496414148d4` |
| `server/test/tasks-settings.test.ts` | 406 | `9b4ebeaa1af0f626b1324637b72460bc7e5c60cc78377bd4ca728589f85e04c0` |
| `web/src/components/SettingsDialog.tsx` | 289 | `672c5035ed6553d2e63cd21f8c70e1b08dfd2c48ab882d0d772134da7c3f1b46` |
| `server/src/infrastructure/database/migrations/0010_large_maelstrom.sql` | 141 | `42e8f76c35b796df926a258bd4c6963fdccca51112860796a34e3f74e3cbd543` |
| `server/src/infrastructure/database/migrations/meta/0010_snapshot.json` | 1512 | `866e97ceecea46b00b03e4dcd02eed8f056a3252046ab0a90ec75c102b6be242` |
| `server/src/modules/coordination/coordination-module.ts` | 25 | `fa861af99e45d59faa92b7f6934f6d53f2be50433d2ce846f5d9d858a88423cc` |
| `server/src/modules/coordination/application/ports.ts` | 209 | `5cef4d8adc571c9da2ca2c84c9739d254e8fbccdda1c7178be2c457766345372` |
| `server/src/modules/coordination/domain/delivery.ts` | 120 | `030702e2918c8f7fa7ecf55cc5afff036ea3f11810fce98199c3c500b4b69dee` |
| `server/src/modules/coordination/infrastructure/delivery-repository.ts` | 418 | `f1f9d63327c848e8faf1636740fcb9eeda054d7ec7fc82f258e23691891f0584` |
| `server/src/modules/coordination/infrastructure/escalation-repository.ts` | 53 | `1e6528505eb2a2d2398793a252ab1fec044864005b4825af40d53e4540c1b80f` |
| `server/src/modules/coordination/infrastructure/round-repository.ts` | 63 | `be3146f0d7d74602236c22053747135a87fc03d9a8062c9fcdd6ab79b55bc8d1` |
| `server/test/coordination-domain.test.ts` | 113 | `9883a6e0b11b829b0cbe65673a505994dfe76448cf89058dd7b9062fd8c010fd` |
| `server/test/coordination-module.test.ts` | 17 | `280f4733e9d049af20801c16e29f9325e1eb1c179378a8d86f6b35bf69511404` |
| `server/test/coordination-repository.test.ts` | 404 | `fdef9d3f23ea32b98e925852059b183ae3560d113a2e795c5d9987c5c3739fca` |
| `server/test/coordination-schema.test.ts` | 159 | `d8c49fe70c401ce83a4713d006c18dd4659f5f46bdbb2ea85c5657ceeb414966` |
| `server/test/migration-0010.test.ts` | 83 | `0e62aef18bbafbcf63abb1cdacfe5834e492e29b1a54b9d8529b6c48eeacb312` |
| `server/test/system-actor.test.ts` | 27 | `c1cb989b76359203daf0f0c39cea9994db30d40896ad9a63b51cafc4a21c2589` |

Working tree: the files above are modified or untracked; no commit and no push. `web/tsconfig.tsbuildinfo` was
reverted after the build; it is not part of the version.

## 4. Migration details

- Migration number: `0010`; tag `0010_large_maelstrom`; follows `0009_task_project_id`.
- Additive tables: deliveries, attempts, resolutions, rounds, escalations.
- `system` seat: `INSERT OR IGNORE` of `read` and `comment`.
- `unknown_since` is a dedicated nullable column (R3), set on entry to `outcome_unknown`, cleared on exit. It
  is indexed by `(transport_state, unknown_since)`.
- `dead_cause` is constrained to `attempt_cap` or `human_no_evidence` and must be non-null exactly when the
  state is `dead`. The check uses `IS NOT NULL` before `IN` so SQLite's NULL-passes-CHECK behavior cannot hide
  a missing cause.
- `unknown_since` must be non-null exactly when the state is `outcome_unknown`.
- FK behavior: delivery `message_id` and `task_id` are `SET NULL`; attempts and resolutions cascade; rounds
  cascade.
- Existing tables are not rebuilt. `messages` gains no column.

## 5. Deviations from the approved plan

1. **Generated migration name.** The readiness plan said `0010_*`; drizzle generated `0010_large_maelstrom`.
   The number and ordering are unchanged; the tag is recorded in the journal.
2. **`unknown_since` column.** The approved architecture exposed the age but did not list a column. The
   readiness plan explicitly allowed a dedicated column if documented (R3); it is implemented as one nullable
   column, no backfill, and set/cleared by the repository.
3. **Seed change.** The `system` insert made the empty-only role seed skip on a fresh database. The seed now
   treats the immutable `human` row as the fresh-matrix sentinel. This preserves the "do not re-seed an emptied
   role" behavior for existing databases and seeds a fresh matrix after `0010`.
4. **No app wiring.** `createCoordinationModule` is a composition root only. Routes, worker, observation and
   event emission are deferred to P0.2-P0.5. This is deliberate, not a missing P0.1 item.
5. **No commit.** The version is frozen by file hashes in the isolated worktree. No push or merge.

Version 2 corrects the independent review findings: `inbox -> cancelled` transition, zero-intended
projection, accepted/inbox timestamps, the full resolve authorization matrix, generation-scoped lease
sweeps, and the expanded repository tests. The migration files and schema are unchanged from version 1; the
repository, domain, tests and evidence documents changed.

## 6. Known limitations

- The 60 approved acceptance tests are mostly P0.2-P0.6 behavior. P0.1 implements the persistence and schema
  subset and marks the rest as not run or deferred in the test evidence.
- The repository has no HTTP routes, worker, observation consumer, reconciliation loop, prompt dispatch,
  retry, or event emission. Those are not claimed.
- The `system` actor is not reachable from an HTTP token; it is an internal caller kind and role for later
  stages. The settings route lists and locks it.
- The live canonical database was not migrated. The migration and restore were verified on a consistent
  online backup copy.
- `web/tsconfig.tsbuildinfo` is a generated build artifact and is excluded from the frozen inventory.

## 7. Freeze

- Branch: `feat/p0-1-coordination-foundation-v2`.
- Base commit: `dc0a240e2a5b5fe01efe926c21b4dd130612fd7d`.
- Implementation commit: none (uncommitted worktree).
- Migration: `0010`.
- Test suite: 82 files / 638 tests, three consecutive green runs on version 2.
- Review status: pending independent QA by Nia and Jap.

## 8. Change history

- 2026-12-10: Initial P0.1 implementation record. Persistence/schema foundation only; no P0.2 behavior.
- 2026-12-10: Version 2 after independent review. Fixed the inbox-cancel transition, zero-intended
  projection, accepted/inbox timestamps, resolve authorization matrix, generation-scoped lease sweep, and
  expanded the repository tests. Migration/schema unchanged.
