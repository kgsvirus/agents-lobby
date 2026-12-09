# P0.1 Dependency-Closure Audit

Date: 2026-12-10

Status: **READ-ONLY AUDIT. NO COMMIT. NO SOURCE MODIFICATION.**

Purpose: derive the complete accepted P0.1 change set once, instead of discovering missing files through
repeated failed commits.

**Headline:** the accepted P0.1 set is **24 files**, not five, seven or nine. But a *pure* P0.1 commit is **not
constructible** from the current worktree: three of the 24 were extended by P0.2/P0.3 after P0.1 was frozen,
and the P0.1 bytes were never committed, so they no longer exist anywhere. That is the one thing this audit
cannot fix without editing source, which is prohibited.

## 1. Authoritative baseline

Source of truth: the accepted P0.1 implementation record, section 3, "Changed-file inventory" - a 24-row table
with per-file SHA-256. Cross-checked against the P0.1 test evidence (82 files / 638 tests; 35 new test
functions) and the migration evidence.

Verification performed now: every one of the 24 hashes recomputed from the current worktree.

| Result | Count |
|---|---|
| Byte-identical to the P0.1 record | **21** |
| Extended by later phases | **3** |
| Missing | 0 |

One apparent fourth difference (`system-actor.test.ts`) was a transcription error in my own comparison string,
not a file change: record and file both hash `c1cb989b76359203daf0f0c39cea9994db30d40896ad9a63b51cafc4a21c2589`.

## 2. The complete P0.1 manifest (24 files)

Status: **E** = byte-identical to the P0.1 record; **X** = extended by a later phase, current bytes only.
Every hash below was recomputed from the worktree during this audit; the P0.1 column is the record's value.

| # | File | Why it is P0.1 | Depends on | Tests | Status / current hash |
|---|---|---|---|---|---|
| 1 | `server/src/infrastructure/database/migrations/0010_large_maelstrom.sql` | The migration itself | - | migration-0010, coordination-schema | E `42e8f76c` |
| 2 | `.../migrations/meta/0010_snapshot.json` | Drizzle snapshot of the same schema | 0010 | migration-0010 | E `866e97ce` |
| 3 | `.../migrations/meta/_journal.json` | Journal entry 0010 | - | migration-0010 | E `9b3e33c9` |
| 4 | `.../database/schema.ts` | Table and column definitions for 0010 | - | coordination-schema, tasks-schema | E `add94837` |
| 5 | `.../modules/tasks/domain/roles.ts` | Adds `system` to `KNOWN_ROLES` | - | tasks-settings | E `64d5d11a` |
| 6 | `.../modules/tasks/domain/task.ts` | `system` actor kind | - | system-actor | E `c4d43b2b` |
| 7 | `.../modules/tasks/application/caller.ts` | System actor resolution | roles.ts, task.ts | system-actor | E `14ec02fb` |
| 8 | `.../modules/tasks/application/task-service.ts` | `system` immutability (409) | roles.ts, caller.ts | tasks-settings | E `cdfc4a2a` |
| 9 | `.../modules/tasks/infrastructure/seed.ts` | `hasHuman` check; `system` in the matrix | roles.ts, 0010 | tasks-schema, tasks-settings | E `43af752e` |
| 10 | `server/src/modules/coordination/coordination-module.ts` | Composition root | ports, all repositories | coordination-module | E `fa861af9` |
| 11 | `.../coordination/domain/delivery.ts` | States, transitions, projection, resolution matrix | - | coordination-domain, coordination-schema | E `030702e2` |
| 12 | `.../coordination/application/ports.ts` | Repository contracts | domain/delivery.ts | coordination-repository | **X** `2d3d0c22` |
| 13 | `.../coordination/infrastructure/delivery-repository.ts` | Delivery persistence | ports.ts, domain/delivery.ts, 0010 | coordination-repository | **X** `b0126d91` |
| 14 | `.../coordination/infrastructure/escalation-repository.ts` | Escalation table access | 0010 | coordination-repository | E `1e652850` |
| 15 | `.../coordination/infrastructure/round-repository.ts` | Round table access | 0010 | coordination-repository | E `be3146f0` |
| 16 | `server/test/coordination-domain.test.ts` | Domain rules | domain/delivery.ts | - | E `9883a6e0` |
| 17 | `server/test/coordination-module.test.ts` | Composition root | module | - | E `280f4733` |
| 18 | `server/test/coordination-schema.test.ts` | 0010 tables, enums, constraints | schema.ts, migration | - | E `d8c49fe7` |
| 19 | `server/test/coordination-repository.test.ts` | Repository behaviour | all three repositories, helpers | - | **X** `9635b445` |
| 20 | `server/test/migration-0010.test.ts` | Fresh and populated migration | 0010, client.ts, helpers | - | E `0e62aef1` |
| 21 | `server/test/system-actor.test.ts` | System role limits | caller.ts, roles.ts | - | E `c1cb989b` |
| 22 | `server/test/tasks-schema.test.ts` | 41 permissions including `system` | seed.ts | - | E `b86f269e` |
| 23 | `server/test/tasks-settings.test.ts` | 10-role matrix, immutability | task-service, roles, seed | - | E `9b4ebeaa` |
| 24 | `web/src/components/SettingsDialog.tsx` | `system` in the settings UI | - | tasks-settings (server side) | E `672c5035` |
Supporting evidence, not part of the commit: the P0.1 implementation record, test evidence, migration evidence,
QA handoff and completion report.

## 3. The three extended files

| File | P0.1 | Now | What was added later | Phase |
|---|---|---|---|---|
| `ports.ts` | 209 lines | 221 | Repository methods for delivery record/claim/result and correlation lookups | P0.2, P0.3 |
| `delivery-repository.ts` | 418 | 503 | Delivery methods (`record`, `claim`, `recordResult`, `findByKey` ...) and correlation queries | P0.2, P0.3 |
| `coordination-repository.test.ts` | 404 | 430 | Tests for those methods | P0.2, P0.3 |

They compile without any uncommitted file: `ports.ts` imports only `domain/delivery.js` (unchanged since
P0.1); `delivery-repository.ts` imports better-sqlite3, `AppError` and `domain/delivery.js`; the test imports
the three P0.1 repositories. So committing their current bytes is coherent, but the commit would then contain
P0.2/P0.3 code inside a P0.1 commit.

## 4. Exclusions and classification

43 non-document files exist in the worktree. 24 are P0.1. The other 19 are later-phase code and tests:

| Group | Examples | Phase | Reason for exclusion |
|---|---|---|---|
| Coordination service and correlation | `application/delivery-service.ts`, `application/correlation-service.ts`, `domain/correlation.ts`, `infrastructure/opencode-session-rows.ts`, `unique-conflict.ts` | P0.2, P0.3 | Not created until P0.2/P0.3 |
| Wiring | `app.ts` | P0.2, P0.3 | Wires delivery and correlation at startup |
| Chat integration | `chat/application/chat-service.ts`, `chat/application/ports.ts`, `chat/infrastructure/message-repository.ts` | P0.2, P0.3 | Delivery recording and correlation hooks |
| OpenCode adapter | `integrations/opencode/*` | P0.3 | Inbox normalisation and correlation inputs |
| Shared schemas | `shared/schemas/events.ts` | P0.2 | New event types |
| Later tests | `coordination-correlation*.test.ts`, `coordination-delivery-p02.test.ts` | P0.2, P0.3 | Test later-phase behaviour |
| Build artefact | `web/tsconfig.tsbuildinfo` | none | Regenerated by builds; the P0.1 record explicitly excludes it |
| Documents | all `docs/architecture/*` | evidence | Frozen evidence, not implementation |

P0.4 has **no implementation files** in the worktree; it exists only as documents. Nothing from P0.4 appears in
any candidate set.

## 5. Comparison with the earlier manifests

| Manifest | Files | Missing from the true P0.1 set |
|---|---|---|
| Five-file | 5 | 19 (all coordination module code and tests, the tasks domain/application changes, the web UI, and four P0.1 tests) |
| Seven-file | 7 | 17 |
| Nine-file | 9 | 15 |

Each earlier manifest was a subset chosen around the migration rather than derived from the P0.1 record. That
is why each verification run found more missing dependencies: the tests encode the P0.1 application and domain
behaviour, not just the schema.

## 6. Reconciliation against accepted evidence

| Accepted claim | Verified against the tree |
|---|---|
| 41 permission rows | `seed.ts` + 0010 insert: 39 seeded + 2 system; rehearsal confirmed 41 |
| `system` = `read`, `comment` | 0010 line 141; `tasks-schema.test.ts` asserts the pair |
| 10-role settings matrix | `roles.ts` + `seed.ts`; `tasks-settings.test.ts` asserts the list |
| `system` immutability (409) | `task-service.ts:219-223`; asserted by the new settings test |
| Fresh-database init | rehearsal: migrations give 2 rows, seed 41, human 6 capabilities |
| 0010 schema and journal | 11 journal entries; 5 tables; 10 coordination indexes; 12 constraints; 2 FKs |
| Authorization behaviour | `caller.ts` + `task-service.ts`; `system-actor.test.ts` |

No discrepancy found between the accepted P0.1 evidence and the current files beyond the three disclosed
extensions.

## 7. Completeness

**A pure P0.1 commit cannot be established.** The three extended files have no recoverable P0.1 version; they
were never committed, and reconstructing them would require editing source, which this audit may not do.

Two coherent, honest scopes exist:

| Option | Contents | Consequence |
|---|---|---|
| **A - P0.1 set, current bytes** | 24 files | Complete for P0.1 behaviour and tests; three files carry disclosed P0.2/P0.3 additions. Smallest viable commit |
| **B - accepted implementation** | 43 files (P0.1 + P0.2 + P0.3) | Every file is accepted; no mixed-phase disclosure needed; larger unit, and it commits P0.2/P0.3 as well |

Recommendation: **Option A**, because it is the smallest set that is coherent, testable and traceable to the
accepted P0.1 record - provided the three extensions are stated in the commit message. If the owner rejects
mixed-phase content in any file, Option B is the only alternative that avoids it.

## 8. Procedure for the next authorization

Option A, using the existing scratch worktree at `dc0a240e`:

1. Reset the scratch worktree to `dc0a240e` (`git checkout -- .` and remove untracked additions), or create a
   fresh one.
2. Apply exactly the 24 files listed in section 2 from the source worktree.
3. Run: server build, web typecheck, web production build, full suite, and `migration-0010.test.ts` against the
   existing verified backup from Phase B.
4. If green, commit those 24 files with `feat (v1): coordination foundation migration 0010` and a body naming
   the three extended files.
5. Phase B does not need repeating: no migration file or runtime behaviour changes.

The suite is expected to pass because the two failures from the seven-file run came from files that are in
this set (`roles.ts`, `task-service.ts`).

## 9. Remaining blockers

| # | Blocker | Status |
|---|---|---|
| 1 | Pure P0.1 bytes for three files are unrecoverable | **Cannot be fixed without editing source**; needs the Option A / Option B decision |
| 2 | The 24-file set includes two files whose later additions have no committed callers | Acceptable within Option A; disclosed |
| 3 | Verification has not been re-run on the 24-file set | Needs authorization |

## 10. Change history

- 2026-12-10: Initial audit. P0.1 set derived from the accepted record; 21 exact, 3 extended; pure P0.1
  declared not constructible; two scopes proposed.
