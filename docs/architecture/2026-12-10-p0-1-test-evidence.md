# P0.1 Test Evidence - Version 2

Date: 2026-12-10

Status: **IMPLEMENTATION EVIDENCE - P0.1 ONLY. VERSION 2 AFTER INDEPENDENT REVIEW. NOT P0.2 AUTHORIZATION.**

Audience: the human authorizing P0.1, Nia (independent QA), Jap (domain reviewer).

This document records the exact commands, timestamps and actual results for P0.1 version 2. It does not claim
a test that did not run. The implementation record is `2026-12-10-p0-1-implementation-record.md`; the
migration evidence is `2026-12-10-p0-1-migration-evidence.md`; the QA handoff is
`2026-12-10-p0-1-qa-handoff.md`.

## 1. Environment

- Worktree: `C:\Users\user\.local\share\opencode\worktree\07a179\p0-1-coordination-foundation-v2`
- Branch: `feat/p0-1-coordination-foundation-v2`
- Base commit: `dc0a240e2a5b5fe01efe926c21b4dd130612fd7d`
- Node: v24.19.0; npm workspace with server and web
- Database for tests: temporary databases created by `server/test/helpers.ts`; the populated-copy test uses
  `LOBBY_CANONICAL_DB` pointing at the live database read-only source and copies it first.

## 2. Final gate commands (version 2)

| Gate | Command | Result | Timestamp |
|---|---|---|---|
| Server TypeScript | `npm run build -w server` | exit 0 | 2026-12-09T17:30Z (log `server-build.log`) |
| Web TypeScript | `npx tsc --noEmit -p web/tsconfig.json` | exit 0 | 2026-12-09T17:30Z (log `web-tsc.log`) |
| Web build | `npm run build -w web` | exit 0; Exporting 2/2 | 2026-12-09T17:30Z (log `web-build.log`) |
| Full suite | `npm test` | 82 files passed, 638 tests passed | 2026-12-09T17:30:12Z (log `full-suite.log`) |
| Stability | `npm test` twice more | exit 0; 638 tests each | 2026-12-09T17:30:48Z, 17:31:09Z |
| Migration parity | `LOBBY_CANONICAL_DB=<live> npx vitest run server/test/migration-0010.test.ts` | 2 tests passed | 2026-12-09T17:30:42Z (log `migration-0010.log`) |

Baseline before P0.1, after the web build, was 76 files / 603 tests at 2026-12-09T17:02:59Z. Version 1,
rejected by both reviewers, was 82 files / 632 tests; version 2 adds six tests for the review findings.

## 3. P0.1 test files and results (version 2)

| Test file | Tests | Result | What it proves |
|---|---|---|---|
| `server/test/coordination-domain.test.ts` | 8 | PASS | Delivery key, transitions including `inbox -> cancelled`, projection 0/1/2/3 and sticky 1, resolution matrix and authorization modes, reason rules |
| `server/test/coordination-schema.test.ts` | 7 | PASS | 0010 tables/columns; `system` seat; enums; both sides of `unknown_since` and `dead_cause`; archive nullability; FKs; rounds unique/NOT NULL |
| `server/test/coordination-repository.test.ts` | 14 | PASS | Insert/find; atomic claim and attempt row; generation-scoped result; generation-scoped lease expiry; full resolve authorization and branch behavior; accepted/inbox timestamps; requeue guards and states; stale attempt missing row; zero-intended projection; projection; rounds/escalations |
| `server/test/coordination-module.test.ts` | 1 | PASS | P0.1 composition root |
| `server/test/system-actor.test.ts` | 2 | PASS | `system` role resolution, global project access, read/comment limits |
| `server/test/tasks-settings.test.ts` | 11 | PASS | Existing settings plus `system` listed as read/comment and refused on PUT |
| `server/test/tasks-schema.test.ts` | 2 | PASS | Seed count includes `system`; emptied role is not re-seeded |
| `server/test/migration-0010.test.ts` | 2 | PASS | Fresh migration and populated 0009 copy; counts; system seat; integrity; FK |
| Existing baseline suite (excluding the two updated files below) | 591 | PASS | Regression remaining green |

Total: 82 test files / 638 tests passed. New P0.1 test functions: 35 (8 domain + 14 repository + 7 schema + 1
module + 2 system + 2 migration + 1 new settings test); the baseline suite is 603, so 603 + 35 = 638.

## 4. Mapping to the approved 67-test gate

P0.1 implements the persistence and schema subset. The rest of the 67 tests exercise prompt dispatch, the
worker, observation, HTTP routes, events or live probes and are **not run** in P0.1.

| Approved test | P0.1 status | Evidence |
|---|---|---|
| T01 concurrent workers | PARTIAL | Repository claim race only; no worker (deferred) |
| T21 mixed terminal projection | PASS (P0.1 layer) | Domain and repository projection tests |
| T22 full projection matrix | PASS (P0.1 layer) | Projection tests including zero-intended `noIntended` |
| T25 exact inbox resolution | PARTIAL | Repository resolve; no HTTP/observation |
| T26 definitive refusal | PARTIAL | Repository resolve; no retry worker |
| T27 no evidence and human dead | PASS (P0.1 layer) | Repository dead/no-evidence, reason, dead_cause |
| T29 worker no-row vs API claim_active | PARTIAL | Claim race only; no API |
| T30 requeue after cap | PASS (P0.1 layer) | Repository requeue, generation, clear, audit |
| T31 new generation fences stale worker | PASS (P0.1 layer) | Repository stale attempt, generation-scoped lease |
| T33 session-row accepted | PASS (P0.1 layer) | Repository resolve, accepted_at, estimated |
| T34 automatic late exact inbox | PARTIAL | Repository automatic resolve; no observation consumer |
| T35 automatic late refusal | PARTIAL | Repository automatic resolve; no worker |
| T40 invalid resolution pairs | PASS (P0.1 layer) | Domain matrix and repository rejection |
| T49 P0.1 system role | PASS | Schema + settings + system actor tests |
| T50 P0.1 CHECK constraints | PASS | Schema test, both sides |
| T51 P0.1 archive rows | PASS | Schema test |
| T52 P0.1 rounds | PASS | Schema/repository tests |
| T53 P0.1 migration parity | PASS | `migration-0010.test.ts` with canonical copy |
| T54 P0.1 delivery key/claim race | PASS (P0.1 layer) | Repository tests |
| T56 unknown aging | PASS (P0.1 layer) | Lease expiry + stable `unknown_since` |
| T57 stale attempt row | PASS | Repository stale test |
| T59 dead causes | PASS | Schema/repository tests |
| T61 stale missing row | PASS | Repository stale test |
| T63 exhaustive invalid complement | PASS | Domain matrix test |
| T66 requeue clears dead_cause | PASS | Repository requeue test |
| T67 unknown_since stability | PASS | Repository touch test |
| All other T IDs | NOT RUN | Belong to P0.2-P0.6 |

No HTTP route, worker, observation, prompt or live-probe test is claimed as passed.

## 5. Review findings fixed in version 2

| Finding | Fix | Test |
|---|---|---|
| Jap B1 zero-intended projection | `refreshMessageProjection(messageId, { noIntended: true })` writes 2; the default leaves a missing-row message alone | Repository zero-intended test |
| Jap B2 accepted/inbox timestamps | `insert` sets `accepted_at`/`inbox_at`; `resolve` sets them; requeue clears them | Repository timestamp test |
| Jap B3 resolve authorization | Domain `resolutionAuthorization`; repository enforces human-only and human-or-automatic pairs | Domain + repository authorization tests |
| Nia B1 inbox -> cancelled | Added to `TRANSITIONS` and the domain test | Domain transition test |
| Nia B2 repository resolve/requeue proof | Added every allowed resolve branch, dead causes, requeue guards/states, timestamps | Repository tests |
| Jap N1 / Nia N3 lease generation | `expireLeases(now, generation)` scopes the sweep; stale generation test | Repository lease test |
| Jap N2 archive transition | Documented archive rows are inserted as accepted; `created -> accepted` is not a general transition and is tested as rejected | Domain test |
| Jap N4 run count | Evidence now records three version-2 runs, not three version-1 runs | This document |
| Jap N5 / Nia N5 reason | Accepted/failed reason optional; dead/unknown required; automatic callers pass an explicit reason/evidence | Domain + repository tests |
| Jap N6 CHECK sides | Schema test now asserts non-dead with `dead_cause` and non-outcome with `unknown_since` fail | Schema test |
| Nia N4 count bookkeeping | 603 baseline + 35 additions = 638; no 29/30 ambiguity | This document |

## 6. Failures found and fixed during P0.1

1. **Fresh-database seed suppression.** After `0010` inserted `system`, the empty-only `role_permissions` seed
   skipped every other role. Fix: seed on the immutable `human` sentinel with `INSERT OR IGNORE`.
2. **SQLite NULL-passes-CHECK.** The first `dead_cause` CHECK let a `dead` row with no cause through because
   the expression evaluated to NULL. Fix: require `dead_cause IS NOT NULL` before `IN (...)`.
3. **Review version 2 fixes.** The zero-intended projection, timestamps, resolve authorization, inbox-cancel
   transition, generation-scoped lease and expanded repository proof are listed in section 5.

## 7. Test evidence logs

Logs for version 2 are under `E:\AppData\Local\Temp\opencode\p0-1-evidence-v2\`:

- `server-build.log`
- `web-tsc.log`
- `web-build.log`
- `full-suite.log`
- `migration-0010.log`
- `stability-1.log`
- `stability-2.log`

The migration evidence JSON remains at
`E:\AppData\Local\Temp\opencode\p0-1-evidence\p0-1-migration-evidence.json`; the migration and schema files are
unchanged from version 1.

## 8. Limitations

- The full suite run without `LOBBY_CANONICAL_DB` skips the populated-copy branch; the separate run with the
  env var passed 2/2 and is the evidence for the populated 0009 upgrade.
- The 67-test gate is not complete; only the P0.1-applicable subset ran.
- No live smoke, probe, migration of the canonical database, commit or push was performed.

## 9. Change history

- 2026-12-10: Initial P0.1 test evidence.
- 2026-12-10: Version 2 after independent review. Six new tests; corrected mapping and counts; all review
  findings covered.
