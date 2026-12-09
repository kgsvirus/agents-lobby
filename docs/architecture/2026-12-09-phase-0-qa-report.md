# Phase 0 - Independent QA Record

Date: 2026-12-09
Reviewer: QA Reviewer (independent session), read-only throughout.
Workspace: `C:\Users\user\.local\share\opencode\worktree\07a179\phase-0-reliability`,
branch `feat/phase-0-reliability`, based on `21d4051`.

Three passes. The first pass found 1 High, 8 Medium and 8 Low; the second verified the fixes and
returned 10/10 steps PASS with step 0.8 conditional on the M13 decision; the third confirmed the two
added tests, the checkpoint claims, and the final state.

## Pass 1 - findings

High:

- **H1. `/api/ready` could not see a dead or corrupt image.** The probe used `SELECT 1`, which is
  evaluated in memory. Measured: on a corrupted file `SELECT 1` returns `{"one":1}` while a table
  read throws `SQLITE_CORRUPT`; the supervisor would keep a dead server classified healthy.
  Fixed with `PRAGMA quick_check(1)` (`server/src/infrastructure/database/probe.ts`) and a corrupt-file
  test.

Medium:

- **M1. Duplicate agent names were unioned (authorization widening).** Two `dev` entries granted a task
  in a second project. The decision record said reject at parse time. Fixed by fail-closed membership;
  the final record was amended to that rule by the human (M13).
- **M2. Empty project names were accepted.** `projects: [""]` built and warned instead of failing.
  Fixed: trimmed, minimum length 1.
- **M3. Supervisor restarted a permanently failing child forever** and built `NaN` from a bad port.
  Fixed: port validation and give-up after five consecutive short-lived exits.
- **M4. No automated supervisor test.** Fixed: `server/test/supervisor-main.test.ts` spawns the real
  supervisor, kills the child, and asserts a new pid and readiness.
- **M5. No migration parity test.** Fixed: `server/test/migration-0009.test.ts` builds a 0000-0008
  folder, seeds projects and tasks, applies the real chain, and asserts row parity, `foreign_key_check`
  and the unique index.
- **M6. A task naming an unregistered project aborts boot, with no pre-flight.** Fixed by documenting
  the query in `README.md`; the canonical database has zero tasks, so no current exposure.
- **M7. Malformed registry JSON answered `internal_error`.** Fixed: `readSync` maps `SyntaxError` to
  `registry_unavailable`.
- **M8. The lock trusted a pid and never used the recorded start time.** Fixed with a documented,
  logged `LOBBY_LOCK_FORCE=1` escape; recycled pids are otherwise a permanent block.

Low: unused backup option, backup path base, missing zero-task membership counts, a split import line,
a stale spec bullet, a README encoding observation (pre-existing middle dots, nothing added), the
readiness timeout comment, and an untested integrity-failure deletion. All addressed or recorded.

## Pass 2 - fix verification

The reviewer reproduced each fix itself: corrupt-file readiness (probe fails where `SELECT 1` passes),
duplicate-name denial (403 with `membership: []`, one warning), empty project name (500
`registry_unavailable`), supervisor port/give-up (by reading and by policy tests), the spawn/kill/
restart test, the migration parity and rollback test, the README pre-flight, malformed JSON (500
`registry_unavailable`), the force flag, backup options/path, zero-task counts, import formatting, and
the seven SSE authentication triggers.

Commands: `npm test` 601/601 twice, both `tsc` clean, web export builds. No Critical or High findings
remained; the only Medium was the M13 record wording, since amended.

## Pass 3 - final sign-off

Commands: `npm test` 76 files / 603 tests, 0 failures; server and web `tsc` clean; web export builds.

- The backup integrity-failure test proves the bad destination is deleted.
- The startup-scan test calls the real entry point twice and sees one warning.
- The checkpoint file was checked against the tree; four wording/count issues were corrected before
  this record.
- The reviewer confirmed that parse-time rejection would require rewriting `agents-routes` and
  `agents-mirror`, which lock `/api/agents` to serving every entry; fail-closed preserves that contract.

Verdict: **Checkpoint 0 declarable**, 10/10 steps PASS, no Critical or High findings, no test gaps.
The M13 condition was resolved by the human's decision on 2026-12-09.

## Not verifiable from the worktree

Canonical HEAD and tree state, the live database counts and backup file, the running lobby's health,
and the pre-change 559/560 baseline. They were verified directly by the implementer and are reported
in the checkpoint file.
