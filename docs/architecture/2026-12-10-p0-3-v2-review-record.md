# P0.3 v2 Review Record

Date: 2026-12-10

Status: **BOTH REVIEWERS ACCEPTED. P0.3 PASS. P0.4 NOT AUTHORIZED.**

Audience: the human authorizing P0.3, Nia (independent QA), Jap (domain reviewer).

This record links every original v1 finding to its v2 correction, the test that proves it, and the reviewer
verdict. The v1 verdicts are preserved in `2026-12-10-p0-3-review-record.md` and are not restated as resolved
by v1.

## 1. Version chain

| Version | Identity | Verdict |
|---|---|---|
| v1 | uncommitted worktree, 47 porcelain entries / 56 files, base `dc0a240e` | REJECT by Nia and Jap |
| v2 | uncommitted worktree, 66 files, base `dc0a240e` | ACCEPT by Nia and Jap |

No v1 file was modified to appear accepted. v1 documents are unchanged.

## 2. Original findings, corrections and evidence

| ID | Original finding (v1) | v2 correction | Test that proves it | Status |
|---|---|---|---|---|
| BL-1 / Nia B1 / Jap B2 | Settled correlation rows re-publish an event every sweep; `markCorrelation` always reports a change | State-guarded `UPDATE` (no-op returns null, timestamp untouched); settled rows excluded from candidates | matched, ambiguous, concurrent, no-op and candidate tests in `coordination-correlation-v2.test.ts` | FIXED, accepted |
| BL-2 / Jap B1 | Reconstructed rows can never match their pre-existing session row | Window floor is `min(recordedAt, messageTime)` on both paths | intersection test, plus the older-identical-row negative test | FIXED, accepted |
| Jap N2 | A replayed inbox observation can advance a newer identical-text delivery | An observation may only settle a delivery that existed before it; unusable timestamp fails closed | five replay tests | FIXED, accepted |
| Jap N3 | Race between message save and delivery insert can end in a direct prompt with a stuck unknown row | 120 s age guard; unique conflict resolves to the existing row; a non-created row is never prompted | age-guard, conflict-reuse and active-lease tests | FIXED, accepted |
| Jap N1 | The P0.2 test does not assert the correlation key although the evidence claimed it did | Assertion added through `ChatService` against the dispatched prompt | key persistence test | FIXED, accepted |
| Jap N6 | P0.2 baseline stated as 85 files | Corrected to 83 files / 655 tests | test evidence section 1 | FIXED, accepted |
| Nia N2 | "47 changed paths" was a porcelain-entry count; digest not reproducible | File-level inventory from `git status --porcelain -uall`, per-file hashes, no digest over a moving tree | handoff Appendix A, 66 files | FIXED, accepted |
| Nia N1 / Jap N4 | Unbounded all-history sweep | Settled rows no longer re-opened (correctness layer); remaining scan documented | candidate test | PARTIAL - follow-up F1, accepted as a deferral |
| Jap N5 | Three specific behaviours untested | expired plus session row, archive states 0/3, stale generation on key backfill | three tests | FIXED, accepted |
| Jap N5 extras | Other coverage | Not added | - | FOLLOW-UP F2 |
| Nia C / Jap C | No dedicated DB-busy test | Blocked write raises `SQLITE_BUSY` and succeeds on retry; sweep-level documented | busy test | FIXED for a single write; sweep-level remains F3 |
| Nia A / Jap A | Live event payload unverified | Preserved as an explicit limitation; no live probe | - | PRESERVED, accepted |
| Nia B / Jap B | Single reconciliation owner | Re-verified; no runtime call site for the legacy method | - | PRESERVED, accepted |

## 3. Test evidence index

| Claim | Evidence |
|---|---|
| Suite 86 files / 699 tests, three runs | `p0-3-v2-evidence/full-suite.log`, `stability-1.log`, `stability-2.log` |
| Server, web typecheck, web build | `server-build.log`, `web-tsc.log`, `web-build.log` |
| Migration parity | `migration-0010.log` |
| 66 changed files | `p0-3-v2-evidence/inventory.txt`, regenerated after all documents existed |
| The regression tests can fail | test evidence section 4; reproduced by Nia in a throwaway copy |

## 4. Verdicts

| Reviewer | Version reviewed | Verdict | Timestamp (UTC) |
|---|---|---|---|
| Nia | v2 | **ACCEPT** | 2026-12-09T19:51:46.188Z |
| Jap | v2 | **ACCEPT** | 2026-12-09T19:54:39.346Z |

Both accepted the same frozen version. Neither found a blocking issue. Nia recomputed 16/16 hashes and the
66-file inventory and reproduced all three negative controls; Jap read the frozen source at file:line and
reproduced the evidence logs.

## 5. Submission correction (Nia N1)

The submission message carried the `coordination-delivery-p02.test.ts` hash as 62 characters
(`72d4f84aac7e72398483c9c28f9830838fb398da5b79e924cb58abefa7c9b6`). The file and the handoff both carry the
correct 64-character value (`72d4f84aac7e72398483c9c28f9830838fb398da5b79e4e924cb58abefa7c9b6`), and the file
hash was re-verified after both reviews.

Classification: transcription error in the submission message. Not a file mismatch, not a freeze breach.
The as-sent message is preserved unedited at `E:\AppData\Local\Temp\opencode\p0-3-v2-evidence\submission-*.md`
so the record shows exactly what was delivered. The handoff, which both reviewers verified, was correct
throughout.

## 6. Findings raised after acceptance

Both were raised as non-blocking by a reviewer who then accepted. None was patched, because a post-acceptance
code change would invalidate both verdicts and require a new version and a fresh review. Each is recorded
with its consequence.

| ID | Finding | Disposition |
|---|---|---|
| Jap N1a | `observationPrecedesDelivery` is named for the inverse of what it returns (`floor <= observed`, i.e. true when the delivery precedes the observation) | Recorded. Behaviour and tests are correct; the name is wrong. Rename in the next version. Not patched now. |
| Jap N1b | The implementation record says "a replay carries the original timestamp", while the live adapter stamps `ts` at capture time | Recorded. The correlation evidence already states the limitation; the implementation-record sentence overstates the guarantee for a live replay. Correct in the next version. |
| Jap N2 | The first sweep reconstructs accepted rows for all history, and `pendingForSession` lists every accepted row without `inbox_at`, so pre-P0.3 history reads as pending | Recorded as follow-up F5. Define "pending" for the P0.4 consumer, or bound the reconstruction window, before it drives a live backlog. |
| Jap N3 | A reconstructed delivery is inserted without a `coordination.delivery_changed` created event, while the send path publishes one | Recorded as follow-up F6. Either publish a created event for reconstructed rows or state that reconstruction is intentionally silent. This is a real inconsistency, not a documentation gap. |
| Jap N4 | The delivery-pair ambiguous branch (two deliveries sharing one exact key) is untested; only the one-delivery-two-session-rows and the inbox-pair cases are covered | Recorded as follow-up F2. |
| Jap N5 | `inventory.txt` held 59 paths because it was written before the last two documents | Fixed: regenerated after all seven documents existed; now 66 paths. The claim is backed by command output. |

## 7. Follow-up register

| ID | Item | Owner phase |
|---|---|---|
| F1 | Bounded reconstruction scan (O(messages) per sweep) | P0.4 or a separately authorised optimisation |
| F2 | Missing coverage: delivery-pair ambiguity, and behaviours beyond the three named cases | next version |
| F3 | Sweep-level DB-busy test | before high contention / P0.4 |
| F4 | OpenCode DB access cost; reconciliation metrics | P0.5 / operations |
| F5 | Define "pending" for a live backlog, or bound the reconstruction window | P0.4 |
| F6 | Event on reconstructed-row creation, or document deliberate silence | next version |
| F7 | Rename `observationPrecedesDelivery`; correct the implementation-record sentence about replay timestamps | next version |

## 8. Scope statement

No P0.4 work, retry worker, requeue, human resolution endpoint, notice, activity, UI, live probe, canonical
migration, deployment, push or merge was performed at any point in P0.3 v1 or v2.

## 9. Document hash note

The 14 reviewed files were re-verified after both verdicts: 0 drift. The handoff and the five evidence
documents keep the submitted hashes. This review record and the completion report were then updated to record
the verdicts, so their current hashes differ from the pre-verdict values
(`0ecd72f4d57ae2f5909df845e30dc4f71a71588ccd62fc0669f03d0bb863da84` and
`73e3ce67f8a3cc7d9d63393f47d689065ccf79809f9170564b925ee9456e8b61` respectively). Nothing else changed.

## 10. Change history

- 2026-12-10: v2 review record opened.
- 2026-12-10: Both reviewers ACCEPTED. Verdicts, submission correction and post-acceptance findings recorded.
  P0.3 declared PASS.
