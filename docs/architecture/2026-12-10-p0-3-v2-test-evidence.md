# P0.3 v2 Test Evidence

Date: 2026-12-10

Status: **P0.3 v2 IMPLEMENTATION EVIDENCE. NOT ACCEPTED. P0.4 NOT AUTHORIZED.**

Audience: the human authorizing P0.3, Nia (independent QA), Jap (domain reviewer).

Every number below comes from an execution log in `E:\AppData\Local\Temp\opencode\p0-3-v2-evidence\`.
Nothing here is projected from a neighbouring test.

## 1. Baseline correction

| Point | Files | Tests |
|---|---|---|
| P0.2 accepted baseline | 83 | 655 |
| P0.3 v1 submission | 85 | 676 (+21 tests, +2 files) |
| P0.3 v2 submission | 86 | 699 (+23 tests, +1 file) |

The v1 document said the P0.2 baseline was 85 files; that was wrong (Jap N6). The v1 delta was +21 tests and
+2 files, not +21 tests on a 85-file baseline.

## 2. Gates

| Gate | Command | Result | Log |
|---|---|---|---|
| Server build | `npm run build -w server` | exit 0 | `server-build.log` |
| Web typecheck | `npx tsc --noEmit -p web/tsconfig.json` | exit 0 | `web-tsc.log` |
| Web build | `npm run build -w web` | exit 0; Compiled successfully; Exporting 2/2 | `web-build.log` |
| Full suite | `npm test` | 86 files / 699 tests passed, 22.04 s | `full-suite.log` |
| Stability run 1 | `npm test` | 86 / 699 passed, 22.06 s | `stability-1.log` |
| Stability run 2 | `npm test` | 86 / 699 passed, 22.00 s | `stability-2.log` |
| Migration parity | `LOBBY_CANONICAL_DB=<live> npx vitest run server/test/migration-0010.test.ts` | 1 file / 2 tests passed | `migration-0010.log` |

Migration `0010` is unchanged; no canonical database was migrated.

## 3. New and changed tests

| File | Tests | Purpose |
|---|---|---|
| `server/test/coordination-correlation-v2.test.ts` | 22 (new) | BL-1 idempotence, BL-2 intersection, replay safety, race guards, key persistence, restart, DB-busy |
| `server/test/coordination-delivery-p02.test.ts` | 17 (was 16) | claim refusal is now precise; active-lease case added |
| `server/test/coordination-correlation.test.ts` | 16 (unchanged count) | fixture timestamp moved to the past so reconstruction tests are not silent no-ops |

### 3.1 BL-1 event idempotence

| Test | Assertion |
|---|---|
| emits one event for a matched row and nothing on later passes | event count 1 after the transition and after two further passes; `updated_at` stays at a sentinel value |
| emits one event for an ambiguous pair and nothing on later passes | same, for the ambiguity group |
| emits no duplicate event under concurrent reconciliation | three concurrent passes, count 1 |
| refuses a no-op update that targets the state the row already has | second identical `markCorrelation` returns null and leaves `updated_at` at the sentinel |
| does not re-select a settled row as a candidate | candidate list is empty after settling |

### 3.2 BL-2 intersection

| Test | Assertion |
|---|---|
| reaches matched/estimated from a session row older than the reconcile | message persisted, session row persisted before the pass, no delivery row; after reconcile exactly one row, `matched`, `estimated`, transport `accepted`, transport confidence observed, `inbox_at` null, one `delivery_changed`, zero `message.delivery`; a second pass adds nothing |
| does not match unrelated historical session rows | different text, other session and an older identical row all fail to match |

### 3.3 Replay safety

| Test | Assertion |
|---|---|
| is idempotent for a repeated observation | second and later deliveries of the same observation add no event and do not move `inbox_at` |
| cannot advance a newer delivery with identical prompt text | the newer row stays `accepted`/`unmatched` |
| treats two pending identical deliveries as ambiguous and advances neither | both ambiguous, neither inbox |
| scopes the observation to its own session | the sibling session is untouched |
| fails closed when the observation carries no usable timestamp | no state change, no event |

### 3.4 Race guards

| Test | Assertion |
|---|---|
| does not reconstruct a message younger than the guard | fresh message not reconstructed; older message is |
| reuses an existing row on a unique conflict and never prompts twice | one row, handle id reused, dispatch `not_claimable`, zero prompts, state preserved |
| prompts once on the normal path | accepted, one prompt, one row |

### 3.5 Remaining mandatory coverage

| Test | Assertion |
|---|---|
| persists the key of the exact prompt the send path dispatched | through `ChatService`, each persisted key equals `sha256(session + newline + dispatched prompt)` and the two recipients differ |
| does not promote an expired delivery from a session row | transport stays `expired`, correlation `unmatched`, no event |
| reconstructs an archive row as accepted for states 0 and 3 | archive channel, accepted |
| refuses a stale generation on the correlation-key backfill | key unchanged |
| does not re-emit after a restart proves the settled state is durable | new connection and service over the same file; still one row, one event |
| fails a blocked reconciliation write and succeeds on retry | write lock held on a second connection; `SQLITE_BUSY` raised; retry after release succeeds |

## 4. Negative controls (the tests can fail)

Each correction was reverted in isolation and the corresponding test failed. The files were restored to the
verified hashes afterwards.

| Correction removed | Test that failed |
|---|---|
| `recentUserRows(candidate.recipientSession, windowFloor)` restored to `candidate.createdAt` | BL-2 intersection test |
| `AND (correlation_state IS NOT ? OR correlation_confidence IS NOT ?)` removed | BL-1 no-op update test |
| `correlation_state NOT IN ('matched','ambiguous')` removed | settled-candidate test |

This is the check that v1 lacked: the intersection was never exercised, so the v1 suite was green while the
recovery path could not work.

## 5. Not tested, and not claimed

- The live `session.inbox.enqueued` body. No live probe was run.
- Replay safety against a refreshed-timestamp replay (the source exposes no event id).
- A full reconciliation sweep interleaved with a busy database; only a single blocked write is tested.
- The O(messages) cost of the reconstruction scan (follow-up F1).

## 6. Change history

- 2026-12-10: v2 test evidence. 86 files / 699 tests, three runs; negative controls recorded; baseline
  corrected to 83 / 655.
