# P0.4 D13 - Independent Review Record

Date: 2026-12-10

Scope: D13 atomic ambiguity-group reconciliation, revision 2 of the evidence package.
Base commit: `80dac1b0bdc0d68636fb2c823c169f829b07da24`
Reviewers: Nia (qa-reviewer), Jap (product-architect). Both independent; neither is the author.

## 1. Verdicts

| Package | Reviewer | Verdict | Recorded |
|---|---|---|---|
| Revision 1 | Nia | **ACCEPT**, hash-verified (5/5), non-blocking notes | 2026-12-09T22:56:45.311Z |
| Revision 1 | Jap | **REJECT**, blocking D13-06/D13-09 concurrency evidence | 2026-12-09T22:56:05.431Z |
| Revision 2 | Jap | **ACCEPT**, all clauses pass | 2026-12-09T23:01:39.751Z |
| Revision 2 | Nia | **ACCEPT**, hash-verified (5/5) | 2026-12-09T23:03:01.277Z |

**Both reviewers accept revision 2.** Revision 2 is the accepted package. Revision 1 is rejected and
retained byte-exactly as evidence of the correction.

## 2. The rejected revision and its correction

Revision 1 carried nine tests. Its "concurrency" test held `BEGIN IMMEDIATE` on a second connection
and proved the write lock, but did not call reconciliation twice on one group. Jap rejected it under
D13-09 (mandatory concurrent reconciliation of one group); Nia recorded the same gap as a
non-blocking observation.

Correction: two tests added, no production change.

- test 10 - two overlapping `reconcile()` passes on one group: both members `ambiguous`, exactly two
  events, nothing from the losing pass;
- test 11 - a pass whose group view another writer already settled: the group write returns `[]`,
  both members stay `ambiguous`, the event count does not grow.

Hashes after the correction: `correlation-service.ts` `82a5e1ee...`, `ports.ts` `cd053347...`,
`delivery-repository.ts` `fbba8590...` (all unchanged), `coordination-d13-atomicity.test.ts`
`1e02a767...` (was `95d6a24e...`), evidence v2 `298d1dc2...`.

## 3. Verifier reproductions

| Claim | Nia | Jap |
|---|---|---|
| Package hashes | verified, 0 mismatches | could not recompute (no tool); read the full files |
| D13 test file alone | 11/11 | 11 tests read; content reviewed |
| Whole suite 87 files / 710 tests | two independent green runs | reported, not reproduced |
| Server build | exit 0 | not reproduced |
| Disclosed `chat-dedup` flake | not reproduced (2 full + 5 targeted runs) | not reproduced |

The package's own record: one `chat-dedup` failure on the first full-suite run of the package,
followed by three consecutive green full-suite runs (87/710 each) and 5/5 targeted repetitions of
the failing file. `chat-dedup.test.ts` is untouched by this change and exercises chat dedup, not
coordination. It is tracked as a pre-existing timing-sensitive test to be handled separately; both
reviewers agreed it does not affect D13.

## 4. Clause outcome on revision 2

D13-01, D13-02, D13-03, D13-04, D13-05, D13-06, D13-07, D13-08, D13-09: **PASS** by both reviewers.

## 5. Accepted non-blocking observations

1. Test 10 is a two-call test whose synchronous bodies serialise in one process; test 11 is the true
   two-connection race. Both reviewers agree the clause is covered by test 11 with test 10 as
   supporting evidence. Jap suggested renaming test 10; not done, because it would change the frozen
   hash and require a third review round with no clause gain.
2. Test 11 closes its second connection without `try/finally`; a failed assertion could leak the
   handle until process exit. Test hygiene only.
3. A mixed-confidence settled group cannot be upgraded through this path, because a member already
   at the target state counts as a refusal.
4. The legacy survivor guard is a read followed by a write and can race an external writer; the
   atomic group write is the primary mechanism, the guard is legacy cleanup.
5. The canonical-database measurement (8 groups, 28 `ambiguous` rows, zero partial groups) was not
   independently reproduced by either reviewer; nothing in the implementation depends on it.

## 6. Authority

Accepting this package accepts D13 only. It does not authorise P0.4 remaining work (D9 lease API,
D10 cancellation), migration `0011`, or any deployment.
