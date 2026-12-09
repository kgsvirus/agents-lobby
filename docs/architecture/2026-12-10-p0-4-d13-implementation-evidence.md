# P0.4 D13 - Atomic Ambiguity-Group Reconciliation: Implementation Evidence

Date: 2026-12-10

Status: **FROZEN FOR INDEPENDENT REVIEW. Not committed. Not self-accepted.**

Base commit: `80dac1b0bdc0d68636fb2c823c169f829b07da24`
Branch: `feat/p0-1-coordination-foundation-v2`
Worktree: `C:\Users\user\.local\share\opencode\worktree\07a179\p0-1-coordination-foundation-v2`

Authority: P0.4-IC-v1 section 3 (clauses D13-01..D13-09), unchanged by P0.4-IC-v2 section 4.
Defect provenance: addendum v2 section 8.3; found by Boss, ruled by Nia (N4), confirmed by Jap.

## 1. Files in the frozen package

| File | SHA-256 |
|---|---|
| `server/src/modules/coordination/application/correlation-service.ts` | `82a5e1eee5568e5337eceb16ef871bcfeac60da25dd8052cb0f4ec1ce673979c` |
| `server/src/modules/coordination/application/ports.ts` | `cd053347a434c76d78f36e4ee14aeffb1a677068e372c413c41f22c04e5e6afe` |
| `server/src/modules/coordination/infrastructure/delivery-repository.ts` | `fbba859011cc90383863899f5d4cd3ea17457fa6eb64c6cd0fc21e276fb1ebd8` |
| `server/test/coordination-d13-atomicity.test.ts` | `95d6a24e5995067693e10245ada7394c2b18b8fb65d9b9cccdd9a6ced467a3c0` |

Three files modified, one file added. No migration, no schema change, no route change,
no change to dispatch, recovery, cancellation or requeue code.

## 2. The defect

Both write sites recorded an ambiguity group member by member:

- inbox path, `correlation-service.ts` lines 101-110 before the change;
- session-row reconciliation path, `correlation-service.ts` lines 237-243 before the change.

Each `markCorrelation` was its own statement and committed on its own. A failure after
the first write left one member `ambiguous` and the other still `unmatched`. The
`reconciliationCandidates` query excludes rows already `ambiguous`, so the next sweep
saw the survivor as a group of one and could mark it `matched` on incomplete evidence.

Measured on the canonical database before this change: 8 ambiguity groups, 28
`ambiguous` rows, **zero** partial groups. The defect had not yet materialised in
production data, but the code path that produces it does.

## 3. The fix

1. **One transaction per group.** `DeliveryRepository.markCorrelationGroup(members,
   state, confidence)` runs `BEGIN IMMEDIATE`, applies every member's existing
   conditional write, and commits once.
2. **All or nothing.** If any member's conditional write affects zero rows - stale
   generation, settled state, no longer eligible - the group throws internally, the
   transaction rolls back, and the call returns an empty list. No partial group is
   ever committed.
3. **Events after the commit.** The service publishes `coordination.delivery_changed`
   only for the rows the committed transaction returned.
4. **Both write sites use it.** The two per-member loops are replaced by one call, so
   the protection is not duplicated per site.
5. **No false match from a legacy partial group.** Before the single-candidate path
   marks `matched`, it refuses when a sibling with the same correlation key is already
   `ambiguous`. That is the state an older version could leave behind; the survivor is
   now never promoted on that evidence.

Existing generation fencing is unchanged and still applies to every member write:
each member is fenced by its own `attempt_generation`.

## 4. Clause mapping

| Clause | Where satisfied | Test |
|---|---|---|
| D13-01 one transaction per group | `delivery-repository.ts` `markCorrelationGroup` (`BEGIN IMMEDIATE`) | complete rollback; property test |
| D13-02 both write sites protected | `correlation-service.ts` `#markAmbiguous` used by the inbox path and the session-row path | inbox-path test; every group test |
| D13-03 any failure rolls back the group | transaction + `GroupRefused` rollback | failure before first write; failure between writes |
| D13-04 events only after commit | `#markAmbiguous` publishes the returned rows | every abort test asserts zero events |
| D13-05 generation fencing on every member | per-member `markCorrelation` call inside the group | member generation contract test |
| D13-06 repeated and concurrent reconciliation safe | conditional writes; settled group is a no-op | settled-group test; blocked-database test |
| D13-07 no partial group marked matched | atomic group write + legacy survivor guard | property test; legacy survivor test |
| D13-08 prerequisite, no new promotion | no path added that promotes `outcome_unknown` or prompts | unchanged code paths |
| D13-09 mandatory tests | all seven covered, plus fencing, event and inbox-path tests | 9 tests listed below |

## 5. Tests

`server/test/coordination-d13-atomicity.test.ts`, 9 tests:

1. fails before the first write and leaves the whole group untouched;
2. rolls the first member back when a later member fails;
3. settles the whole group on the next pass after a failed one;
4. writes nothing and publishes nothing when the group is already settled;
5. writes no partial group while another writer holds the database (concurrency);
6. refuses the whole group when a member generation no longer matches (fencing);
7. publishes no matched state across a failure at every write boundary (property test,
   boundaries 0, 1, 2 of a three-member group);
8. never promotes the survivor of a partial group written by an older version;
9. applies the same protection to the inbox path.

Tests 1-3 and 5-7 were watched failing against the unmodified code before the fix; the
observed failures were the partial states `[ambiguous, unmatched]` and the false match
`[ambiguous, matched]`. Test 6 is a direct contract test of the repository method, which
does not exist before the fix.

## 6. Verification at freeze time

| Check | Result |
|---|---|
| `npx vitest run` (whole server suite) | **87 files / 708 tests passed**, exit 0 |
| `npx tsc -p server/tsconfig.json` (build) | exit 0 |
| `npx tsc -p web/tsconfig.json --noEmit` (typecheck) | exit 0 |
| New test file alone | 9 passed |
| Files changed outside the four above | none |

Baseline before D13 was 86 files / 699 tests; the difference is this file's 9 tests.

## 7. Scope limits

- P0.4 remaining work (D9 lease API, D10 cancellation, migration `0011`) is **not**
  implemented; `0011` does not exist.
- No migration was created or applied by this change. Migration `0010` is already
  applied to the canonical database (11 migrations, verified during Stage 3).
- No operating-contract claim: the universal coordination rules remain a draft.
- Deferred decisions stand: OD-04 (system cancellation), OD-05 (per-row unknown
  aging), D2b (no automatic retry of `failed`), D12, D7, D5.
- A pre-existing supervisor defect was observed during the Stage 3 restart and is
  **not** fixed here: the 5 s SIGKILL timer in `server/src/supervisor/main.ts`
  (`stopChild`) closes over the mutable `child` variable, so it can kill a newly
  spawned, healthy child. Reported separately; outside D13.

## 8. What a reviewer is asked to do

1. Verify the four file hashes above; if any differ, stop and report.
2. Judge the implementation against clauses D13-01..D13-09 independently.
3. Reply to `boss` with exactly one verdict, `ACCEPT` or `REJECT`, and any findings.
   A rejection must name the clause and the evidence.
4. Do not edit the frozen files. Any correction produces a new revision, new hashes and
   a new review.
