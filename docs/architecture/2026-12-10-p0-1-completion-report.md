# P0.1 Completion Report - Persistence and Schema Foundation

Date: 2026-12-10

Status: **P0.1 ACCEPTED BY INDEPENDENT QA. PASS RECOMMENDATION. NOT P0.2 AUTHORIZATION.**

Audience: the human authorizing the next stage.

P0.1 is complete for its authorized scope: the persistence and schema foundation. The independent QA review
passed with both reviewers ACCEPT. This report does not authorize P0.2, deployment, a live probe, a commit or
a push.

Companion documents:

- `2026-12-10-p0-1-implementation-record.md`
- `2026-12-10-p0-1-test-evidence.md`
- `2026-12-10-p0-1-migration-evidence.md`
- `2026-12-10-p0-1-qa-handoff.md`

## 1. Summary

| Item | Result |
|---|---|
| Scope | P0.1 persistence and schema foundation |
| Migration | `0010_large_maelstrom`, additive, after `0009` |
| Schema | 5 coordination tables; indexes, FKs, CHECKs; `system` seat |
| Repositories | Delivery, attempts, resolutions, rounds, escalations |
| System actor | read/comment only; immutable; global for project access |
| Tests | 82 files / 638 tests green; three version-2 runs |
| Migration parity | 2/2 on a populated 0009 copy |
| Backup/restore | verified; backup SHA-256 `c1c21d90...` |
| Canonical database | not migrated; read-only copy only |
| Independent QA | Nia ACCEPT; Jap ACCEPT |
| Recommendation | PASS for P0.1 |

## 2. Changed-file inventory

Version 2, branch `feat/p0-1-coordination-foundation-v2`, base commit
`dc0a240e2a5b5fe01efe926c21b4dd130612fd7d`. No implementation commit; uncommitted isolated worktree frozen
by hashes.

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

`web/tsconfig.tsbuildinfo` is a generated build artifact and is excluded.

## 3. Migration 0010

- Additive after `0009_task_project_id`; journal entry 10; tag `0010_large_maelstrom`.
- Tables: `coordination_deliveries`, `coordination_delivery_attempts`,
  `coordination_delivery_resolutions`, `coordination_rounds`, `coordination_escalations`.
- `system` seat: `INSERT OR IGNORE` of `read` and `comment`.
- `unknown_since` and `dead_cause` are constrained to their states; the `dead_cause` check requires
  `IS NOT NULL` before `IN` so SQLite's NULL-passes-CHECK behavior cannot hide a missing cause.
- FKs: delivery message/task `SET NULL`; attempts/resolutions cascade; rounds cascade.
- No down migration; rollback is restore.

## 4. Schema and constraint verification

- Fresh database: 5 tables, 11 journal entries, integrity `ok`, FK check empty.
- Populated 0009 copy: messages 1017, tasks 0, task_events 0, registered_projects 3, role_permissions 39 -> 41
  (system +2); integrity `ok`, FK check empty.
- Invalid transport state: `CHECK constraint failed: chk_coord_transport`.
- Dead without cause: `CHECK constraint failed: chk_coord_dead_cause`.
- Both sides of the `dead_cause` and `unknown_since` checks are asserted in the schema test.

## 5. Tests and builds

| Gate | Result |
|---|---|
| Server TypeScript | exit 0 |
| Web TypeScript | exit 0 |
| Web build | exit 0; Exporting 2/2 |
| Full suite | 82 files / 638 tests passed; three version-2 runs |
| Migration parity | 2/2 on a populated 0009 copy |
| Stability | three consecutive green runs |

P0.1-applicable tests and the not-run P0.2-P0.6 tests are mapped in the test evidence. No HTTP, worker,
observation, prompt, retry, reconciliation, event or live-probe test is claimed.

## 6. Backup and restore

| Field | Value |
|---|---|
| Backup | `E:\AppData\Local\Temp\opencode\p0-1-evidence\dev-backup-2026-12-09T17-15-08-282Z.db` |
| SHA-256 | `c1c21d90be89ff3da36bf0ea421c504633c6d9b61dec5c811ae3f24b2d007950` |
| Bytes | 3,153,920 |
| Restore | integrity `ok`; migration count 10; no coordination tables; pre-P0.1 counts |
| Canonical database | read-only source only; migrations 10 before and after; no coordination tables |

The migration and schema are unchanged from version 1; version 2 re-ran the migration test 2/2 at
`2026-12-09T17:30:42Z`.

## 7. Security and authorization

- `system` has `read` and `comment` only; cannot assign, move, create or approve.
- `system` is immutable in `/api/settings/roles` and disabled in the web settings matrix.
- `requireProjectAccess` treats `system` as global; the capability matrix still gates it.
- `system-actor.test.ts` and `tasks-settings.test.ts` cover the limits.
- No token principal is created for `system`; it is an internal caller kind for later stages.

## 8. Independent QA

| Reviewer | Verdict | Reviewed at | Notes |
|---|---|---|---|
| Nia (QA) | ACCEPT | `2026-12-09T17:37:23.116Z` | Verified all hashes; re-ran full suite 638/638 and migration 2/2 |
| Jap (domain) | ACCEPT | `2026-12-09T17:35:02.458Z` | No hash tool; reviewed the consistent manifest and files; did not re-run the suite |

The review request was `2026-12-09T17:34:33.576Z`; deadline `2026-12-09T18:04:33.577Z`.

Both reviewers confirmed the version-1 blocking findings are closed: zero-intended projection, accepted/inbox
timestamps, resolve authorization, `inbox -> cancelled`, and the full repository resolve/requeue proof. Both
confirmed no P0.2 leakage and no canonical database migration.

Non-blocking follow-ups (not fixed in the accepted frozen version):

- Jap N1: align the architecture wording with the archive initial-state exemption at the next documentation
  edit.
- Jap N2 / Nia N5: state the reason contract explicitly for accepted/failed versus dead/unknown.
- Jap N3: the P0.2 send path must pass `noIntended` only for true zero recipients; a missing-row message uses
  the default and is reconciled.
- Jap N4 / Nia N3: the P0.2 worker must pass the current `attempt_generation` to `expireLeases`.
- Nia N1: add a requeue test that proves `accepted_at`/`inbox_at` are cleared from a timestamped row; the code
  clears them, but the current requeue test starts from a dead row with null timestamps.
- Nia N2: the completion report relies on the version-2 build logs; Nia re-ran the suite and migration but
  not the server/web builds.
- Jap N5: keep the per-file counts as the single source for totals.

These are non-blocking and do not change the PASS verdict. They are P0.2 implementation guidance, not a reason
to reopen P0.1.

## 9. Git and freeze information

| Field | Value |
|---|---|
| Worktree | `C:\Users\user\.local\share\opencode\worktree\07a179\p0-1-coordination-foundation-v2` |
| Branch | `feat/p0-1-coordination-foundation-v2` |
| Base commit | `dc0a240e2a5b5fe01efe926c21b4dd130612fd7d` |
| Implementation commit | none |
| Working tree | modified and untracked P0.1 files; no commit, push or merge |
| Migration | `0010_large_maelstrom` |
| Full suite | 82 files / 638 tests |
| Frozen hashes | the table in section 2 and the QA handoff |

## 10. Known limitations

- No HTTP routes, worker, observation consumer, reconciliation, prompt dispatch, retries, events or dashboard.
- The canonical database was not migrated; evidence uses a copy.
- The 67-test gate is not complete; only the P0.1 subset ran.
- No live smoke, probe, commit or push.
- The live database count can move with normal server traffic; the backup is the fixed evidence point.

## 11. Recommendation

**PASS for P0.1.** The persistence and schema foundation is complete for its authorized scope, the migration
is safe by restore, the system actor is restricted, the test evidence is green and the independent QA gate
passed.

Do not start P0.2. P0.2 requires a separate explicit human authorization. Do not deploy P0.1 to the canonical
runtime, push or merge without that authorization.

## 12. Change history

- 2026-12-10: Initial P0.1 completion report. Both independent reviewers ACCEPT version 2; PASS recommendation.
