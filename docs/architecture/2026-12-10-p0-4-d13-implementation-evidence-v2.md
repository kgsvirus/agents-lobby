# P0.4 D13 - Atomic Ambiguity-Group Reconciliation: Implementation Evidence (Revision 2)

Date: 2026-12-10

Status: **FROZEN FOR INDEPENDENT REVIEW. Not committed. Not self-accepted.**

Supersedes: `2026-12-10-p0-4-d13-implementation-evidence.md` (revision 1), which stays untouched
on disk as the rejected revision. Any verdict recorded against revision 1 is void for this package.

Base commit: `80dac1b0bdc0d68636fb2c823c169f829b07da24`
Branch: `feat/p0-1-coordination-foundation-v2`
Worktree: `C:\Users\user\.local\share\opencode\worktree\07a179\p0-1-coordination-foundation-v2`

## 0. What changed since revision 1

Revision 1 was reviewed by both reviewers:

- **Nia: ACCEPT**, with a non-blocking note that the "concurrency" test is a database-lock test,
  not two concurrent `reconcile()` passes (her observation 1).
- **Jap: REJECT**, blocking finding on D13-06 and D13-09: the mandatory "concurrent
  reconciliation of one group" is not tested; the same test is a lock test.

Jap's finding is upheld: clause D13-09 names concurrent reconciliation of one group, and revision
1 did not contain that evidence. **No production code changed.** The correction is test evidence
and this document:

- test 10: two reconciliation passes overlapping on one group produce one committed outcome,
  both members `ambiguous`, and exactly the two events of that single transition;
- test 11: a pass whose group view another writer already settled writes nothing, the group stays
  fully `ambiguous`, and the event count does not grow.

Both new tests pass on first run because the implementation already satisfied D13-06; they close
an evidence gap, not a code gap. The lock test (test 5) remains as its own scenario.

## 1. Files in the frozen package

| File | SHA-256 |
|---|---|
| `server/src/modules/coordination/application/correlation-service.ts` | `82a5e1eee5568e5337eceb16ef871bcfeac60da25dd8052cb0f4ec1ce673979c` |
| `server/src/modules/coordination/application/ports.ts` | `cd053347a434c76d78f36e4ee14aeffb1a677068e372c413c41f22c04e5e6afe` |
| `server/src/modules/coordination/infrastructure/delivery-repository.ts` | `fbba859011cc90383863899f5d4cd3ea17457fa6eb64c6cd0fc21e276fb1ebd8` |
| `server/test/coordination-d13-atomicity.test.ts` | `1e02a7676d812b1ac3d0a8b0b40676bb0a161405eba34d2697ddd465b952123c` |

Three files modified, one file added, 11 tests. No source, test or migration file outside these
four is part of this change. The worktree also holds modified `web/tsconfig.tsbuildinfo` (build
artefact, not part of this change) and the uncommitted P0.4 documentation set.

## 2. The defect

Both write sites recorded an ambiguity group member by member: the inbox path
(`correlation-service.ts` lines 101-110 before the change) and the session-row reconciliation path
(lines 237-243 before the change). Each `markCorrelation` committed on its own, so a failure after
the first write left one member `ambiguous` and the other `unmatched`. `reconciliationCandidates`
excludes `ambiguous` rows, so the next sweep saw the survivor as a group of one and could mark it
`matched` on incomplete evidence.

Measured on the canonical database before this change: 8 ambiguity groups, 28 `ambiguous` rows,
**zero** partial groups. The defect had not materialised in production data.

## 3. The fix

1. **One transaction per group.** `DeliveryRepository.markCorrelationGroup(members, state,
   confidence)` runs `BEGIN IMMEDIATE`, applies every member's existing conditional write, and
   commits once.
2. **All or nothing.** If any member's conditional write affects zero rows, the group throws
   internally, the transaction rolls back, and the call returns an empty list.
3. **Events after the commit.** The service publishes `coordination.delivery_changed` only for the
   rows the committed transaction returned.
4. **Both write sites use it** through one `#markAmbiguous` helper.
5. **No false match from a legacy partial group.** Before the single-candidate path marks
   `matched`, it refuses when a sibling with the same correlation key is already `ambiguous`.

Generation fencing is unchanged: each member write is fenced by its own `attempt_generation`.

## 4. Clause mapping

| Clause | Where satisfied | Test |
|---|---|---|
| D13-01 one transaction per group | `delivery-repository.ts` `markCorrelationGroup` (`BEGIN IMMEDIATE`) | 2, 7 |
| D13-02 both write sites protected | `#markAmbiguous` called from the inbox path and the session-row path | 9, and every group test |
| D13-03 any failure rolls back the group | transaction + `GroupRefused` rollback | 1, 2 |
| D13-04 events only after commit | `#markAmbiguous` publishes the returned rows | 1, 2, 7 (zero events on abort); 3, 10, 11 (exact count on commit) |
| D13-05 generation fencing on every member | per-member `markCorrelation` inside the group | 6 |
| D13-06 repeated **and concurrent** reconciliation safe and idempotent | conditional writes; target-state guard; `immediate()` mutex | 4 (repeated), 5 (concurrent writer), **10 (overlapping passes)**, **11 (stale group view)** |
| D13-07 no partial group marked matched | atomic group write + legacy survivor guard | 7 (property, every write boundary), 8 (legacy survivor) |
| D13-08 prerequisite, no new promotion | no promotion, no prompt path added | unchanged code paths |
| D13-09 mandatory tests | all seven scenarios plus fencing, events, inbox path, two concurrency tests | 1-11 |

## 5. Tests

`server/test/coordination-d13-atomicity.test.ts`, 11 tests:

1. fails before the first write and leaves the whole group untouched;
2. rolls the first member back when a later member fails;
3. settles the whole group on the next pass after a failed one;
4. writes nothing and publishes nothing when the group is already settled;
5. writes no partial group while another writer holds the database (lock scenario);
6. refuses the whole group when a member generation no longer matches (fencing contract);
7. publishes no matched state across a failure at every write boundary (property test, boundaries
   0, 1, 2 of a three-member group);
8. never promotes the survivor of a partial group written by an older version;
9. applies the same protection to the inbox path;
10. **commits one outcome when two reconciliation passes overlap on one group** (new);
11. **refuses a pass whose group view another writer already settled** (new).

Tests 1-3 and 5-8 were watched failing against the unmodified code; observed failures were the
partial states `[ambiguous, unmatched]` and the false match `[ambiguous, matched]`. Test 6 is a
direct contract test of the repository method. Tests 10 and 11 pass on first run: they add
evidence for behaviour the implementation already had.

## 6. Verification

| Check | Result |
|---|---|
| `npx vitest run` (whole server suite) | **87 files / 710 tests passed**, exit 0 |
| `npx tsc -p server/tsconfig.json` (build) | exit 0 |
| `npx tsc -p web/tsconfig.json --noEmit` (typecheck) | exit 0 |
| New test file alone | 11 passed |
| Full-suite runs of this package | 4 runs: 3 green, 1 with the intermittent failure described below |

**Intermittent failure, disclosed:** the first full-suite run of this package failed one test in
`server/test/chat-dedup.test.ts` - "the ingest transaction takes the write lock at BEGIN (BEGIN
IMMEDIATE) ...". That file is untouched by this change and exercises chat dedup, not coordination.
The failure did not reproduce: 8 subsequent runs of that test (3 full-suite, 5 targeted repetitions
alongside the D13 file) were green. The test is timing-sensitive by construction (a 10 ms busy
timeout, described in its own comment as keeping the test instant), and this package adds parallel
database work elsewhere in the suite, which is a plausible trigger for CPU contention. I did not
prove the cause. It is reported here rather than hidden.

## 7. Scope limits

- P0.4 remaining work (D9 lease API, D10 cancellation, migration `0011`) is **not** implemented;
  `0011` does not exist.
- No migration was created or applied by this change. `0010` is already applied to the canonical
  database (11 migrations, verified during Stage 3).
- No operating-contract claim: the universal coordination rules remain a draft.
- Deferred decisions stand: OD-04, OD-05, D2b, D12, D7, D5.
- **Recorded limitation (from Nia's revision-1 review, observation 5):** a group member already at
  the target state counts as a refusal, so a mixed-confidence settled group cannot be upgraded by
  this path. Not a D13 clause; noted for any future confidence-upgrade requirement.
- **Recorded limitation (Nia's observation 3):** the legacy survivor guard is a read followed by a
  write, so a concurrent external writer could race it. The atomic group write cannot itself
  create a partial group; the guard is legacy cleanup, not the primary mechanism.
- A pre-existing supervisor defect was observed during the Stage 3 restart and is **not** fixed
  here: the 5 s SIGKILL timer in `server/src/supervisor/main.ts` (`stopChild`) closes over the
  mutable `child` variable and can kill a newly spawned healthy child. Reported separately.

## 8. What a reviewer is asked to do

1. Verify the four file hashes above; if any differ, stop and report.
2. Judge the implementation against clauses D13-01..D13-09 independently, including the two new
   concurrency tests.
3. Reply to `boss` with exactly one verdict, `ACCEPT` or `REJECT`, and any findings. A rejection
   must name the clause and the evidence.
4. Do not edit the frozen files. Any further correction produces a new revision and new hashes.
