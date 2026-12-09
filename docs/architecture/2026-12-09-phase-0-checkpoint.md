# Phase 0 Checkpoint

Date: 2026-12-09
Scope: Phase 0 (steps 0.1-0.10) of `2026-12-09-final-decision-record.md`.
Status: implemented and independently reviewed in an isolated worktree. Not committed, not pushed,
not deployed to the canonical runtime. Phase 1 not started.

## Environment

- Worktree: `C:\Users\user\.local\share\opencode\worktree\07a179\phase-0-reliability`
- Branch: `feat/phase-0-reliability`, based on `21d4051` (main). The branch has no upstream configured; nothing is pushed.
- The opencode native worktree tool created the worktree from the stale `F:` clone; it was removed
  and recreated from `E:` with `git worktree add`. No F: state remains.

## Baseline before any change

- Canonical HEAD `21d4051`, clean tree (only the untracked assessment docs), lobby healthy on 3005.
- Database backup: `.data/backups/pre-phase0-2026-12-09T10-54-00-003Z.db`, SQLite backup API,
  `integrity_check` ok, 731 messages / 731 events / 0 tasks / 3 projects / 9 migrations.
- Suite: 559/560 (known `use-messages` flake), server tsc clean, web tsc 3 errors (known).

## Steps completed

| Step | Result | Evidence |
|---|---|---|
| 0.1 readiness | `/api/ready` runs `PRAGMA quick_check(1)`; health stays liveness | `server/src/infrastructure/database/probe.ts`, `server/test/ready-db.test.ts` (corrupt file: `SELECT 1` passes, probe fails) |
| 0.2 supervisor | child process, readiness probe, backoff, give-up after 5 short exits, port validation | `server/src/supervisor/{policy,main}.ts`, `server/test/supervisor-main.test.ts` (real spawn, kill, restart) |
| 0.3 backup | SQLite backup API, integrity verification, keep 7, delete bad copies | `server/src/backup/*`, `server/test/backup.test.ts` (5 tests) |
| 0.4 single instance | pid lock, stale takeover, `LOBBY_LOCK_FORCE=1` escape | `server/src/infrastructure/lock/single-instance.ts`, `server/test/single-instance.test.ts` |
| 0.5 green baseline | flake fixed, 3 web tsc errors fixed | `web/test/use-messages.test.ts`, `web/test/tasks-client.test.ts` |
| 0.6 phase edit | `PATCH` accepts `phase` 0-7 under `update`, one event | `task-service.ts`, `routes.ts`, `server/test/tasks-edit.test.ts` |
| 0.7 project id | migration 0009 rebuilds `tasks` with `project_id` FK; wire keeps the name | `0009_task_project_id.sql`, schema/repository/service, `server/test/migration-0009.test.ts` |
| 0.8 membership | registry `projects[]`, two independent gates, counts scoping, per-request freshness, warn once, duplicate names fail closed | `server/src/infrastructure/registry/membership.ts`, caller/service wiring, `server/test/membership.test.ts` |
| 0.9 contract docs | `BOARD.md`, `PROTOCOL.md` updated for membership, `project_forbidden`, editable phase, `GET /api/projects` capability | docs |
| 0.10 SSE posture | loopback trust boundary, non-isolation, seven authentication triggers | `README.md`, `PROTOCOL.md` |

## Migration 0009

- Rebuilds `tasks`: `project_id INTEGER NOT NULL` FK to `registered_projects(id)` ON DELETE RESTRICT;
  unique `(project_id, external_ref)`; task ids preserved.
- Backfills by scalar subquery; an unregistered project name yields NULL and aborts the migration
  (loud, no row loss), verified with a rollback test.
- Drizzle journal and `0009_snapshot.json` updated; the runner applied 10 migrations.
- Tested on a verified copy of the live database as a manual smoke check (731 messages/events
  unchanged, not stored in the worktree) and in the parity test (0000-0008 + 3 task rows -> 0009,
  exact row parity, `foreign_key_check` empty). The parity test is the committed evidence.
- Pre-flight for any future non-empty DB documented in `README.md`.

## Verification

- `npm test`: 76 files / 603 tests, 0 failures, run repeatedly (after every fix batch).
- `npx tsc -p server/tsconfig.json --noEmit`: clean.
- `npx tsc -p web/tsconfig.json --noEmit --incremental false`: clean.
- `npm run build -w web`: compiled and exported.
- Smoke tests: supervisor kill/restart; second server refused by the lock; backup against the live DB.

## Independent review

Three QA passes. First pass: 1 High (readiness probe used `SELECT 1`), 8 Medium, 8 Low; all addressed
except the M13 decision. Second pass: 10/10 steps PASS, with 0.8 conditional on M13. Final pass:
76 files / 603 tests green, the two added tests proven to assert what they claim, and the checkpoint
claims checked against the tree. No Critical or High findings remain.

Resolved after review: corrupt-database readiness, duplicate-name widening, empty project names,
supervisor spin, missing supervisor/migration tests, malformed JSON code, recycled-pid escape,
backup options and path base, zero-task counts, import formatting, README give-up documentation,
backup integrity-failure test, startup scan test, superseded spec annotated.

## M13 decision (accepted 2026-12-09)

Duplicate agent names **fail closed**: the duplicated identity receives no project access
(`details.membership: []`), is warned once, every other agent stays operational, and `/api/agents`
keeps serving every entry unchanged. The final decision record section 2.5 and M13 were amended to
this rule; Addendum 2's union note now points at the final record. Parse-time rejection was
considered and rejected by the human because it would change the bridge-compatible `/api/agents`
behavior locked by `agents-routes` and `agents-mirror`.

## Diff summary

- 25 modified files, 18 new files; 498 insertions and 107 deletions in tracked files, plus the new
  files (migration, supervisor, backup, lock, membership resolver, probe, 9 test files, checkpoint).
- No dependency added; no lockfile change; no web source change (only two web test files).
- All added lines scanned ASCII-clean; no secrets, no DB/lock/backup artifact in the diff.

## Outstanding operational activation (not done, needs separate authorization)

- Install/activate the supervisor as a Windows scheduled task or service, and schedule the daily
  backup. Both are implemented and tested; neither runs on the canonical machine yet.
- Stop the current canonical server and restart it under the supervisor only when the human
  authorizes the cutover; this drops dashboard sessions.
- After activation, verify once: kill the process and watch it return; run `npm run backup` and
  restore the copy into a temp path.

## Commit plan (scope-separated, executed)

Executed as `5aae74f`, `5e0b1cc`, `0907f6b` and this documentation commit.

1. `feat (v1): readiness probe, supervision and verified backups` - health/ready, probe, supervisor,
   backup, lock, package scripts, their tests and README operational sections.
2. `feat (v1): project_id tasks and project membership` - migration 0009 and snapshot, task
   repository/service/caller, registry membership resolver, chat ports, app wiring, their tests,
   BOARD/PROTOCOL contract updates.
3. `test (v1): fix the flaky messages test and web test typings` - the two web test files.
4. `docs (v1): phase 0 checkpoint and contract notes` - the checkpoint file and the superseded-spec
   annotations.

## Remaining risks / notes

- Supervisor and backup are implemented and tested but **not installed or activated** on the
  canonical machine; that is a runtime change outside this checkpoint.
- 0009 will refuse to boot if a task names an unregistered project. The canonical DB has 0 tasks, so
  the risk is zero today; the pre-flight query is documented for later upgrades.
- `/api/ready` is a full-file scan (about 2.4 ms/MB). Acceptable for a 10 s probe on this DB.
- Limit: an agent cannot discover its extra membership from an endpoint; it learns from a
  `project_forbidden` refusal. Recorded as a P1 candidate (`meta`), not a Phase 0 defect.
- The supervisor integration test derives its port from the pid (`3800 + pid % 100`); a concurrent
  run on the same machine is a low flake risk.
- No commit, no push: the commit gate and the no-cutover rule were respected.

## Canonical runtime and database

- Canonical repo still at `21d4051`, only the untracked assessment docs; no source or config touched.
- Canonical DB still 734 messages / 734 events / 0 tasks; health 200; backup verified.
