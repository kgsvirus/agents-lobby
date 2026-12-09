# P0.4 Stage 5 - Test Evidence, Revision 2

Date: 2026-12-10

Status: **FROZEN FOR INDEPENDENT REVIEW.**

Supersedes `2026-12-10-p0-4-stage5-test-evidence.md` (revision 1, rejected on LR-08 and CN-07).

## 1. Results

| Check | Result |
|---|---|
| Whole server suite | **91 files / 737 tests passed**, exit 0 |
| Before this stage | 87 files / 710 tests |
| New tests | **27** across four test files |
| Server build | exit 0 |
| Web typecheck | exit 0 |
| Web build (`next build`) | exit 0 |
| Migration rehearsal (disposable canonical copy) | all checks pass |
| D13 regression file | 11/11, file unchanged |

Test files added: `coordination-lease-recovery.test.ts` (10), `coordination-cancellation.test.ts`
(7), `coordination-migration-0011.test.ts` (4), `coordination-bounded-read.test.ts` (6).

## 2. Lease recovery (10 tests)

1. selects only sending, claimed, expired rows with the five fields (claimant-less and `created`
   rows excluded);
2. expiry boundary (`<= now`), ordering, limit;
3. successful recovery: state, timestamps, attempt row `stale` with `worker-1: lease_expired`, no
   events;
4. stale generation, attempt number or claimant each refused, delivery and attempt rows untouched;
5. unexpired lease and non-sending delivery refused; delivery and attempt rows asserted unchanged;
6. second call is a no-op; delivery and attempt row asserted unchanged;
7. injected failure at the attempt write rolls the delivery update back;
8. **two workers holding the same candidate list: exactly one transition, one `stale` attempt row;
   the loser returns null**;
9. **`SQLITE_BUSY` while a second connection holds the write lock: throws, leaves the delivery
   `sending` and the attempt `sending`, then succeeds after release**;
10. **stale tuple after recovery, requeue and re-claim: refused; the new lease is not expired**.

## 3. Cancellation (7 tests, route level)

1. cancels a `created` delivery, exact 200 shape, trimmed reason, actor, one event;
2. empty/whitespace reason 400, nothing written;
3. agent principal 403 `human_only`, body exactly `error{code,message}`, no delivery fields;
4. every non-`created` state 409 with `currentState` and `attemptGeneration`;
5. stale generation 409, row untouched, no event;
6. cancel/claim race in both orders;
7. **cancel under a held write lock: `SQLITE_BUSY`, nothing changed, no event, then succeeds**.

## 4. Bounded read (6 tests, route level)

1. `state` required, unknown state 400, `limit` above 100 -> 400;
2. non-human 403 with no delivery fields;
3. exact field set incl. `attemptGeneration` and `ageMs`; no prompt text, no session id;
4. `missing_message` and `key_mismatch` on `created` rows;
5. ascending-id cursor and `nextAfter` only on a full page;
6. state filter.

## 5. Migration (4 tests)

1. upgrade from a real 0010 database: one migration, both columns, counts unchanged, pre-existing
   audit columns NULL;
2. no rebuild: `sqlite_master` entries identical, and the table SQL delta is exactly
   ` cancelled_by text, cancel_reason text,`;
3. audit columns stay null on non-cancellation transitions;
4. fresh database: twelve migrations, seed rows present.

## 6. Not covered

- No sweeper exists, so recovery is not exercised through a scheduled sweep; the two-worker case is
  covered directly at the API (test 8) and under a real lock (test 9).
- Restart durability is covered indirectly: every assertion uses a fresh connection to the same
  file, and the rehearsal reopens the upgraded copy.
- The `chat-dedup` timing flake disclosed in the D13 package did not recur in this stage's runs.
