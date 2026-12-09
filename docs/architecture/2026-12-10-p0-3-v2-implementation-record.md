# P0.3 v2 Implementation Record - Corrective Work

Date: 2026-12-10

Status: **P0.3 v2 IMPLEMENTATION EVIDENCE. NOT ACCEPTED. P0.4 NOT AUTHORIZED.**

Audience: the human authorizing P0.3, Nia (independent QA), Jap (domain reviewer).

P0.3 v1 was frozen and independently REJECTED by both reviewers. The v1 implementation and the v1
documents are preserved unchanged. This record covers only the corrective work.

Companion documents: `2026-12-10-p0-3-v2-test-evidence.md`,
`2026-12-10-p0-3-v2-correlation-evidence.md`, `2026-12-10-p0-3-v2-reconciliation-evidence.md`,
`2026-12-10-p0-3-v2-qa-handoff.md`, `2026-12-10-p0-3-v2-review-record.md`,
`2026-12-10-p0-3-v2-completion-report.md`.

## 1. Scope

Mandatory corrections only (M1-M6). The two High blockers are fixed and regression-tested; inbox replay and
the reconstruction race are fixed, not merely documented. Follow-ups are recorded, not implemented, with one
exception that is a correctness fix and is argued in section 6.

## 2. v1 baseline preserved

| Item | Value |
|---|---|
| Base commit | `dc0a240e2a5b5fe01efe926c21b4dd130612fd7d` |
| Branch | `feat/p0-1-coordination-foundation-v2` |
| v1 implementation commit | none |
| v1 documents | unchanged, hashes as submitted |
| v1 review record | `2026-12-10-p0-3-review-record.md`, unchanged after creation |
| v1 changed paths | 47 `git status --porcelain` entries, which expand to 56 files |

Verification before any v2 edit: all 21 hashes listed in the v1 QA handoff were recomputed on the untouched
worktree and every one matched. No v1 file was altered to make v1 look accepted.

## 3. Changed files in v2

| Lines | SHA-256 | File |
|---|---|---|
| 58 | `9633ebc5624277f040e13b2fde89e558548f5362c235e168b3c09fc8c0ed9ba7` | `server/src/modules/coordination/domain/correlation.ts` |
| 272 | `375c1c4491fdf31ad366fa8fcc1d017e3006f36cf8d96ff9770af57b18479397` | `server/src/modules/coordination/application/correlation-service.ts` |
| 202 | `8438a5718374de2f1c5cdfc1eaabdd0198a8fec995c1c5466614177fe8b46add` | `server/src/modules/coordination/application/delivery-service.ts` |
| 503 | `b0126d913cecc4e93ed7129d174d56718a091d05b4c7ec23b86328c8ca19cbee` | `server/src/modules/coordination/infrastructure/delivery-repository.ts` |
| 10 | `d60159a34f1f85421e6c85836b306daca0d1199a156b72e45db20fef246db78b` | `server/src/modules/coordination/infrastructure/unique-conflict.ts` (new) |
| 264 | `5d04176a4fb86e1774693281bdc2f99326f363dce79ada393862f05f58ee01a1` | `server/src/modules/chat/infrastructure/message-repository.ts` |
| 439 | `f3470e3b36a828301eeb80bf943d7efef084da72cd40ad78ed93e4a16fb26d7c` | `server/test/coordination-correlation-v2.test.ts` (new) |
| 272 | `f7a98638ce749d1085d71f8339b01cbedd07856d83da11c03bbc7dcc0463c082` | `server/test/coordination-correlation.test.ts` |
| 304 | `72d4f84aac7e72398483c9c28f9830838fb398da5b79e4e924cb58abefa7c9b6` | `server/test/coordination-delivery-p02.test.ts` |

No schema migration. `0010` is unchanged. No new dependency.

## 4. M1 - idempotent correlation updates and events

Defect: `markCorrelation` had no current-state guard and rewrote `updated_at`, so every pass reported
`changes = 1` and published an event for a settled row.

Correction, in two layers, because both are required by the finding:

1. `markCorrelation` now carries the target state in the predicate:
   `AND (correlation_state IS NOT ? OR correlation_confidence IS NOT ?)`.
   A no-op matches zero rows, so it returns `null`, writes no timestamp and cannot publish. This is the
   persistence fix the finding demanded, not a publisher-side suppression.
2. `reconciliationCandidates()` excludes rows whose `correlation_state` is already `matched` or `ambiguous`,
   so a settled row is not re-opened against the OpenCode database on every sweep.

`#publish` is still called only when the repository returns a row, which now means a real transition.

Evidence: the no-op test fails when layer 1 is removed; the candidate test fails when layer 2 is removed.
See the test evidence.

## 5. M2 - reconstruction and session-row correlation

Defect: a reconstructed row is stamped `created_at = reconcile time`, while `recentUserRows` filtered
`time_created >= createdAt`. The row's own session evidence always predates the row, so the recovery path
could never match.

Correction: the window floor is now `min(recordedAt, messageTime)` (`correlationWindowStart`), used by both
the inbox path and the session-row path. For a normally recorded delivery the message time is a few
milliseconds earlier than the record time, so behaviour is unchanged in practice. For a reconstructed row
the message time is the only defensible floor, and it restores the evidence.

Time boundaries are not removed. A session row older than the message cannot match (tested), and exact key
plus exact text plus a single candidate still gate the transition.

## 6. M3 - inbox observation replay

Defect: a replayed event for an older identical-text delivery could match a newer pending delivery as its
sole candidate and advance it falsely.

Correction: an observation may only settle a delivery that existed before the observation
(`observationPrecedesDelivery`). The floor is the same `min(recordedAt, messageTime)`. A replay carries the
original timestamp, so every newer delivery is excluded; an event with an unparsable timestamp is ignored
entirely (fail closed). Settled rows are already excluded by `inbox_at IS NULL`, which makes a repeat
observation idempotent across restarts because the state is in the database.

Limitation, stated plainly: the OpenCode event stream exposes no immutable event id. The dedupe mechanism is
the ordering invariant plus single-candidate selection, not an event ledger. A replay that carried a
*refreshed* timestamp would be indistinguishable from a new observation; the source does not allow that to
be detected, and no claim of exactly-once processing is made. If the source later exposes an event id, that
id must become the dedupe key.

## 7. M4 - reconstruction race and duplicate prompts

Defect: a pass between message persistence and delivery insertion could reconstruct `outcome_unknown`, after
which the send path's insert conflicts, `record` returns no handle, and the chat prompts directly outside
coordination.

Correction, both safeguards:

- **Age guard**: a message younger than `RECONSTRUCTION_MIN_AGE_MS` (120 s = two sweep intervals) is not
  reconstructed. Rationale: a message still inside an active dispatch cannot be claimed by a pass, and two
  intervals guarantee at least one full sweep boundary has passed. It is a race reducer, not the correctness
  mechanism.
- **Unique-conflict safety**: on a unique conflict `record` now resolves to the existing row and returns a
  handle for it; no second logical delivery is created, and no state is overwritten. `dispatch` then refuses
  the prompt for any row that is not `created`, reporting `not_claimable` (or `claim_active` when another
  worker holds the lease). A conflict can therefore never cause a resend.

The chat's direct-prompt fallback is preserved for a genuine insert failure (a non-conflict error), which is
its original purpose.

## 8. M5 - evidence integrity

- Correlation-key persistence is now asserted against the exact prompt the send path dispatched, through
  `ChatService` and the real delivery service. The v1 claim was untested; it is now tested.
- The P0.2 baseline is stated as **83 files / 655 tests** everywhere.
- The inventory is stated as **files**, from `git status --porcelain -uall`; the v1 "47 paths" was a
  porcelain-entry count and is relabelled.
- Every reported result cites an execution log under `E:\AppData\Local\Temp\opencode\p0-3-v2-evidence\`.
- The v1 documents and review record are preserved.

## 9. M6 - conservative semantics preserved

Unchanged and re-asserted by tests: `outcome_unknown` is never resolved automatically; a session row yields
`estimated` and never `inbox`; ambiguity advances nothing; stale generations cannot overwrite; reconciliation
never prompts, retries or resolves; coordination remains the only runtime reconciliation owner.

## 10. Findings disposition

| ID | Finding | Disposition |
|---|---|---|
| BL-1 (Nia B1 / Jap B2) | Repeated events for settled rows | FIXED: state-guarded update + settled candidates excluded; tests for matched, ambiguous, concurrent, no-op, stale |
| BL-2 (Jap B1) | Reconstructed rows cannot see their session row | FIXED: window floor `min(recordedAt, messageTime)`; intersection test added |
| M3 (Jap N2) | Inbox replay can advance a newer delivery | FIXED: observation must precede the delivery; fails closed on a bad timestamp |
| M4 (Jap N3) | Reconstruction race / duplicate prompt | FIXED: age guard plus unique-conflict reuse and refusal to prompt a non-created row |
| M5 (Jap N1, N6) | Untested key claim, wrong baseline | FIXED: key asserted end to end; baseline corrected to 83 / 655 |
| Nia N2 | Inventory mislabeled and digest unreproducible | FIXED: files counted with `-uall`, per-file hashes, no derived digest over a moving tree |
| Nia N1 / Jap N4 | Unbounded sweep | PARTIAL: settled rows are no longer re-opened (correctness layer). The remaining full scan is follow-up F1, with complexity stated; it does not affect correctness |
| Jap N5 | Missing behaviours | FIXED for the three named cases: expired + session row, archive states 0/3, stale generation on `setCorrelationKey` |
| Jap N5 extras | Other coverage | Follow-up F2, listed in the completion report |
| C (both) | No DB-busy test | FIXED: a blocked reconciliation write now has a test (busy lock held on a second connection, write refused, retry succeeds) |
| A (both) | Live event payload unverified | PRESERVED as an explicit limitation; no live probe |
| B (both) | Single reconciliation owner | PRESERVED; verified again |

## 11. Follow-ups not implemented

- **F1** (Nia N1 / Jap N4): the reconstruction scan still visits every message with a receiver; the cost is
  O(messages) per sweep. Correctness does not depend on it (settled rows are excluded from correlation, and
  reconstruction is idempotent). It is deferred with its complexity documented.
- **F2** (Jap N5 extras): no additional unrelated behaviours were tested.
- **F3**: DB-busy is now tested for a blocked write; end-to-end behaviour during a busy sweep is documented,
  not tested.
- **F4/F5**: OpenCode DB access cost and reconciliation metrics are out of scope.

## 12. Known limitations

- The live `session.inbox.enqueued` body remains unverified; matching is proven on synthetic events and the
  P0.0 session row.
- The event stream exposes no id, so replay safety rests on the ordering invariant (section 6).
- The OpenCode reader depends on the `session_message` schema.
- A session row proves presence in history, not processing.
- No retry, requeue, human resolution, notices, activity or UI.
- No canonical migration, deployment, live probe, commit or push.

## 13. Change history

- 2026-12-10: v2 corrective implementation. BL-1 and BL-2 fixed with failing-first regression tests; replay
  and race guards added; evidence claims corrected; follow-ups recorded.
