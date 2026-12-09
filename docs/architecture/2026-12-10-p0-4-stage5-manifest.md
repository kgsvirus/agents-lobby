# P0.4 Stage 5 - Frozen Manifest

Date: 2026-12-10

Status: **FROZEN FOR INDEPENDENT REVIEW.** Base commit `adf817cd326ca97e43d69266b1e7460d3f278afe`.

## 1. Changed files (11)

No file outside this list is part of the stage. `web/tsconfig.tsbuildinfo` is modified in the
worktree by the build and is not part of the change.

| # | File | Status | SHA-256 |
|---|---|---|---|
| 1 | `server/src/modules/coordination/application/ports.ts` | modified | `f17c73ff3f21def72dd582f605e03dbccf46d55570f17dfeb4306297cd05e645` |
| 2 | `server/src/modules/coordination/infrastructure/delivery-repository.ts` | modified | `a173c91fa247a1c17e7c14243cbcff4138e9574cb9a908d0343252d493784cc0` |
| 3 | `server/src/infrastructure/database/schema.ts` | modified | `b4bbaf1fe1834658f1b8e3634cd24336b46a0d508876e30f6a6e3f19ee77d4c8` |
| 4 | `server/src/infrastructure/database/migrations/0011_cancel_audit.sql` | added | `403c775b70c7c9026078678f48932b173fb626880728ee4805bf7bd1ec0c6c99` |
| 5 | `server/src/infrastructure/database/migrations/meta/0011_snapshot.json` | added | `48ede0ccdf356964a97d4632a6df90df4dfe69f56fb0f78ccc39a515cc4250c3` |
| 6 | `server/src/infrastructure/database/migrations/meta/_journal.json` | modified | `ca147a7b92cbb60e4bfe9084d8b5efc0af57c6713edabe89bf95d8dd8629e6b6` |
| 7 | `server/src/api/routes/coordination.ts` | added | `8e67548dea567cea89f7630a849f217b0d9c8a70ea20c64dd67abb4bb2100fbc` |
| 8 | `server/src/app.ts` | modified | `2b361f039d0c45abe3d115fd69c1bae2d2bbe87683ce632eae8591b2e6afda44` |
| 9 | `server/test/coordination-lease-recovery.test.ts` | added | `9fd01010fa84d1e693d85fc4d73baa7abc00ad10affa440dac96b9e42ef1cf53` |
| 10 | `server/test/coordination-cancellation.test.ts` | added | `b8a0e03c5a94ec01873e16041015e58f8f0de749ab57dc80ae93732a136499c4` |
| 11 | `server/test/coordination-migration-0011.test.ts` | added | `0eee48f1e37df3c4ff8889576a9c9aa28ca0d1e72f18a4b7044eefda31e63747` |

## 2. Evidence documents (4)

| File | SHA-256 |
|---|---|
| `docs/architecture/2026-12-10-p0-4-stage5-implementation-record.md` | `2efdb2146b22afb70b352a3bf63896f41010d658e605d47d041d8c7c1d07b602` |
| `docs/architecture/2026-12-10-p0-4-stage5-migration-evidence.md` | `47d2db9935c0267d0bfb9cdd0cb0d3d6ea6afab29bf12200e1bc15cf09fbc005` |
| `docs/architecture/2026-12-10-p0-4-stage5-test-evidence.md` | `8264fc47f704a33b22f841e37af525fa5ad2965ca0267ae97a24f6fbb6a9ad01` |
| `docs/architecture/2026-12-10-p0-4-stage5-completion-report.md` | `94f07971702093b798f2c0b6a62920503f56045ba6fcf4768afda3d95926cde6` |

This manifest is not self-hashed; the review message carries its hash.

## 3. Unchanged accepted files (spot checks)

| File | SHA-256 | Meaning |
|---|---|---|
| `server/src/modules/coordination/application/correlation-service.ts` | `82a5e1ee...` | D13 unchanged |
| `server/test/coordination-d13-atomicity.test.ts` | `1e02a767...` | D13 evidence unchanged |
| `server/src/infrastructure/database/migrations/0010_large_maelstrom.sql` | unchanged vs HEAD | 0010 untouched |
| `server/src/infrastructure/database/migrations/meta/0010_snapshot.json` | unchanged vs HEAD | 0010 snapshot untouched |

`ports.ts` and `delivery-repository.ts` do differ from their D13 hashes: D9/D10 add methods and map
the two new columns, which is the genuine dependency the brief allows.

## 4. Review scope

- The 11 changed files above, against P0.4-IC-v1 sections 4, 6 and 14 (unchanged in v2).
- The four evidence documents.
- The migration rehearsal report at
  `E:\AppData\Local\Temp\opencode\p04-0011-rehearsal\after.json` (disposable copy).
- Out of scope: everything in the implementation record, section 5.
