# P0.4 Stage 5 - Test Evidence

Date: 2026-12-10

Status: **FROZEN FOR INDEPENDENT REVIEW.**

Base commit: `adf817cd326ca97e43d69266b1e7460d3f278afe`

## 1. Results

| Check | Result |
|---|---|
| Whole server suite | **90 files / 727 tests passed**, exit 0 |
| Before this stage | 87 files / 710 tests |
| New tests | **17** across three files |
| Server build (`tsc -p server/tsconfig.json`) | exit 0 |
| Web typecheck (`tsc -p web/tsconfig.json --noEmit`) | exit 0 |
| Web build (`next build`) | see the completion report |
| Migration rehearsal (disposable copy) | all checks pass, `after.json` |
| D13 regression file | 11/11 still pass, file unchanged |

## 2. New test files

### `coordination-lease-recovery.test.ts` - 7 tests

1. selects only sending, claimed, expired rows with the five fields (a claimant-less row and a
   `created` row are excluded);
2. treats a lease expiring exactly `now` as expired, orders by expiry, honours the limit;
3. successful recovery: `outcome_unknown`/`estimated`, `unknown_since` and `updated_at` set, the
   attempt row becomes `stale` with `worker-1: lease_expired`, no events;
4. stale generation, attempt number or claimant each return null and leave the delivery and the
   attempt row untouched;
5. unexpired lease and non-sending delivery are refused and unchanged;
6. a second call (same or different claimant) is a no-op on the settled row;
7. an injected failure at the attempt write rolls the delivery update back - the delivery row is
   unchanged and the attempt stays `sending`.

### `coordination-cancellation.test.ts` - 6 tests (route level, real app + identity mode)

1. cancels a `created` delivery as the human principal, returns the exact 200 shape, stores the
   trimmed reason and the actor, publishes exactly one event;
2. empty and whitespace-only reasons are 400 and write nothing;
3. an agent principal gets 403 `human_only`; the body has exactly `error: {code, message}` and
   contains no delivery, session or evidence field; nothing is written or published;
4. every non-`created` state (sending, accepted, inbox, outcome_unknown, failed, dead, expired,
   cancelled, superseded) returns 409 with `currentState` and `attemptGeneration`;
5. a stale generation returns 409 and leaves the row `created` with no event;
6. cancel/claim race in both orders: claim first -> 409 and the row stays `sending`; cancel first ->
   200 and the later claim returns null, so no prompt can follow.

The route tests were proven to depend on the new registration: with `app.register(coordinationRoutes)`
removed they fail with 404 on every case and pass again when it is restored.

### `coordination-migration-0011.test.ts` - 4 tests

1. a database at 0010 upgraded with the real runner: one migration added, both columns present,
   row counts unchanged, a pre-existing row keeps NULL audit columns;
2. no index added and no table rebuild (`sqlite_master` entries identical);
3. the audit columns stay null on non-cancellation transitions (claim, and a refused cancel on a
   `sending` row);
4. a fresh database applies all twelve migrations and keeps the seed rows.

## 3. What is not covered

- No sweeper exists, so "recovery under a real sweep" cannot be tested; the two-worker case is
  covered by sequential calls and by the transactional fence.
- Restart durability is covered indirectly: every assertion reopens the same file with a new
  connection, and the canonical rehearsal reopens the upgraded copy.
- The disclosed `chat-dedup` timing flake from the D13 package did not recur in this stage's runs.

## 4. Reproduction

```
npx vitest run                     # whole suite
cd server && npx tsc -p tsconfig.json
cd web && npx tsc -p tsconfig.json --noEmit
npx next build                     # in web/
```
