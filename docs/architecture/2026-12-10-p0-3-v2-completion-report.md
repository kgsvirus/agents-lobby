# P0.3 v2 Completion Report

Date: 2026-12-10

Status: **P0.3 PASS - both reviewers ACCEPTED the same frozen v2. P0.4 NOT AUTHORIZED.**

Audience: the human authorizing P0.3, Nia (independent QA), Jap (domain reviewer).

## 1. Verdict

| Reviewer | Verdict | Timestamp (UTC) | Blocking findings |
|---|---|---|---|
| Nia (independent QA) | ACCEPT | 2026-12-09T19:51:46.188Z | none |
| Jap (architecture) | ACCEPT | 2026-12-09T19:54:39.346Z | none |

Both reviewed the same frozen version. Nia recomputed 16/16 hashes, confirmed the 66-file inventory with 0
missing and 0 extra, ran the suite at 86 files / 699 tests, and reproduced all three negative controls in a
throwaway copy without mutating the frozen worktree. Jap read the frozen source at file:line and reproduced
the evidence logs. Neither found P0.4 scope leakage.

## 2. What was required and what was delivered

| Requirement | Delivered |
|---|---|
| BL-1: no repeated events for settled rows | Conditional update keyed on the target state; settled rows excluded from candidates; no-op writes and publishes nothing |
| BL-2: reconstructed rows can use their session row | Correlation floor is `min(recordedAt, messageTime)` on both paths |
| Inbox replay safety | An observation may only settle a delivery that existed before it; bad timestamp fails closed |
| Reconstruction race | 120 s age guard plus unique-conflict reuse; a non-created row is never prompted |
| Evidence integrity | Key persistence asserted end to end; baseline corrected to 83 / 655; inventory counted in files |
| Missing coverage (three named cases) | expired plus session row, archive states 0/3, stale key backfill |
| DB-busy | Blocked write tested: `SQLITE_BUSY`, unchanged row, successful retry |

## 3. Test status

| Gate | Result |
|---|---|
| Server build | exit 0 |
| Web typecheck | exit 0 |
| Web build | exit 0, Exporting 2/2 |
| Full suite | 86 files / 699 tests, three green runs |
| Migration parity | 2/2, `0010` unchanged |
| Negative controls | each of the three corrections fails its test when reverted; reproduced independently by Nia |

Baseline arithmetic: 83 / 655 (P0.2) + 21 (v1) + 23 (v2) = 86 files / 699 tests.

## 4. Accepted version

| Field | Value |
|---|---|
| Base commit | `dc0a240e2a5b5fe01efe926c21b4dd130612fd7d` |
| Branch | `feat/p0-1-coordination-foundation-v2` |
| Commit | none; the accepted version is the uncommitted worktree |
| Files | 66 (`git status --porcelain -uall`), verified by Nia |
| Reviewed hashes | 14 files, re-verified after both verdicts with 0 drift |

## 5. Open items carried forward

None of these is a P0.3 acceptance condition. Both reviewers accepted with them recorded.

| ID | Item | Severity | Phase |
|---|---|---|---|
| F1 | Reconstruction scans every message per sweep, O(messages) | performance | P0.4 or separate optimisation |
| F2 | Untested: delivery-pair ambiguity branch; behaviours beyond the three named cases | coverage | next version |
| F3 | Sweep-level DB-busy not tested; a single blocked write is | residual risk | before high contention |
| F4 | OpenCode DB access cost; reconciliation metrics | operations | P0.5 |
| F5 | `pendingForSession` treats all historical accepted rows as pending; define "pending" or bound the window | semantic, P0.4 consumer | P0.4 |
| F6 | Reconstructed rows publish no created event while the send path does | consistency | next version |
| F7 | `observationPrecedesDelivery` is named for the inverse of what it returns; the implementation record overstates replay-timestamp protection | naming and wording | next version |
| L1 | The event source has no id, so replay safety is an ordering invariant, not an event ledger | declared limitation | upstream |
| L2 | A busy failure on the live inbox path loses that observation; the row can still settle as `estimated` | declared limitation | P0.4 |

F6 and F7 were raised by Jap after he had accepted, and the submission hash typo was raised by Nia after she
had accepted. None was patched: a post-acceptance change to the frozen version would void both verdicts and
require a new version and a fresh review. They are recorded for the next version instead.

## 6. Submission correction

The submission message carried one 62-character hash for `coordination-delivery-p02.test.ts`. The file and
the handoff carried the correct 64-character value throughout, and the file hash was re-verified after both
reviews. Classification: transcription error in the message, not a freeze breach. The as-sent message is
preserved unedited.

## 7. Scope statement

No P0.4 work, retry worker, requeue, human resolution endpoint, notice, activity, UI, live probe, canonical
migration, deployment, push or merge was performed. Nothing was committed: the accepted version remains an
uncommitted worktree at base `dc0a240e`.

## 8. Change history

- 2026-12-10: v2 completion report opened with review pending.
- 2026-12-10: Both reviewers ACCEPTED. Report finalised as PASS; post-acceptance findings and follow-ups
  recorded.
