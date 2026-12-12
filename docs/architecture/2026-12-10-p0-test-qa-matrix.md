# P0 Test and QA Matrix

Date: 2026-12-10

Status: **PREPARATION ONLY - NOT IMPLEMENTATION AUTHORIZATION**

Audience: the implementation owner, the independent QA reviewer, the domain reviewer and the human authorizing P0.

This document is authoritative for test traceability and acceptance evidence. It does not claim that any test
has run. The implementation plan is the primary execution document; the migration plan is authoritative for
database operations; the readiness report summarizes the package.

Companion documents:

- `2026-12-10-p0-implementation-plan.md`
- `2026-12-10-p0-migration-and-rollback-plan.md`
- `2026-12-10-p0-risk-register.md`
- `2026-12-10-p0-review-findings-closure.md`
- `2026-12-10-p0-implementation-authorization-checklist.md`
- `2026-12-10-p0-readiness-report.md`

## 1. Roles and source files

| Role | Holder | Responsibility |
|---|---|---|
| Implementation owner (`Impl`) | A server developer agent not involved in the design review; human confirms | Writes code and tests, runs the local suite, provides evidence |
| Independent QA reviewer (`Nia`) | Nia | Reviews evidence, reruns the gate, signs acceptance |
| Domain reviewer (`Jap`) | Jap | Reviews schema, migration, state machine and authority changes |
| Execution operator (`Human`) | The human | Runs backup, migration and any separately authorized live capture |
| Release approver | The human | Separate from implementation and review |

Source-file legend:

| ID | File |
|---|---|
| F1 | `server/test/coordination-delivery.test.ts` |
| F2 | `server/test/coordination-recovery.test.ts` |
| F3 | `server/test/coordination-routes.test.ts` |
| F4 | `server/test/coordination-authority.test.ts` |
| F5 | `server/test/coordination-migration.test.ts` |
| F6 | `server/test/coordination-batch.test.ts` |
| F7 | `server/test/coordination-regression.test.ts` |

The implementation may split a file, but the test IDs and assertions stay traceable. Existing tests are not
weakened; new tests may extend an existing file only if the ID mapping is recorded.

## 2. Green gates

| Gate | Command or check | Required evidence |
|---|---|---|
| Server TypeScript | `npm run build -w server` | Exit 0, no errors |
| Web TypeScript | `npx tsc --noEmit -p web/tsconfig.json` | Exit 0, no errors |
| Web build | `npm run build -w web` | Export completes |
| Complete suite | `npm test` | All tests pass, including 67 acceptance tests |
| Stability | `npm test` three consecutive runs | Same result; no flaky test |
| Migration parity | Apply `0010` to a copy; compare tables, columns, indexes, FKs, CHECKs, counts | Parity report and `PRAGMA integrity_check` |
| Backup/restore | `npm run backup`; restore to a temp file; `PRAGMA integrity_check` | Verified backup path, bytes, table count |
| D46 regression | Re-run the existing suite | 76 files / 603 tests at the baseline; count is not current verification |
| Live smoke | Only after separate deployment authorization | Human-recorded result; not part of this preparation |

No test is marked passed unless it actually ran. A clean typecheck or build is not an acceptance test result.

## 3. Acceptance test matrix

| ID | Test | Expected state and side effects | Source | Operator | Reviewer |
|---|---|---|---|---|---|
| T01 | Concurrent workers on one created delivery | One claim, one prompt, one delivery row; loser zero rows, silent skip | F1 | Impl | Nia |
| T02 | Concurrent startup reconciles | One row, one prompt, no regression, no duplicate | F1 | Impl | Nia |
| T03 | Duplicate peer submission | One message, one delivery, one prompt; stored result returned | F1 | Impl | Nia |
| T04 | Delivery insert failure with successful prompt | Reconcile creates accepted; no second prompt; row visible | F1 | Impl | Nia |
| T05 | Crash before message | No message, no delivery, no false ack | F1 | Impl | Nia |
| T06 | Crash after message before delivery | Rows 1 accepted, 2 dead, 3/0 outcome_unknown; no prompt for accepted/unknown | F1 | Impl | Nia |
| T07 | Crash after delivery before prompt | One prompt; attempts and generation recorded | F1 | Impl | Nia |
| T08 | Crash after prompt before result | sending -> outcome_unknown; no auto retry; duplicate recorded | F1 | Impl | Nia |
| T09 | Crash during correlation | Stays accepted; late exact -> inbox or expiry; no false failure | F1 | Impl | Nia |
| T10 | Crash during reconciliation | Restart completes; one row, one prompt; no partial | F1 | Impl | Nia |
| T11 | Human requeue racing worker | One prompt; live claim 409 claim_active; requeue clears claim/lease | F1 | Impl | Nia |
| T12 | Peer and authority send failures | Peer skipped visible; authority archived failed; no loss | F1 | Impl | Nia |
| T13 | No SQLite transaction during HTTP | Slow prompt + concurrent DB write both complete; no lock timeout | F1 | Impl | Nia |
| T14 | Duplicate-session recipients | One prompt, one delivery, defined identity | F1 | Impl | Nia |
| T15 | Authority retry same client id | Existing returned; one message/delivery; no second prompt; conflict 409 | F4 | Impl | Nia |
| T16 | P0.0 live event-body capture | Exact matcher on live session.inbox.enqueued; PASS/FAIL recorded; gate closed until pass | F1 | Human (separately authorized live capture) | Nia+Jap |
| T17 | Authority success projection | delivery_state=1 for accepted/inbox/expired; no re-scan/re-prompt | F1 | Impl | Nia |
| T18 | Concurrent authority duplicate | One message, one delivery set, one prompt; both callers same states | F4 | Impl | Nia |
| T19 | Conflicting authority content | 409 idempotency_conflict; no new row, delivery or prompt | F4 | Impl | Nia |
| T20 | Authority retry after partial fan-out | Existing returned; only outstanding prompted; accepted not re-prompted | F4 | Impl | Nia |
| T21 | Mixed terminal projection | Accepted+failed -> 3, not 0; per-delivery correct; peer retry uses rows | F1 | Impl | Nia |
| T22 | Full projection matrix | 1 all success; 2 all non-success; 3 mixed; 0 pending/unknown; 2 zero recipients; 1 archive | F1 | Impl | Nia |
| T23 | Accepted -> expired non-regression | Message stays 1; delivery expired; no re-prompt | F1 | Impl | Nia |
| T24 | Cancelled/superseded/archive projection | Terminal non-success 2 or mixed 3; sticky 1; archive success + delivery_changed | F1 | Impl | Nia |
| T25 | Exact inbox resolution | Live exact inbox -> inbox observed; no prompt; audit row | F2 | Impl | Nia |
| T26 | Human definitive refusal | port_refusal -> failed; one retry if attempts<2; dead at cap; audit | F2 | Impl | Nia |
| T27 | No evidence and human dead | Stays unknown; human dead with no_evidence and reason; dead_cause set | F2 | Impl | Nia |
| T28 | Ambiguous correlation | Two matches -> ambiguous; nothing advanced; human decision | F2 | Impl | Nia |
| T29 | Worker no-row vs API claim_active | Worker zero-row skip; API 409 only for live sending; separate asserts | F1 | Impl | Nia |
| T30 | Human requeue after cap | Generation increments; claim/lease/dead_cause cleared; attempts reset; audit | F2 | Impl | Nia |
| T31 | New generation fences stale workers | Old update zero rows -> stale; old lease ignored; no overwrite | F1 | Impl | Nia |
| T32 | In-P0 Architecture rows | Every in-P0 row exercised; Activity/Resolver/Dispatcher named deferred | F5 | Impl | Nia+Jap |
| T33 | Session-row accepted resolution | session_row + accepted -> accepted estimated; human audit; no prompt | F2 | Impl | Nia |
| T34 | Automatic late exact inbox | system/automatic -> inbox observed; audit; no prompt | F2 | Impl | Nia |
| T35 | Automatic late persisted refusal | system/automatic -> failed; retry if attempts<2; dead at cap; audit | F2 | Impl | Nia |
| T36 | Bare lease expiry | Sweeper -> outcome_unknown; never created/failed; no prompt | F2 | Impl | Nia |
| T37 | Ambiguous remains unresolved | Past window still ambiguous; no auto advance; escalation remains | F2 | Impl | Nia |
| T38 | Resolve by non-human | 403 human_only; no state/audit/generation change | F3 | Impl | Nia |
| T39 | Resolve missing reason | 400 validation_error; no state/audit change | F3 | Impl | Nia |
| T40 | Invalid resolution pairs | All 14 invalid pairs -> 400; no state/audit/generation change | F3 | Impl | Nia |
| T41 | Requeue by non-human | 403 human_only; no state/audit change | F3 | Impl | Nia |
| T42 | Requeue archived message | 409 no_archived_message; no change | F3 | Impl | Nia |
| T43 | Requeue unreachable recipient | 409 no_longer_reachable; no change | F3 | Impl | Nia |
| T44 | Requeue non-requeueable state | accepted/inbox/created/cancelled/superseded -> 409 not_requeueable | F3 | Impl | Nia |
| T45 | Requeue active claim | Live sending -> 409 claim_active; no change | F3 | Impl | Nia |
| T46 | Refusal invariance | Every refusal 38-45 leaves state, claim/lease, generation, audit unchanged | F3 | Impl | Nia |
| T47 | Batch/FIFO behind one long turn | Pending rises; no retry; FIFO flush; none lost/duplicated | F6 | Impl | Nia |
| T48 | Baseline measurement | accepted_at/inbox_at; lost observation unknown, not zero; p50/p95/max | F6 | Impl | Nia |
| T49 | P0.1 system role | read/comment only; settings immutable; assign/move/create refused | F5 | Impl | Nia+Jap |
| T50 | P0.1 CHECK constraints | Invalid enums, dead_cause, unknown_since fail; NOT NULLs hold | F5 | Impl | Nia+Jap |
| T51 | P0.1 archive rows | recipient_session and correlation_key NULL; delivery_key NOT NULL messages.id:archive; no prompt | F5 | Impl | Nia+Jap |
| T52 | P0.1 rounds | task_id NOT NULL; UNIQUE(task_id, round); task delete cascades | F5 | Impl | Nia+Jap |
| T53 | P0.1 migration parity | Copy migrates; counts unchanged; roles preserved; system seat once | F5 | Impl | Nia+Jap |
| T54 | P0.1 delivery key/claim race | Unique key under concurrent insert; one claim winner; task delete SET NULL | F5 | Impl | Nia+Jap |
| T55 | Peer mixed retry | Per-recipient rows report accepted vs skipped; aggregate 3 not all skipped | F7 | Impl | Nia |
| T56 | Unknown aging | Projection 0; unknown_since/age_ms; needs_attention after 4 h; no auto retry | F2 | Impl | Nia |
| T57 | Stale attempt row | Existing attempt row updated to stale; no new insert; unique holds | F2 | Impl | Nia |
| T58 | Failed retry vs requeue | failed->created carries generation; requeue race fenced; one attempt | F1 | Impl | Nia |
| T59 | Dead causes | attempt_cap vs human_no_evidence distinct in API and audit | F2 | Impl | Nia |
| T60 | Message wire contract | /api/messages 0/1/2/3; 3 accepted; per-recipient authoritative | F3 | Impl | Nia+Jap |
| T61 | Stale attempt missing row | Old-generation update logs, inserts nothing, unique holds | F2 | Impl | Nia |
| T62 | Coordination absent | Send succeeds with no subscriber/coordination failure; no loss | F7 | Impl | Nia |
| T63 | Exhaustive invalid complement | Programmatically assert all 14 invalid pairs; no mutation | F3 | Impl | Nia |
| T64 | Unknown + human_investigation | Stays unknown, estimated, audit row, mandatory reason | F2 | Impl | Nia |
| T65 | Reason matrix | Dead/unknown require; accepted/failed optional; audit records absence | F3 | Impl | Nia |
| T66 | Requeue clears dead_cause | dead_cause NULL after requeue; prior cause preserved in audit | F2 | Impl | Nia |
| T67 | unknown_since stability | Unrelated updates do not move unknown_since; age stable; cleared on exit | F2 | Impl | Nia |

## 4. Finding-to-test additions

| Finding | Test |
|---|---|
| R1 test 51 terminology | T51 |
| R2 coverage traceability | T04, T30, T55 in the coverage table below |
| R3 unknown_since origin | T67 |
| R4 stale missing-row branch | T61 |
| R5 coordination absent | T62 |
| R6 UNKNOWN_AGING_MS value | T56 (value 4 h) |
| R7 invalid pairs exhaustive | T40, T63 |
| R8 unknown + human_investigation | T64 |
| R9 reason rules | T65 |
| R10 requeue clears dead_cause | T66 |

## 5. Coverage of the 18 Architecture section 18 rows

| Architecture row | Tests |
|---|---|
| Domain | T06, T08, T26, T32, T33, T35, T36, T50, T59 |
| Matcher | T09, T16, T25, T28, T34, T37 |
| Batch | T47 |
| Activity | Deferred to P3; not in P0 |
| Resolver | Deferred to P2; not in P0 |
| Dispatcher | Deferred to P2; no notices in P0 |
| Concurrency | T01, T02, T11, T18, T29, T30, T31, T54, T57, T58 |
| Reconciliation | T02, T04, T06, T10, T31, T36 |
| Projection | T17, T21, T22, T23, T24, T55, T56, T60 |
| Authority | T15, T18, T19, T20, T35 |
| Delivery identity | T03, T14, T51 |
| Sweeper | T08, T23, T31, T36, T57 |
| Repository | T49, T50, T51, T52, T53, T54 |
| Routes | T11, T27, T29, T30, T38, T39, T40, T41, T42, T43, T44, T45, T46 |
| Recovery | T05-T10, T31, T33, T34, T35, T36, T57, T58 |
| Baseline | T48 |
| Regression | D46 re-run; T04, T12, T62 |
| Contract | T09, T16, T24, T25, T34, T60; delivery_resolved/requeued in T33, T34, T35, T58 |

Activity, Resolver and Dispatcher are explicitly deferred and are not claimed as P0 evidence. Tests T01-T67
are implementation acceptance tests; the dark rollout is a separate operational step and cannot substitute for
a test.

## 6. Evidence rules

For every test, record:

- Command and test ID.
- Database state before and after.
- Delivery record count.
- Prompt count.
- Whether duplicate work started.
- Whether any state regressed.
- Whether both concurrent callers received consistent results.
- Whether resolution or retry acted only on the intended recipient.
- Any skipped test and the reason.

HTTP status alone is not evidence. A test that cannot run is `BLOCKED`, not passed. The QA reviewer reruns the
gate independently; the domain reviewer checks schema, migration and authority assertions.

## 7. Change history

- 2026-12-10: Initial test and QA matrix. 60 approved acceptance tests plus seven finding additions; 67 total.
  No test executed.
