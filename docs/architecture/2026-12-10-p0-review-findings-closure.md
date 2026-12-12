# P0 Review Findings Closure - Ten Non-Blocking Fourth-Review Findings

Date: 2026-12-10

Status: **PREPARATION ONLY - NOT IMPLEMENTATION AUTHORIZATION**

Audience: the human authorizing P0, the implementation owner, the independent QA reviewer and the domain reviewer.

This document is authoritative for the ten non-blocking fourth-review findings. It records how each finding is
closed for implementation without overwriting the approved fourth-review baseline. The implementation plan is
the primary execution document; the test and QA matrix is authoritative for evidence; the migration plan is
authoritative for database operations.

Companion documents:

- `2026-12-10-p0-implementation-plan.md`
- `2026-12-10-p0-migration-and-rollback-plan.md`
- `2026-12-10-p0-test-qa-matrix.md`
- `2026-12-10-p0-risk-register.md`
- `2026-12-10-p0-implementation-authorization-checklist.md`
- `2026-12-10-p0-readiness-report.md`

## 1. Closure rule

The fourth-review baseline is preserved byte-for-byte. These findings are non-blocking clarifications; they are
incorporated into the readiness package rather than edited into the baseline. Where a baseline sentence is
superseded for implementation, this document and the implementation plan are the authority for the corrected
wording, and the baseline remains the design record.

## 2. Findings R1-R10

| ID | Finding | Resolution | Affected readiness document | Implementation requirement | Tests | Status |
|---|---|---|---|---|---|---|
| R1 | Test 51 says "null session/key"; `delivery_key` is NOT NULL | Correct terminology: `recipient_session` and `correlation_key` may be null; `delivery_key` is NOT NULL and is `messages.id:archive` for an archive-only delivery | Test matrix T51; implementation plan 8 | Archive row has null recipient_session and correlation_key; delivery_key `messages.id:archive`; no prompt | T51 | Closed in package |
| R2 | Coverage traceability gaps | Coverage table adds T30 to Contract (`delivery_requeued`), T04 to Reconciliation, T55 to Projection/Delivery identity | Test matrix 5 | Keep the coverage table in sync with the test IDs | T04, T30, T55 | Closed in package |
| R3 | `unknown_since` is exposed but not a column | Add a dedicated nullable `unknown_since` column, set on entry to `outcome_unknown` and cleared on exit; API derives `age_ms`; `updated_at` is not the origin | Migration plan 4.1; implementation plan 6; test matrix T67 | One nullable column and one index; no backfill; unrelated updates cannot reset the origin | T56, T67 | Closed in package |
| R4 | Stale-attempt missing-row branch untested | Define: an old-generation update that affects zero rows logs the stale attempt, updates the existing attempt row if present, and inserts nothing if it is missing; unique constraint holds | Implementation plan 8; test matrix T61 | Never insert a missing attempt row; log and preserve uniqueness | T57, T61 | Closed in package |
| R5 | Send succeeds when coordination is absent is not a numbered test | Add an explicit no-subscriber/coordination-absent regression test; the send path must not depend on the coordination module | Test matrix T62; implementation plan 4 | A send succeeds when the recorder or worker is absent or throws; no message loss | T62 | Closed in package |
| R6 | `UNKNOWN_AGING_MS` value duplicated inconsistently | Record one value: 4 hours. Architecture 6.5 remains the authoritative design; the implementation plan and test matrix restate the same value | Implementation plan 12/14; test matrix T56 | One configured constant; no second threshold | T56 | Closed in package |
| R7 | Test 40 omits three invalid pairs | Make the invalid set exhaustive: 14 invalid pairs from 4 resolutions x 5 evidence sources minus the 6 valid pairs; test the three previously omitted and assert the full complement programmatically | Test matrix T40/T63 | 400 validation_error; no state, audit, generation or claim change | T40, T63 | Closed in package |
| R8 | Valid `unknown + human_investigation` pair unclear | Explicit valid pair: stays `outcome_unknown`, estimated confidence, audit row, mandatory reason | Test matrix T64; implementation plan 6 | No state promotion; no prompt; audit records the investigation | T64 | Closed in package |
| R9 | Missing-reason behavior incomplete | `dead` and `unknown` require a reason; `accepted` and `failed` do not; the audit records the absence | Test matrix T65; implementation plan 6 | Validate reason by resolution; reject dead/unknown without reason | T39, T65 | Closed in package |
| R10 | Requeue test omits `dead_cause` | Requeue clears `dead_cause` along with claim, lease and generation-specific attempts; the audit preserves the prior cause | Test matrix T66; implementation plan 8; migration plan 4.1 | `dead_cause` NULL after requeue; prior cause in the requeue resolution row | T30, T66 | Closed in package |

## 3. Exhaustive invalid pairs (R7)

The 20 combinations of 4 resolutions and 5 evidence sources contain 6 valid and 14 invalid pairs.

Valid:

1. `accepted + inbox_event` -> inbox, observed.
2. `accepted + session_row` -> accepted, estimated.
3. `failed + port_refusal` -> failed, or dead at cap.
4. `dead + no_evidence` -> dead, `human_no_evidence`.
5. `unknown + human_investigation` -> stays unknown, estimated.
6. `unknown + no_evidence` -> stays unknown, estimated.

Invalid (14):

1. `accepted + port_refusal`.
2. `accepted + human_investigation`.
3. `accepted + no_evidence`.
4. `failed + inbox_event`.
5. `failed + session_row`.
6. `failed + human_investigation`.
7. `failed + no_evidence`.
8. `dead + inbox_event`.
9. `dead + session_row`.
10. `dead + port_refusal`.
11. `dead + human_investigation`.
12. `unknown + inbox_event`.
13. `unknown + session_row`.
14. `unknown + port_refusal`.

Every invalid pair returns `400 validation_error` before any state change, writes no successful resolution row and
does not increment the generation.

## 4. Reason matrix (R9)

| Resolution | Reason | Behavior |
|---|---|---|
| `accepted` | Optional | Accepted; a provided reason is recorded |
| `failed` | Optional | Failed; a provided reason is recorded |
| `dead` | Required | Rejected with 400 if absent |
| `unknown` | Required | Rejected with 400 if absent |

The audit records an absent optional reason as absent; it does not invent one.

## 5. Baseline preservation

The fourth-review baseline is unchanged. Its six hashes are recorded in the readiness report. The ten findings
are implementation guidance, not a new design review. No baseline sentence was edited. If the human later wants
the baseline itself to carry the clarified wording, that is a separate documentation revision with a new
review; this package does not do it.

## 6. Change history

- 2026-12-10: Initial closure record for R1-R10. Baseline preserved; corrections live in the readiness package.
  No implementation performed.
