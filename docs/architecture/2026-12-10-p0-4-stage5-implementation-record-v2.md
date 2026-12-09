# P0.4 Stage 5 - Implementation Record, Revision 2

Date: 2026-12-10

Status: **FROZEN FOR INDEPENDENT REVIEW. Not committed. Not self-accepted.**

Supersedes: `2026-12-10-p0-4-stage5-implementation-record.md` (revision 1), which stays untouched
as the rejected record. Revision 1 was rejected by Jap on CN-07 (generation not exposed) and LR-08
(busy and two-worker tests missing). Both findings are upheld and corrected here.

Base commit: `adf817cd326ca97e43d69266b1e7460d3f278afe`
Branch: `feat/p0-1-coordination-foundation-v2`

## 0. What changed since revision 1

1. **CN-07 is now delivered** by implementing ST-01, the bounded read - the surface the clause
   names as the client's source of `generation`. ST-04 remains out of scope because it reports
   sweep and probe state that P0.4 defers; ST-01 is the minimal surface that makes D10 usable.
2. **LR-08 is now complete:** a true two-worker test (both workers hold the same candidate list,
   exactly one wins), a real `SQLITE_BUSY` test, and a requeue-tuple test (the stale claim tuple
   after recovery, requeue and a new claim) were added.
3. No change to the eight previously passing D9 clauses, the D10 write path, or migration 0011.
4. `correlation-service.ts` gained one keyword (`export` on `senderOf`) so the bounded read
   composes the same prompt text; this is the only D13 file whose hash changed, disclosed below.

## 1. D9 - expired-lease recovery (LR-01..LR-08)

| Clause | Implementation | Test |
|---|---|---|
| LR-01 `expireLeases` stays | untouched; no sweep uses it | existing suite |
| LR-02 `listExpiredLeases` | sending + expired + claimant, ordered, limited, five fields | 1, 2 |
| LR-03 claimant non-null | query filter; port type `string` | 1 |
| LR-04 six-part fence | one conditional update | 3, 4 |
| LR-05 one transaction | update + `recordStaleAttempt` in `db.transaction` | 7 |
| LR-06 target state | `outcome_unknown`, `estimated`, `unknown_since`, `updated_at` | 3 |
| LR-07 zero rows null | early return before the attempt mark | 3, 4 |
| LR-08 test list | normal, stale generation, newer lease after requeue, claimant mismatch, **two workers**, **database busy**, outside the window, second call | all 10 |

Clause wording corrected per Jap's observation 1: when the attempt row is missing,
`recordStaleAttempt` logs and returns false and the delivery update is **not** rolled back; LR-05
requires only that the two writes share one transaction, which holds. The rollback test injects a
failure in the attempt write itself, not the missing-row case.

## 2. D10 - human cancellation (CN-01..CN-09) and the read it needs (ST-01)

| Clause | Implementation | Test |
|---|---|---|
| CN-01..CN-06 | unchanged from revision 1: single conditional update, principal actor, exact response shapes | cancellation 1-5 |
| CN-07 generation visible | **ST-01 bounded read** returns `attemptGeneration` per row, human-only | read 3, 5 |
| CN-08 cancel/claim race | disjoint updates | cancellation 6 |
| CN-09 audit and event | row columns + one event after the update | cancellation 1 |

### ST-01 implementation

`GET /api/coordination/deliveries?state=<state>&limit=<1-100>&after=<id>`:

- human-only; a non-human caller gets 403 `human_only` with no delivery fields;
- `state` required and must be a transport state (400 otherwise); `limit` default 25, maximum 100
  (400 above); `after` a non-negative id (400 otherwise);
- ascending-id cursor; the response is `{ deliveries, nextAfter }` where `nextAfter` is the last id
  only on a full page, otherwise `null`;
- each row returns `id`, `recipient`, `channel`, `project`, transport and correlation state with
  confidence, `attemptGeneration`, `attempts`, `createdAt`, `ageMs`, `needsAttention`, `lastError`;
- it returns no prompt text, message body, session id, recipient session or evidence reference;
- `needsAttention` is computed only for `created` rows (ST-02): `missing_message` when the message
  row is absent, `key_mismatch` when the stored correlation key differs from the key recomputed from
  the durable message, otherwise `null`.

## 3. Migration 0011

Unchanged from revision 1: two nullable columns, additive only, `0010` untouched. Evidence remains
`2026-12-10-p0-4-stage5-migration-evidence.md` (byte-identical, not reissued).

## 4. Requirements-to-tests matrix (this stage)

| Required behaviour | Test |
|---|---|
| Expired lease listing and filtering | lease 1 |
| Expiry boundary, ordering, limit | lease 2 |
| Generation, attempt-number and claimant mismatch | lease 3 |
| Non-sending delivery, unexpired lease | lease 4 |
| Successful recovery (state, timestamps, attempt row) | lease 3 |
| Zero-row conditional recovery | lease 3, 4 |
| Atomic rollback | lease 7 |
| Two workers, same candidate list | lease 8 |
| Newer lease after recovery, requeue and re-claim | lease 10 |
| Database busy | lease 9 |
| Event publication only after commit | lease 3/6/7/8/9 assert zero at the repository; cancellation 1 asserts one through the route |
| Cancellation from `created`, authorization, attribution, reason | cancellation 1, 2, 3 |
| Generation mismatch on cancel | cancellation 5 |
| Cancellation-versus-claim race (both orders) | cancellation 6 |
| Cancellation under a held write lock (`SQLITE_BUSY`), then success | cancellation 7 |
| 403 privacy | cancellation 3 |
| Generation exposed to the client (CN-07) | read 3, 5 |
| Read validation, cursor, state filter, field set, no leakage | read 1, 3, 5, 6 |
| Reads flag a stuck created row | read 4 |
| Migration upgrade, no rebuild, fresh database | migration 1-4 |
| D13 atomicity regression | unchanged file, 11/11 |

## 5. Still not delivered (explicit)

1. **ST-04 status route**, **ST-05 structured transition log** - ST-04 reports sweep time,
   recoveries since start and the evidence probe, none of which exist until the worker and probe
   ship.
2. **DP-01..07** worker (never-claimed dispatch, 30 s grace): nothing calls the D9 API yet, so
   recovery is implemented but not scheduled.
3. **SP** schema probe, **OR** busy retry, **RQ-05** requeue route, **RS-03** resolve route.
4. No automatic retry, no system cancellation, no per-row unknown aging (OD-04, OD-05, D2b).

## 6. Hash consequences

| File | D13 hash | Now | Reason |
|---|---|---|---|
| `correlation-service.ts` | `82a5e1ee...` | changed | `export` added to `senderOf` |
| `coordination-d13-atomicity.test.ts` | `1e02a767...` | unchanged | - |
| `ports.ts`, `delivery-repository.ts` | D13 hashes | changed | D9/D10/ST-01 methods |

## 7. Known limitations

1. Recovery has no caller until the DP worker ships.
2. A `sending` row without a claimant is never recovered (LM-05, by design).
3. The audit-column rule is code-enforced, not a CHECK (MG-03).
4. A missing attempt row does not roll back the delivery update (section 1, clause wording).
5. The bounded read returns `needsAttention` only for `created` rows; the `sending`/`missing_claimant`
   view is ST-04 work.
