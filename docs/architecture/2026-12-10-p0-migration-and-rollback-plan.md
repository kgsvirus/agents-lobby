# P0 Migration and Rollback Plan - Migration 0010

Date: 2026-12-10

Status: **PREPARATION ONLY - NOT IMPLEMENTATION AUTHORIZATION**

Audience: the human authorizing P0, the execution operator, the implementation owner and the domain reviewer.

This document is authoritative for database operations and recovery. It does not authorize a migration. The
implementation plan is the primary execution document; the test and QA matrix is authoritative for evidence;
the readiness report summarizes the package.

Companion documents:

- `2026-12-10-p0-implementation-plan.md`
- `2026-12-10-p0-test-qa-matrix.md`
- `2026-12-10-p0-risk-register.md`
- `2026-12-10-p0-review-findings-closure.md`
- `2026-12-10-p0-implementation-authorization-checklist.md`
- `2026-12-10-p0-readiness-report.md`

## 1. Migration identity and ordering

| Order | Migration | Contents | Status |
|---|---|---|---|
| applied | `0009_task_project_id` | `tasks.project_id`, FK, task rebuild | shipped |
| next | `0010` coordination | `coordination_deliveries`, `coordination_delivery_attempts`, `coordination_delivery_resolutions`, `coordination_rounds`, `coordination_escalations`, `system` role seat | not authorized |
| later | `0011` / `0012` | Phase 1 planning and approvals | not authorized |
| later | `0013` | P3 `agent_activity` | not authorized |

Rules:

- `0010` is additive and follows `0009`. It is not renumbered.
- Phase 1 keeps `0011`/`0012`; P3 keeps `0013`. If Phase 1 is authorized first, the order swaps only by an
  explicit human decision recorded in the roadmap; this plan assumes coordination is next.
- The drizzle journal (`migrations/meta/_journal.json`) gains one entry at index 10 with the generated tag.
  The generated SQL file is `migrations/0010_<generated-name>.sql` and the snapshot is
  `migrations/meta/0010_snapshot.json`.
- The server applies migrations at startup: `openDatabase` -> `runMigrations` in
  `server/src/app.ts:78-80`, using `server/src/infrastructure/database/client.ts`.

## 2. Existing dependencies and preconditions

| Dependency | Verified fact |
|---|---|
| `0009` applied | `tasks` uses `project_id` with FK to `registered_projects` |
| `messages` | `id` PK; `message_id` column; unique `idx_msg_message_id` on `(message_id, sender)` from `0005`/`0006` |
| `role_permissions` | Table from `0007`; seeded once while empty by `seedTaskDefaults` |
| `registered_projects` | Table from `0008`; seeded by the application |
| SQLite | better-sqlite3; `busy_timeout = 5000`; `PRAGMA foreign_keys` must be ON for enforcement |
| Server | One server per database; supervisor owns the process; port from `LOBBY_PORT` (3005 reference) |

Preconditions:

1. The human has authorized P0 implementation and the migration separately.
2. The working tree contains the reviewed migration and code; no uncommitted unrelated schema change.
3. The server is stopped and the single-instance lock is released; no other process holds `.data/dev.db`.
4. Free disk space is at least three times the database size.
5. A fresh backup exists and passes `PRAGMA integrity_check`.
6. The test/QA matrix has passed on a copy of the database.
7. The execution operator has recorded the current migration state (`__drizzle_migrations`) and row counts.

## 3. Shutdown and verified backup

1. Stop the supervisor (`AgentsLobbySupervisor` scheduled task or the running `npm run supervise` process).
2. Confirm the process is gone and `/api/health` is unreachable; confirm the single-instance lock is stale or
   released. Do not start a second server on the same database.
3. Run `npm run backup` (wraps `server/src/backup/main.ts` and `backupDatabase`). The backup uses SQLite's
   online backup API and runs `PRAGMA integrity_check`; a failed check removes the bad copy.
4. Record the backup path, bytes, table count and integrity result.
5. Optionally make a second raw copy of `.data/dev.db` plus any `-wal`/`-shm` files while the server is
   stopped; keep it read-only until the migration is accepted.
6. Record baseline counts: `messages`, `tasks`, `task_events`, `role_permissions`, `registered_projects`,
   `agents`, `projects`, `events`, `bookmarks`.

Do not run the migration while a backup is being written. Do not delete the backup until the human accepts the
rollout.

## 4. Migration 0010 SQL scope

The following is the required shape. The exact generated SQL is reviewed against this shape; no column or
constraint is added silently.

### 4.1 `coordination_deliveries`

```
id                   INTEGER PRIMARY KEY AUTOINCREMENT
delivery_key         TEXT NOT NULL UNIQUE
message_id           INTEGER NULL REFERENCES messages(id) ON DELETE SET NULL
sender               TEXT NOT NULL
recipient            TEXT NOT NULL
recipient_session    TEXT NULL
channel              TEXT NOT NULL
project              TEXT NULL
task_id              INTEGER NULL REFERENCES tasks(id) ON DELETE SET NULL
task_title           TEXT NULL
round                INTEGER NULL
kind                 TEXT NOT NULL
correlation_key      TEXT NULL
correlation_state    TEXT NOT NULL DEFAULT 'unmatched'
correlation_confidence TEXT NULL
transport_state      TEXT NOT NULL
transport_confidence TEXT NOT NULL
processing_state     TEXT NOT NULL DEFAULT 'none'
processing_confidence TEXT NULL
ack_state            TEXT NOT NULL DEFAULT 'not_required'
ack_confidence       TEXT NULL
claimed_at           TEXT NULL
claimed_by           TEXT NULL
lease_expires_at     TEXT NULL
last_attempt_at      TEXT NULL
attempt_generation   INTEGER NOT NULL DEFAULT 1
artifact_path        TEXT NULL
artifact_version     TEXT NULL
attempts             INTEGER NOT NULL DEFAULT 0
next_attempt_at      TEXT NULL
last_error           TEXT NULL
dead_cause           TEXT NULL
unknown_since        TEXT NULL
accepted_at          TEXT NULL
inbox_at             TEXT NULL
processing_at        TEXT NULL
processing_ended_at  TEXT NULL
acked_at             TEXT NULL
expires_at           TEXT NULL
created_at           TEXT NOT NULL
updated_at           TEXT NOT NULL
```

CHECK constraints:

- `channel IN ('session','notice','archive')`.
- `transport_state IN ('created','sending','accepted','inbox','failed','outcome_unknown','expired','cancelled','superseded','dead')`.
- `processing_state IN ('none','started','ended')`.
- `ack_state IN ('not_required','pending','acked','rejected')`.
- `correlation_state IN ('unmatched','matched','ambiguous','matched_normalized')`.
- `kind IN ('message','assignment','unblocked','approval_request','freeze','verdict_request','handoff','blocker','reminder','escalation','notice')`.
- `dead_cause IN ('attempt_cap','human_no_evidence')` when `transport_state = 'dead'`, otherwise NULL.
- `unknown_since IS NOT NULL` when `transport_state = 'outcome_unknown'`, otherwise NULL.
- Confidence columns in `('observed','estimated','reported')` when set.

Indexes:

- `(transport_state, next_attempt_at)`.
- `(transport_state, lease_expires_at)`.
- `(recipient_session, transport_state)`.
- `(task_id)`.
- `(created_at)`.
- `(ack_state, expires_at)`.
- `(correlation_key, transport_state)`.
- `(transport_state, unknown_since)` for aging.

`unknown_since` is a readiness clarification (R3): a dedicated column, not `updated_at`, so unrelated
processing, ack or bookkeeping updates cannot reset the age origin. It is set when entering
`outcome_unknown` and cleared when leaving it. Impact: one nullable column and one index; no backfill.

### 4.2 `coordination_delivery_attempts`

```
id              INTEGER PRIMARY KEY AUTOINCREMENT
delivery_id     INTEGER NOT NULL REFERENCES coordination_deliveries(id) ON DELETE CASCADE
generation      INTEGER NOT NULL
attempt_no      INTEGER NOT NULL
worker          TEXT NOT NULL
claimed_at      TEXT NOT NULL
lease_expires_at TEXT NOT NULL
result          TEXT NOT NULL
error           TEXT NULL
created_at      TEXT NOT NULL
UNIQUE(delivery_id, generation, attempt_no)
```

`result IN ('sending','accepted','failed','outcome_unknown','stale')`. A stale update targets the existing
attempt row; it never inserts a new one when the row is missing.

### 4.3 `coordination_delivery_resolutions`

```
id              INTEGER PRIMARY KEY AUTOINCREMENT
delivery_id     INTEGER NOT NULL REFERENCES coordination_deliveries(id) ON DELETE CASCADE
kind            TEXT NOT NULL
actor           TEXT NOT NULL
actor_kind      TEXT NOT NULL
authorization   TEXT NOT NULL
evidence_source TEXT NULL
evidence_ref    TEXT NULL
reason          TEXT NOT NULL
previous_state  TEXT NOT NULL
new_state       TEXT NOT NULL
generation      INTEGER NOT NULL
created_at      TEXT NOT NULL
```

`kind IN ('resolve','requeue')`; `actor_kind IN ('human','coordinator','system')`;
`authorization IN ('human','automatic','coordinator')`;
`evidence_source IN ('inbox_event','session_row','port_refusal','human_investigation','no_evidence')` when set.
Invalid resolve pairs write no row.

### 4.4 `coordination_rounds`

```
id              INTEGER PRIMARY KEY AUTOINCREMENT
task_id         INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE
project         TEXT NOT NULL
round           INTEGER NOT NULL
owner           TEXT NOT NULL
writer          TEXT NULL
reviewers_json  TEXT NOT NULL DEFAULT '[]'
artifact_path   TEXT NULL
frozen_version  TEXT NULL
state           TEXT NOT NULL
opened_at       TEXT NOT NULL
closed_at       TEXT NULL
closed_by       TEXT NULL
closed_version  TEXT NULL
created_at      TEXT NOT NULL
updated_at      TEXT NOT NULL
UNIQUE(task_id, round)
```

`state IN ('open','closed','invalidated')`. Empty in P0; the P1.2b parser fills it.

### 4.5 `coordination_escalations`

```
id           INTEGER PRIMARY KEY AUTOINCREMENT
subject_kind TEXT NOT NULL
subject_id   INTEGER NULL
reason       TEXT NOT NULL
tier         INTEGER NOT NULL
raised_by    TEXT NOT NULL
raised_at    TEXT NOT NULL
resolved_at  TEXT NULL
details      TEXT NULL
```

`subject_kind IN ('delivery','ack','claim','panel','authority','round')`; `tier IN (1,2,3)`.
Empty in P0; used in P1.

### 4.6 `system` role seat

```
INSERT OR IGNORE INTO role_permissions (role, capability)
VALUES ('system', 'read'), ('system', 'comment');
```

The insert is explicit and idempotent. It is not the empty-only `seedTaskDefaults` path. The `system` role
must not receive create, update, assign, move, approve or plan.

### 4.7 Existing tables

- `messages`: no column change, no rebuild. The authority path and projection are behavior changes.
- `tasks`, `task_dependencies`, `registered_projects`, `task_events`: no schema change.
- `role_permissions`: data insert only.

## 5. Execution

1. Verify the working tree and reviewed migration hash.
2. Run the migration on a copy first (parity test) and compare schema, indexes, foreign keys, CHECKs and counts.
3. On the stopped production database, start the new server once so `runMigrations` applies `0010`, or run the
   reviewed one-off migration path if the implementation owner provides one.
4. Watch startup logs for the migration entry and any constraint error.
5. Do not send messages during the migration window.
6. On success, start the supervisor and run the smoke checks in section 6.
7. If any step fails, stop and follow section 7.

## 6. Verification

Postconditions:

| Check | Expected |
|---|---|
| `__drizzle_migrations` | One new `0010` entry; no duplicate or skipped entry |
| Tables | Five new coordination tables exist |
| Columns | `dead_cause`, `unknown_since`, `attempt_generation`, `attempts` present |
| Indexes | The eight delivery indexes and both unique indexes exist |
| FKs | Delivery -> messages SET NULL; delivery -> tasks SET NULL; attempts/resolutions -> delivery CASCADE; rounds -> tasks CASCADE |
| CHECKs | Inserting an invalid enum, `dead_cause` or `unknown_since` fails |
| `system` role | `read` and `comment` present; settings edit refused |
| Existing counts | `messages`, `tasks`, `task_events`, `registered_projects`, `role_permissions` counts as recorded, plus two `system` rows |
| Integrity | `PRAGMA integrity_check` returns `ok`; `PRAGMA foreign_key_check` returns no rows |
| Old behavior | `/api/messages` still returns rows; `/send` still works in the dark rollout |
| Projection | A test message can project 0/1/2/3 as specified |

## 7. Rollback and recovery

There is no down migration. The approved rollback is a restore.

| Failure | Action |
|---|---|
| Migration fails before any write | Fix the reviewed SQL or restore the backup; no data change is expected |
| Migration partially applies | Stop the server; restore the verified backup; do not hand-edit the schema |
| Post-migration smoke fails | Stop the server; restore the backup and the previous code; investigate on a copy |
| Code rollback without database rollback | Previous code can ignore additive tables, but the `system` role is visible in settings; the approved clean rollback is restore |
| Backup fails integrity | Do not proceed; make a new backup and verify it |
| Restore fails | Stop; keep the failed database and backup; do not attempt a second restore until the cause is known |

Code rollback versus database rollback:

- Preferred: restore the database backup, then deploy the previous code. This returns both schema and role
  data to the pre-P0 state.
- Code-only rollback: deploy the previous code and leave the additive tables. This is not the approved clean
  state; it is acceptable only for a short diagnostic window and requires human approval.
- Data rollback: restore the verified backup. This discards any messages or tasks created after the backup;
  that is the data-loss window and must be announced before the migration.

## 8. Data-loss and irreversible operations

- The migration is additive; no existing table is rebuilt or dropped. No message body is copied into a
  coordination table.
- The only irreversible operation is applying the migration to the live database; recovery is the backup.
- The `system` insert is idempotent; a rerun after a partial failure should use the reviewed
  `INSERT OR IGNORE`.
- The backup is the recovery point. Deleting it before human acceptance is forbidden.
- The migration does not backfill delivery rows. Reconciliation creates them lazily; a missing row is not
  proof that no prompt was sent.

## 9. Phase 1 and P3 reconciliation

- Phase 1 remains `0011`/`0012`; P3 remains `0013`.
- `coordination_rounds` and `coordination_escalations` are created empty in `0010` and are used by later phases.
- If Phase 1 is authorized before coordination, the human must explicitly swap the sequence; this plan does not
  renumber silently.
- No P1 or P3 table is created in `0010`.

## 10. Change history

- 2026-12-10: Initial migration and rollback plan. Records `0010`, the additive schema, the `system` insert,
  backup/restore, verification and the `unknown_since` readiness clarification. No migration run.
