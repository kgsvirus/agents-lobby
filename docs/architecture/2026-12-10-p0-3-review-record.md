# P0.3 Review Record

Date: 2026-12-10

Status: **REVIEW COMPLETE - BOTH REVIEWERS REJECTED. V2 REQUIRED. P0.4 NOT AUTHORIZED.**

Audience: the human authorizing P0.3, Nia (independent QA), Jap (domain reviewer).

This document preserves the original reviewer verdicts against the frozen P0.3 submission. Verdicts are
recorded as issued; no attempt is made to reinterpret or soften them.

## 1. Frozen version under review

| Field | Value |
|---|---|
| Worktree | `C:\Users\user\.local\share\opencode\worktree\07a179\p0-1-coordination-foundation-v2` |
| Branch | `feat/p0-1-coordination-foundation-v2` |
| Base commit | `dc0a240e2a5b5fe01efe926c21b4dd130612fd7d` |
| Implementation commit | none; uncommitted worktree frozen by SHA-256 |
| Changed paths at submission | 47 `git status --porcelain` entries = 56 files expanded (`-uall`): 20 modified, 36 untracked |
| Migration | `0010` unchanged; no P0.3 schema change |
| Submitted suite | 85 files / 676 tests |

Correction carried into v2: the submission described "47 changed paths" and published a digest over the
sorted porcelain listing. That listing collapses untracked directories, so 47 entries are 56 files; the
digest was not reproducible from a file list. The label was wrong, the worktree was not changed. Full
integration file accounting is 56 files (Nia found 56 independently).

## 2. Evidence hashes submitted

| Document | Lines | SHA-256 |
|---|---|---|
| `2026-12-10-p0-3-implementation-record.md` | 123 | `fa7d159e8905e0203f87fc18db191f284a812fde1060c17b4e47314f9af2ae24` |
| `2026-12-10-p0-3-test-evidence.md` | 70 | `35de1990bbacff4cc0b30968eb9d74f7cdbca4401c611c8c224c9b7ddbbbf897` |
| `2026-12-10-p0-3-correlation-evidence.md` | 89 | `d6b021ac60bf59b6a3933a618b5d688cde03dc2c3b114b3d618645db836c7675` |
| `2026-12-10-p0-3-reconciliation-evidence.md` | 80 | `745a02842702cc13b1efda87fd8c0b7e1f4b705b37fd63ffa9bf833c2b782c91` |
| `2026-12-10-p0-3-qa-handoff.md` | 84 | `af1ff967ca0c4aa8b4b1b5551fc7f60c534178681d69df9991278e233506a0f2` |

Verification outcome:

- Nia: 21/21 specified file and document hashes plus the two accepted baselines match. The separate
  47-path inventory hash was not reproducible (her N2).
- Jap: did not recompute hashes (no SHA-256 tool in his session); read the files and reproduced the test
  logs. Non-blank line counts consistent.

## 3. Reviewers and verdicts

| Reviewer | Role | Reviewed at (UTC) | Verdict |
|---|---|---|---|
| Nia | independent QA | 2026-12-09T19:06:51.385Z | **REJECT** |
| Jap | architecture and domain | 2026-12-09T19:09:19.909Z | **REJECT** |

Neither reviewer found P0.4 scope leakage. Neither performed a live probe. Neither edited the frozen
version.

## 4. Blocking findings

### BL-1 (raised by both reviewers, independently)

| Field | Value |
|---|---|
| Nia ID | B1 (High) |
| Jap ID | B2 (High) |
| Location | `delivery-repository.ts` `markCorrelation`; `correlation-service.ts` `#correlateSessionRows`; `app.ts` 60 s sweep; `events/bus.ts` unconditional insert |
| Problem | `markCorrelation` has no guard on the current `correlation_state`/`correlation_confidence` and rewrites `updated_at`, so SQLite reports `changes = 1` on every pass. `reconciliationCandidates()` keeps every `accepted`/`expired` row with `inbox_at IS NULL`, so settled `matched` and `ambiguous` rows are re-marked and re-published every 60 s indefinitely. Events table and SSE notifications grow without bound. |
| Contradiction | `reconciliation-evidence.md` section 4 and `correlation-evidence.md` section 5 claimed idempotence for exactly this path. The claim was wrong: row state was idempotent, observable emission was not. |
| Required correction | Publish only on a real transition: guard the update on the target state/confidence and treat `changes = 0` as null. Add tests that reconcile twice with one session row and with an ambiguous pair, asserting exactly one `coordination.delivery_changed` event each. |
| Status | OPEN - v2 required |

### BL-2 (raised by Jap)

| Field | Value |
|---|---|
| Jap ID | B1 (High - functional gap in the recovery path) |
| Location | `correlation-service.ts` `#reconstructMissing` and `#correlateSessionRows`; `opencode-session-rows.ts` `recentUserRows` (`time_created >= ?`) |
| Problem | A reconstructed row is inserted with `created_at = now` (reconciliation time), but the session row it must match was created at the original prompt time. `recentUserRows(session, candidate.createdAt)` therefore excludes the reconstructed row's own session row, so recorder-failure recovery never reaches `matched`/`estimated` and stays pending. No test combines reconstruction with a session-row database, so the gap was unproven. |
| Required correction | Give the correlation window a correct lower bound for reconstructed rows (message `ts`, not reconcile time). Add a test that reconstructs a row whose session row predates the reconcile and asserts `matched`/`estimated`. Restate the correlation evidence for reconstructed rows. |
| Status | OPEN - v2 required |

## 5. Non-blocking findings

| ID | Reviewer | Finding | Disposition |
|---|---|---|---|
| A | Nia | Live event payload limitation stated accurately; synthetic tests not presented as live proof; matcher fails closed | RULING: PASS |
| B | Nia | Legacy `chat.reconcileDeliveries` has no runtime call site; single owner; legacy cases reconstructed; no prompt or retry | RULING: PASS |
| C | Nia | No dedicated DB-busy test; short conditional updates, retryable by the next pass; retry is what amplifies BL-1 | RULING: documented follow-up, not a blocker; fix BL-1 first |
| C | Jap | Same as Nia C; adds that a BUSY failure in the live inbox path loses that observation (no replay) | RULING: documented follow-up, not a blocker; the live-path busy limitation must be added to known limitations |
| A | Jap | Live payload limitation confirmed; replay case is N2, not a format assumption | RULING: PASS |
| B | Jap | No competing owner; interval cleared on close; unconfirmed records visible via `pendingForSession`, never prompted | RULING: PASS |
| N1 | Nia | Reconstruction and the 60 s pass are unbounded: every message with a receiver is re-read, OpenCode DB reopened per candidate; O(all history) per minute | ACCEPTED - fold into v2 (bounded scan) |
| N2 | Nia | The "47 changed paths" digest is not reproducible; actual worktree is 56 files | ACCEPTED - v2 publishes the expanded 56-file list and a recomputed digest |
| N1 | Jap | The P0.2 test does not assert `correlation_key` at record time; the evidence claims it does | ACCEPTED - add the assertion or drop the claim |
| N2 | Jap | Duplicate-observation guard is row-scoped; a replayed inbox event for an older identical-text body can find a newer `accepted` row as the sole candidate and advance it falsely; no event-id dedupe; `markInbox` ignores `evidenceRef` | ACCEPTED - needs either an event-id dedupe or an explicit documented limitation |
| N3 | Jap | Race: a pass between message save and delivery insert can reconstruct `outcome_unknown`; the send's `record` then hits the unique key, returns no handle, and the chat may prompt directly while the row stays unknown | ACCEPTED - needs a grace/age guard or unique-conflict handling, plus a race test |
| N4 | Jap | Every pass scans all history; the first pass backfills all historical accepted messages, so `pendingForSession` counts all history | ACCEPTED - same bounded-scan fix as N1; document the pending definition |
| N5 | Jap | Untested claims: expired + exact session row does not promote; archive reconstruction for states 3/0; stale generation for `markCorrelation`/`setCorrelationKey` | ACCEPTED - add tests |
| N6 | Jap | The test evidence says the P0.2 baseline was 85 files / 655 tests; P0.2 was accepted at 83 files / 655 tests | ACCEPTED - correct the baseline line |

## 6. Independently reproduced results

| Evidence | Nia | Jap |
|---|---|---|
| Full suite 85 files / 676 tests | RAN independently, exit 0 | reproduced from `full-suite.log`, `stability-1/2.log` |
| Migration 2/2 | reproduced from log only | reproduced from `migration-0010.log` |
| Server / web builds | not re-run | not re-run |
| 16-file implementation manifest | verified, all match | not recomputed |
| Five evidence document hashes | verified, all match | not recomputed |
| 56-file worktree inventory | verified independently | not verified |
| P0.4 scope leakage | none found | none found |

The reviews were not accepted on verbal summary: both returned explicit verdicts with file and line
evidence.

## 7. Disposition

- **Both reviews returned REJECT. P0.3 is not accepted.**
- Two blocking defects are recorded: BL-1 (event emission not idempotent, found by both reviewers) and
  BL-2 (reconstructed rows cannot correlate against their own session row, found by Jap).
- The frozen version is preserved unmodified for the record. No fix was applied in place.
- A new implementation version (v2) is required, with: BL-1 and BL-2 corrections and tests; the accepted
  non-blocking fixes (bounded scan, `correlation_key` assertion, replay/race handling, missing tests,
  baseline line); a restated correlation evidence for reconstructed rows; and a published expanded file
  inventory with a recomputed digest.
- v2 must be submitted to both reviewers with this record preserved. Their verdicts on v1 stand as REJECT.
- The P0.3 completion report is not written until a version is accepted.

## 8. Scope statement

No P0.4 work, retry worker, requeue or human resolution endpoint, live probe, canonical migration,
deployment, push, merge or unrelated implementation was performed during this review cycle.

## 9. Change history

- 2026-12-10: Initial review record. Both reviewers REJECT. BL-1 (event idempotence) and BL-2
  (reconstruction correlation window) recorded as blocking; non-blocking findings triaged.
