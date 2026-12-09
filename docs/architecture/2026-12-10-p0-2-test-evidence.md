# P0.2 Test Evidence

Date: 2026-12-10

Status: **IMPLEMENTATION EVIDENCE - P0.2 ONLY. VERSION 2 AFTER INDEPENDENT REVIEW. NOT P0.3 AUTHORIZATION.**

Audience: the human authorizing P0.2, Nia (independent QA), Jap (domain reviewer).

This document records the P0.2 commands, timestamps and actual results. It does not claim a test that did not
run. The implementation record is `2026-12-10-p0-2-implementation-record.md`; the delivery evidence is
`2026-12-10-p0-2-delivery-evidence.md`; the QA handoff is `2026-12-10-p0-2-qa-handoff.md`.

## 1. Environment

- Worktree: `C:\Users\user\.local\share\opencode\worktree\07a179\p0-1-coordination-foundation-v2`
- Branch: `feat/p0-1-coordination-foundation-v2` (P0.2 continues the accepted P0.1 worktree)
- Base commit: `dc0a240e2a5b5fe01efe926c21b4dd130612fd7d`
- Node: v24.19.0
- Database for tests: temporary databases created by `server/test/helpers.ts`; the populated-copy migration
  test uses `LOBBY_CANONICAL_DB` read-only and copies first.

## 2. Final gate commands

| Gate | Command | Result | Timestamp |
|---|---|---|---|
| Server TypeScript | `npm run build -w server` | exit 0 | 2026-12-09T18:12Z (log `server-build.log`) |
| Web TypeScript | `npx tsc --noEmit -p web/tsconfig.json` | exit 0 | 2026-12-09T18:12Z (log `web-tsc.log`) |
| Web build | `npm run build -w web` | exit 0; Exporting 2/2 | 2026-12-09T18:12Z (log `web-build.log`) |
| Full suite | `npm test` | 83 files / 655 tests passed | 2026-12-09T18:24:17Z (log `full-suite.log`) |
| Stability | `npm test` twice more | 83 files / 654 tests each | 2026-12-09T18:13Z (logs `stability-1.log`, `stability-2.log`) |
| Migration parity | `LOBBY_CANONICAL_DB=<live> npx vitest run server/test/migration-0010.test.ts` | 2/2 passed | 2026-12-09T18:13:44Z (log `migration-0010.log`) |

Baseline before P0.2: 82 files / 638 tests at P0.1 acceptance. P0.2 adds 17 tests: 16 in
`coordination-delivery-p02.test.ts` and 1 requeue-timestamp regression in
`coordination-repository.test.ts`. 638 + 17 = 655.

## 3. P0.2 test files

| Test file | Tests | Result | Coverage |
|---|---|---|---|
| `server/test/coordination-delivery-p02.test.ts` | 16 | PASS | message-before-dispatch, per-recipient rows, partial/all failure, timeout unknown, pending summary mapping, duplicate session, authority idempotency/conflict, concurrent duplicate, peer mixed retry, archive human, no transaction during prompt, event failure, recorder failure/fallback, single claim, created-before-dispatch |
| `server/test/coordination-repository.test.ts` | 15 | PASS | P0.1 repository suite plus F4 requeue timestamp clear |
| `server/test/coordination-domain.test.ts` | 8 | PASS | P0.1 domain matrix and authorization modes |
| `server/test/coordination-schema.test.ts` | 7 | PASS | P0.1 schema/CHECKs |
| `server/test/coordination-module.test.ts` | 1 | PASS | P0.1 composition |
| `server/test/system-actor.test.ts` | 2 | PASS | system role limits |
| `server/test/tasks-settings.test.ts` | 11 | PASS | settings/system immutability |
| `server/test/tasks-schema.test.ts` | 2 | PASS | seed/system count |
| `server/test/migration-0010.test.ts` | 2 | PASS | fresh and populated migration parity |
| Existing suite | 591 | PASS | regression |

## 4. Mapping to the approved 67-test gate (P0.2 subset)

| Approved test | P0.2 status | Evidence |
|---|---|---|
| T01 concurrent workers | PASS (P0.2 layer) | Single-claim test: second dispatch skips, one prompt |
| T03 duplicate peer submission | PASS (P0.2 layer) | Peer retry test: one message, no second prompt |
| T04 delivery insert failure | PARTIAL | Recorder failure returns no handles; chat fallback prompts and keeps the message; P0.3 reconciliation deferred |
| T05 crash before message | NOT RUN | Existing behavior; no row |
| T06 crash after message before delivery | PARTIAL | Recorder failure/fallback test; missing row is P0.3 |
| T07 crash after delivery before prompt | PASS (P0.2 layer) | Created row with no dispatch, projection 0 |
| T08 crash after prompt before result | PARTIAL | P0.1 claim/lease; P0.2 has no sweeper |
| T11 requeue/worker race | PARTIAL | P0.1 requeue guard; no requeue endpoint |
| T12 peer/authority failures | PASS (P0.2 layer) | All-fail and partial tests |
| T13 no transaction during HTTP | PASS | Slow prompt + concurrent DB write test |
| T14 duplicate session | PASS | One delivery and one prompt |
| T15 authority retry | PASS | Existing message, no second prompt |
| T17 authority projection | PASS | All accepted -> 1 |
| T18 concurrent authority duplicate | PASS | One message, one delivery set, both callers |
| T19 conflicting authority content | PASS | 409 for body and recipient difference |
| T20 authority partial retry | PASS | Only outstanding delivery retried |
| T21 mixed terminal | PASS | Accepted + failed -> 3 |
| T22 projection matrix | PASS (P0.1/P0.2 layer) | Domain/repository/P0.2 projection tests |
| T23 accepted -> expired | PASS (P0.1 layer) | Repository test |
| T24 cancelled/archive | PASS (P0.1/P0.2 layer) | Schema/domain and archive human test |
| T29 worker no-row vs API | PARTIAL | Dispatch claim test; API not P0.2 |
| T31 stale generation | PASS (P0.1 layer) | Repository stale test |
| T54 delivery key/claim race | PASS (P0.1 layer) | Repository tests |
| T55 peer mixed retry | PASS | Per-recipient summary |
| T58 failed retry vs requeue | PARTIAL | P0.1 generation fence; no retry worker |
| T59 dead causes | PASS (P0.1 layer) | Schema/repository |
| T60 message wire contract | PASS (P0.1 layer) | Existing tests |
| T62 coordination absent | PASS (P0.2 layer) | Recorder failure/fallback |
| T16, T25-T28, T34-T37, T38-T46, T47-T53, T56, T57, T61, T63-T67 | NOT RUN | P0.1 or P0.3-P0.6; not claimed |

No HTTP resolve/requeue, worker sweep, correlation, reconciliation, notice, activity or live-probe test is
claimed.

## 5. Failures and fixes

- The `created delivery when dispatch never starts` test initially inserted the message with the default
  `delivery_state = 1`; the sticky `1` projection correctly kept it at 1. The fixture was corrected to insert
  `delivery_state = 0`. This was a test-setup defect, not a production defect.
- Version 2: Nia B1 (pending retry bucket) added `pending` to the summary/response and a mapping test;
  Nia B2 (concurrent duplicate consistency) made the duplicate path await the winner's rows and the test
  asserts both callers. Jap's non-blocking findings are tracked in the completion report.
- No production test failed in the final P0.2 suite. The P0.1 two defects (seed suppression, NULL-passes-CHECK)
  remain fixed and covered.

## 6. Evidence logs

Under `E:\AppData\Local\Temp\opencode\p0-2-evidence\`:

- `server-build.log`
- `web-tsc.log`
- `web-build.log`
- `full-suite.log`
- `stability-1.log`
- `stability-2.log`
- `migration-0010.log`
- `delivery-evidence.json`

The delivery evidence JSON is the isolated fixture described in `2026-12-10-p0-2-delivery-evidence.md`.

## 7. Limitations

- The 67-test gate is not complete; only the P0.2-applicable subset ran.
- No live dispatch, live probe, canonical migration, commit or push.
- The P0.2 dispatch is synchronous per send; no background worker or retry.
- P0.3 correlation/reconciliation is absent by design.

## 8. Change history

- 2026-12-10: Initial P0.2 test evidence.
- 2026-12-10: Version 2 after Nia's rejection. Added the pending summary mapping and concurrent-duplicate
  both-caller assertions; 83 files / 655 tests green.
