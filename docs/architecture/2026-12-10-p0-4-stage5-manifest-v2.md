# P0.4 Stage 5 - Frozen Manifest, Revision 2

Date: 2026-12-10

Status: **FROZEN FOR INDEPENDENT REVIEW.** Base commit `adf817cd326ca97e43d69266b1e7460d3f278afe`.

Supersedes the revision-1 manifest, rejected with the package. Revision 1 and its documents stay
untouched on disk.

## 1. Changed files (13)

No file outside this list is part of the stage. `web/tsconfig.tsbuildinfo` is a build artefact
modified in the worktree, not part of the change.

| # | File | Status | SHA-256 |
|---|---|---|---|
| 1 | `server/src/modules/coordination/application/correlation-service.ts` | modified | `1f2db826459603d0b2969684751362deb3d7f73a2cc6ccab0675a0c532bf6dbb` |
| 2 | `server/src/modules/coordination/application/ports.ts` | modified | `016ea1d978071e1e9165fe8ea6c1b54a11a4b29b3991b520e384fa4489a863c6` |
| 3 | `server/src/modules/coordination/infrastructure/delivery-repository.ts` | modified | `45909983cd75b21e4efb2d35a56eec51de48a6fc190f170a382c74111508f2cf` |
| 4 | `server/src/infrastructure/database/schema.ts` | modified | `b4bbaf1fe1834658f1b8e3634cd24336b46a0d508876e30f6a6e3f19ee77d4c8` |
| 5 | `server/src/infrastructure/database/migrations/0011_cancel_audit.sql` | added | `403c775b70c7c9026078678f48932b173fb626880728ee4805bf7bd1ec0c6c99` |
| 6 | `server/src/infrastructure/database/migrations/meta/0011_snapshot.json` | added | `48ede0ccdf356964a97d4632a6df90df4dfe69f56fb0f78ccc39a515cc4250c3` |
| 7 | `server/src/infrastructure/database/migrations/meta/_journal.json` | modified | `ca147a7b92cbb60e4bfe9084d8b5efc0af57c6713edabe89bf95d8dd8629e6b6` |
| 8 | `server/src/api/routes/coordination.ts` | added | `e3ef8665f189181c6ff0fe49d229eedc32e4ce1452d5233683dc3b46ca45e399` |
| 9 | `server/src/app.ts` | modified | `79bf1dc9e6835ef1a3926171427e3cea6e51c132a54b1af6cf22eac3e52032d8` |
| 10 | `server/test/coordination-lease-recovery.test.ts` | added | `f0c8fc4732235520c0fd250ab27f6fc708effaf327d70bd331c92c13fa8e95b3` |
| 11 | `server/test/coordination-cancellation.test.ts` | added | `780deba146934629c09b1d1f4c5e2dda59db24698f2beb423653d2b7c238169e` |
| 12 | `server/test/coordination-migration-0011.test.ts` | added | `1b17da10e085baa63d85772d3c6e53721798f9a648d19c990b6f498f3e3a5fd8` |
| 13 | `server/test/coordination-bounded-read.test.ts` | added | `0f67369cfa9454b8a3b5a208a2086959013d870558827020f8608775729af4f0` |

`correlation-service.ts` changed by one keyword only: `senderOf` is exported so the bounded read
composes the same prompt text the correlation service stores. This is the only accepted D13 file
whose hash differs from the D13 package; the D13 test file is unchanged (`1e02a767...`).

## 2. Evidence documents (revision 2)

| File | SHA-256 |
|---|---|
| `docs/architecture/2026-12-10-p0-4-stage5-implementation-record-v2.md` | `667ea22fe4f804c2ac7b600ec6c68f80fd16f39007a797e8ea8db95f13810a36` |
| `docs/architecture/2026-12-10-p0-4-stage5-migration-evidence.md` | `47d2db9935c0267d0bfb9cdd0cb0d3d6ea6afab29bf12200e1bc15cf09fbc005` |
| `docs/architecture/2026-12-10-p0-4-stage5-test-evidence-v2.md` | `afadb8a6537d699e44ba713ed31260fb482f0c60d4ff025a23c05d7b5420885a` |
| `docs/architecture/2026-12-10-p0-4-stage5-completion-report-v2.md` | `0181e74d7662029ba4ade3a637c8786a93e10e85411bb4578b738e3f3d8790e7` |

The migration evidence document is unchanged from revision 1 because migration 0011 did not change.

## 3. Unchanged accepted files (spot checks)

| File | Meaning |
|---|---|
| `server/test/coordination-d13-atomicity.test.ts` | D13 evidence unchanged (`1e02a767...`) |
| `server/src/infrastructure/database/migrations/0010_large_maelstrom.sql` | 0010 untouched |
| `server/src/infrastructure/database/migrations/meta/0010_snapshot.json` | 0010 snapshot untouched |

## 4. Review scope

- The 13 changed files against P0.4-IC-v1 sections 4 (LR), 6 (CN), 10 (ST-01), 14 (MG).
- The four evidence documents.
- The rehearsal report at `E:\AppData\Local\Temp\opencode\p04-0011-rehearsal\after.json`.
- Out of scope: the deferred items listed in the implementation record, section 5 and the
  completion report, section 4.
