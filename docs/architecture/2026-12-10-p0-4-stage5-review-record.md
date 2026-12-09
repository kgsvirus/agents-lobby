# P0.4 Stage 5 - Independent Review Record

Date: 2026-12-10

Base commit: `adf817cd326ca97e43d69266b1e7460d3f278afe`
Implementation commit under review: `7327d0215f0157c524a2fd1e3e135f1d8e0396a4`
Reviewers: Nia (qa-reviewer), Jap (product-architect). Neither authored the work.

## 1. Verdicts

| Package | Reviewer | Verdict | Recorded |
|---|---|---|---|
| Revision 1 | Jap | **REJECT** - LR-08 (no two-worker/busy tests), CN-07 (generation not exposed) | 2026-12-09T23:17:35.626Z |
| Revision 1 | Nia | **REJECT** - same two findings, plus a requeue-tuple gap | 2026-12-09T23:19:25.125Z |
| Revision 2 | Jap | **ACCEPT** - both findings closed, all clauses pass | 2026-12-09T23:24:34.028Z |
| Revision 2 | Nia | **ACCEPT** - hashes verified, both findings closed | 2026-12-09T23:25:44.733Z |

**Both reviewers accept revision 2.** Revision 2 is the accepted package; revision 1 stays
byte-exactly on disk as the rejected record.

## 2. The rejected revision and its correction

Both reviewers rejected revision 1 on the same two blocking findings:

- **LR-08**: the mandatory "two concurrent workers" and "database busy" evidence was missing, and
  the requeue-specific stale tuple was not exercised.
- **CN-07**: the client could not read the `generation` the cancel endpoint requires.

Correction (no change to the accepted write paths):

- lease tests 8 (two workers holding the same candidate list), 9 (real `SQLITE_BUSY` contention,
  asserting both persisted rows, then success after release), 10 (stale tuple after recovery ->
  requeue -> re-claim); tests 5 and 6 now assert the attempt row;
- **ST-01** bounded read, which returns `attemptGeneration` per row (human-only, ascending cursor,
  `needsAttention`, `lastError`, no prompt text or session ids);
- migration test 2 now asserts the table-SQL delta, not just `sqlite_master` names;
- cancellation test 7 adds lock contention.

## 3. Negative controls (VA-08)

Each guard was removed, the relevant file run, and the source restored to its frozen hash.

| Guard removed | Result | Restored hash |
|---|---|---|
| `attempts` from the recovery fence | lease test 4 fails (1 failed / 9 passed) | `45909983` |
| `transport_state = 'created'` from `cancelCreated` | cancellation tests 4 and 6 fail (2 failed / 5 passed) | `45909983` |
| human-only check in the bounded read | read test 2 fails (1 failed / 5 passed) | `e3ef8665` |

The route registration control from the D13 stage also applies here: with
`app.register(coordinationRoutes)` removed, every cancellation test returned 404.

## 4. Stability runs (VA-04)

Three consecutive full-suite runs after the final source change: **91 files / 737 tests passed** in
each, exit 0. Each run is a fresh process invocation. With the earlier run of the same package that
is four green runs; no failure was observed.

## 5. Verifier reproductions

| Claim | Nia | Jap |
|---|---|---|
| Package hashes | verified, 0 mismatches | could not recompute (no tool); read the files |
| Suite 91/737 | reproduced | reported, not reproduced |
| Server build | exit 0 | not reproduced |
| Rehearsal `after.json` | all-pass | not reproduced |
| Negative controls / three runs | not in the reviewed package (added after acceptance, section 3 and 4) | - |

## 6. D13 hash supersession

`correlation-service.ts` is now `1f2db826...` rather than the D13 package's `82a5e1ee...`. The only
diff is `export` on `senderOf` (Nia's observation 3). Behaviour is unchanged; the D13 test file is
untouched (`1e02a767...`) and passes 11/11. The D13 evidence document keeps its original hash as the
record of what was reviewed; this note is the declared supersession of that one file's bytes.

## 7. Accepted non-blocking observations

1. LR-08 test 8's two workers are sequential calls that both list before either writes; test 9 is the
   real cross-connection contention. Both reviewers judged the clause covered.
2. CN-07 is delivered by ST-01; the ST-04 status route remains deferred with sweep and probe state.
3. CN-06's 404 `delivery_not_found` for an unknown id is outside the enumerated shapes; kept and
   documented because a 409 requires a current state an absent id cannot have.
4. CN-08 remains two ordered conditionals plus the lock test, not a simultaneous thread race; the
   single conditional updates are the guarantee.
5. Bounded read: `nextAfter` is returned on a full page even if no further row exists (one empty
   request); the negative-`after` 400 path is not directly tested.
6. The D9 API has no caller until the DP worker ships; recovery is not scheduled.
7. Deferred and not authorised by this acceptance: ST-04, ST-05, DP-01..07, SP, OR, RQ-05, RS-03,
   OD-04, OD-05, D2b, D12, D7, D5.

## 8. Authority

This acceptance covers Stage 5 as scoped: D9, D10, ST-01 and migration 0011. It does not authorise
P0.4 completion, any deferred clause, applying 0011 to the canonical database, or deployment.
