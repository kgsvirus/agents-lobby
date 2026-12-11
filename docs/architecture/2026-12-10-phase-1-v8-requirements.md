# Phase 1 - Requirements and Test Matrix (P1-v8)

Date: 2026-12-10

Revision: **P1-v8** - supersedes P1-v7.

Status: **PROPOSAL. NOT AUTHORISED.**

**80 requirements**, R-01..R-80, continuous. R-01..R-74 are carried from P1-v7 with their acceptance
criteria and tests **unchanged**; the v7 requirements document remains the authoritative row set for
those IDs (frozen, hash `101ed4a7ecd60cb3...`). R-75..R-80 are new in v8 and carry their rows here.

## 1. Carried IDs (criteria in the frozen P1-v7 document)

R-01..R-74: identity/numbering/order, taxonomy, backlog lifecycle, sprints, membership, review/retro,
history protection, approvals and revision, bypass (identity mode, authorisation, immutability,
one-live-row, approval-first consumption, task binding, bidirectional tie, T7 refusals, classification,
gate satisfaction, audit), reporting, workspace, capability/membership, initialization, migrations,
integration. Every one has a criterion and at least one test in the v7 matrix; the v8 corrections below
are additive, not replacements.

## 2. New requirements (R-75..R-80)

| ID | Behaviour | Module | Impact | Enforcement | Test | Acceptance |
|---|---|---|---|---|---|---|
| R-75 | A bypass approval cannot be inserted for a terminal or expired authorisation, nor with mismatched human/boss identities | tasks | data | T17 (liveness + names) + FK1 (names) | probes T17-01..04, FK1-03/04 | terminal/expired rejected; identity mismatch rejected; matching live pair commits |
| R-76 | Terminal state is null-safe: a live row cannot carry approval/revocation evidence, and stolen terminal fields are rejected | tasks | data | K17-K20, K22 (`IS`) | probes K-01..05, D23 | every invalid combination aborts at INSERT and UPDATE |
| R-77 | Settlement and the gate use the current pair's latest decision; classification uses the overall latest | tasks | API | service (`latest_for_pair`/`latest_overall`) | probe PAIR-01 + mixed-pair fixture | newer other-pair decision neither settles nor blocks |
| R-78 | The normalised reference is provably derived from the wire reference, exact-string semantics | tasks | data | CHECK on both tables + empty-ref rejection | probes REF-01..05 | divergence/case/whitespace/empty abort; NULL maps to '' |
| R-79 | Every D2 CHECK and trigger is executed against a disposable SQLite database before the design is frozen | process | evidence | verification harness | the 38-probe suite | 0 failing probes; failures preserved as correction history |
| R-80 | Termination is single and irreversible; approvals and authorisations cannot be deleted | tasks | data | single column, T16, T12, T13 | probes T7-05/07/08, DEL-01/02 | terminal update and both deletes abort |

## 3. Blocker traceability

| Finding | Requirements | Evidence |
|---|---|---|
| Jap B-01 / Nia B2 | R-76 | K-01/K-02, T7-01/03, D23 |
| Jap B-02 / Nia N1 | R-78 | REF-01..05 |
| Jap B-03 / Nia B1 | R-75 | T17-01..04, FK1-03/04 |
| Jap B-04 / Nia B3 | R-77 | PAIR-01 + mixed-pair fixture |
| Jap N-01..N-14, Nia N1..N12 | R-01..R-74 (carried) plus R-79 | the v7 test matrix + this probe suite |

## 4. Counts

80 requirements; 38 executed probes; every v8 blocker maps to a requirement, a design section, a
constraint/trigger and at least one executed probe. No requirement claims structural enforcement that
the probes did not demonstrate.
