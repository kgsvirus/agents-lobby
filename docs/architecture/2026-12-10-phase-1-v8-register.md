# P1-v7 to P1-v8 - Finding Register and Dispositions

Date: 2026-12-10

Status: **RECONCILIATION RECORD. Design only.**

P1-v7 is preserved: both reviewers REJECT. Original IDs and severities are kept verbatim.

## 1. Jap blockers (B-01..B-04)

| ID | Finding | Disposition |
|---|---|---|
| B-01 | K18/K19 NULL-permissive; T7(c) allows superseding an active row | **Corrected**: null-safe `IS` checks + K22; T7(c) requires `OLD.expires_at <= NEW.terminal_at`; probes K-01/02, T7-01/03..08 |
| B-02 | `implementation_ref_norm` not tied to the wire ref | **Corrected**: CHECK on both tables + empty-ref rejection; probes REF-01..05 |
| B-03 | v6 T14 identity tie lost; terminal/expired authorisation can create an approval | **Corrected**: FK (1) extended with authorizer/boss names + T17 liveness trigger; probes FK1-03/04, T17-01..04 |
| B-04 | Replacement matrix contradicts the settlement predicate | **Corrected**: settlement × predecessor matrix; `latest_for_pair`; probe PAIR-01 + mixed-pair fixture |

## 2. Nia blockers (B1..B3)

| ID | Finding | Disposition |
|---|---|---|
| B1 | T14 removed but not replaced (liveness + names) | **Corrected** (same as B-03) |
| B2 | Terminal exclusivity NULL-permissive; T7(c) supersede active | **Corrected** (same as B-01) |
| B3 | Settlement uses overall latest, not pair latest | **Corrected** (same as B-04) |

## 3. Jap non-blocking (N-01..N-14)

| ID | Disposition |
|---|---|
| N-01 | **Corrected**: `tag_not_found` 404, `immutable_role` 409, precedence from the guard order (v7 error doc, carried) |
| N-02 | **Corrected**: lifecycle §1 states both exits from expired |
| N-03 | **Corrected**: API §1 splits `revision_conflict` (revision) from `bypass_stale` (ref-only) |
| N-04 | **Corrected**: editorial residue removed from the v8 API |
| N-05 | **Corrected**: v8 requirements name the frozen v7 rows explicitly for R-01..R-74 |
| N-06 | **Corrected**: settings route/vocabulary/409 recorded in the v7 capability-parity document, referenced from the API |
| N-07 | **Corrected**: `authorizedBoss` boss-kind rule stated in the v8 API §1 |
| N-08 | **Corrected**: the probe matrix is rewritten for `terminal_kind` (the harness) |
| N-09 | **Corrected**: two lookups named (`latest_for_pair` vs `latest_overall`) |
| N-10 | **Corrected**: K/FK inventory carried into the v8 data model §4 |
| N-11 | **Accepted**: unverified assumptions remain labelled; the composite-FK shape is now proven by probes |
| N-12 | **Accepted with rationale**: direct-store supersede requires `terminal_at >= expires_at`; the store is trusted for that timestamp; service uses now |
| N-13 | **Accepted with rationale**: `client_outdated` guards against an outdated vocabulary; an intentional removal is the human's action |
| N-14 | **Corrected**: normalization spec excludes human/system from the snapshot and states the human-row edge |

## 4. Nia non-blocking (N1..N12, D/U/R items)

| ID | Disposition |
|---|---|
| N1 | **Corrected** (same as Jap B-02) |
| D1 | **Corrected**: editorial residue removed |
| D2 | **Corrected**: strict `<` in lifecycle and T7; equality test T7-01 |
| D3 | **Corrected** (same as Jap N-03) |
| D4 | **Corrected** (same as Jap N-05) |
| D5 | **Corrected**: gate code fixture for no-pair/old-pair/rejected stated in the v8 API §2 |
| D6 | **Corrected**: revoke mapping (404/403/terminal kind) stated |
| D7 | **Corrected**: snapshot excludes human/system |
| D8 | **Corrected**: `saveRole` vocabulary named in the capability-parity document |
| U1 | **Accepted**: shape verified by probes; implementation/DDL/rehearsal still owed |
| U2 | **Accepted**: unverified observations remain labelled |
| R1 | **Accepted with rationale**: terminal timestamps are written by the service; the store accepts a supplied `terminal_at` within the trigger rules (PR-24) |

## 5. Counts

4 Jap blockers + 3 Nia blockers (3 overlaps) + 14 Jap non-blocking + 12 Nia non-blocking = 33 rows;
28 corrected, 5 accepted with rationale; overlaps keep both IDs. No finding dropped.
