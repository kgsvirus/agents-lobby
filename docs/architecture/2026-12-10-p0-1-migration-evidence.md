# P0.1 Migration Evidence - 0010

Date: 2026-12-10

Status: **IMPLEMENTATION EVIDENCE - P0.1 ONLY. VERSION 2 AFTER INDEPENDENT REVIEW. NOT P0.2 AUTHORIZATION.**

Audience: the human authorizing P0.1, Nia (independent QA), Jap (domain reviewer).

This document records the migration and recovery evidence for `0010`. The canonical live database was not
migrated. The migration was applied to a consistent copy made with SQLite's online backup API. The
implementation record is `2026-12-10-p0-1-implementation-record.md`; the test evidence is
`2026-12-10-p0-1-test-evidence.md`; the QA handoff is `2026-12-10-p0-1-qa-handoff.md`.

## 1. Migration identity

| Field | Value |
|---|---|
| Number | `0010` |
| Tag | `0010_large_maelstrom` |
| Previous | `0009_task_project_id` |
| Journal entries | 11 (10 applied before P0.1, 1 new) |
| SQL file | `server/src/infrastructure/database/migrations/0010_large_maelstrom.sql` |
| Snapshot | `server/src/infrastructure/database/migrations/meta/0010_snapshot.json` |
| Apply mechanism | `runMigrations` at server startup (`server/src/app.ts:78-80`, `client.ts`) |
| Down migration | none; rollback is restore |
| Expected role delta | +2 rows (`system`: read, comment) |

## 2. Backup

| Field | Value |
|---|---|
| Method | SQLite online backup API from a read-only connection |
| Source | `E:/DEVELOPMENT/AI/PROJECTS/Agents-Lobby/.data/dev.db` |
| Backup | `E:\AppData\Local\Temp\opencode\p0-1-evidence\dev-backup-2026-12-09T17-15-08-282Z.db` |
| Bytes | 3,153,920 |
| SHA-256 | `c1c21d90be89ff3da36bf0ea421c504633c6d9b61dec5c811ae3f24b2d007950` |
| Source size | 3,153,920 bytes |
| Source migrations before/after | 10 / 10 |
| Source coordination tables before/after | none / none |
| Source counts before | messages 1017; tasks 0; task_events 0; role_permissions 39; registered_projects 3 |
| Source counts after | messages 1017; tasks 0; task_events 0; role_permissions 39; registered_projects 3 |

The canonical database was opened read-only and copied. No migration, write or schema change was applied to
it. The source counts and migration count were re-read after the copy and are unchanged.

## 3. Migration on the copy

| Check | Result |
|---|---|
| Applied on | `dev-migrated-2026-12-09T17-15-08-282Z.db` |
| Migration count after | 11 |
| Messages | 1017 (unchanged) |
| Tasks | 0 (unchanged) |
| Task events | 0 (unchanged) |
| Registered projects | 3 (unchanged) |
| Role permissions | 41 (39 + 2 system rows) |
| System capabilities | `comment`, `read` |
| `PRAGMA integrity_check` | `ok` |
| `PRAGMA foreign_key_check` | empty |
| Invalid transport state insert | `CHECK constraint failed: chk_coord_transport` |
| Dead without cause insert | `CHECK constraint failed: chk_coord_dead_cause` |

## 4. Schema verification

Tables created:

- `coordination_deliveries`
- `coordination_delivery_attempts`
- `coordination_delivery_resolutions`
- `coordination_rounds`
- `coordination_escalations`

`coordination_deliveries` columns (41):

`id`, `delivery_key`, `message_id`, `sender`, `recipient`, `recipient_session`, `channel`, `project`,
`task_id`, `task_title`, `round`, `kind`, `correlation_key`, `correlation_state`,
`correlation_confidence`, `transport_state`, `transport_confidence`, `processing_state`,
`processing_confidence`, `ack_state`, `ack_confidence`, `claimed_at`, `claimed_by`, `lease_expires_at`,
`last_attempt_at`, `attempt_generation`, `artifact_path`, `artifact_version`, `attempts`, `next_attempt_at`,
`last_error`, `dead_cause`, `unknown_since`, `accepted_at`, `inbox_at`, `processing_at`,
`processing_ended_at`, `acked_at`, `expires_at`, `created_at`, `updated_at`.

Indexes:

- `coordination_deliveries_delivery_key_unique`
- `idx_coord_transport_next`
- `idx_coord_transport_lease`
- `idx_coord_session_state`
- `idx_coord_task`
- `idx_coord_created`
- `idx_coord_ack_expires`
- `idx_coord_correlation`
- `idx_coord_unknown`
- `idx_coord_attempt_unique`
- `idx_coord_round_task_round`

Foreign keys:

| From | To | On delete |
|---|---|---|
| `coordination_deliveries.message_id` | `messages.id` | SET NULL |
| `coordination_deliveries.task_id` | `tasks.id` | SET NULL |
| `coordination_delivery_attempts.delivery_id` | `coordination_deliveries.id` | CASCADE |
| `coordination_delivery_resolutions.delivery_id` | `coordination_deliveries.id` | CASCADE |
| `coordination_rounds.task_id` | `tasks.id` | CASCADE |

CHECK constraints include: channel, transport state, transport/processing/ack/correlation confidence,
processing state, ack state, correlation state, kind, `dead_cause` (non-null exactly when dead),
`unknown_since` (non-null exactly when outcome_unknown), attempt result, resolution kind, actor kind,
authorization, evidence source, round state, subject kind and tier.

## 5. Restore verification

| Check | Result |
|---|---|
| Restored copy | `dev-restored-2026-12-09T17-15-08-282Z.db` |
| Restored from | the backup above |
| Migration count | 10 |
| Messages | 1017 |
| Tasks | 0 |
| Task events | 0 |
| Role permissions | 39 |
| Registered projects | 3 |
| Coordination tables | none |
| `PRAGMA integrity_check` | `ok` |

The restore is a byte copy of the backup, not a down migration. It returns the pre-P0.1 schema and data. Any
messages written after the backup would be lost; that window is the announced data-loss window.

## 6. Recovery procedure if deployment fails

1. Stop the server.
2. Restore the verified backup to the database path.
3. Redeploy the previous code.
4. Verify migration count 10, no coordination tables, `integrity_check = ok`, and the pre-P0.1 counts.
5. Investigate on a copy; do not hand-edit the live schema.

Code-only rollback is not the clean path: additive tables can be ignored, but the `system` role remains
visible. The approved clean rollback is restore.

## 7. Evidence file

The machine-readable evidence is
`E:\AppData\Local\Temp\opencode\p0-1-evidence\p0-1-migration-evidence.json`, generated
`2026-12-09T17:15:08.376Z`. It records the same values above.

## 8. Limitations

- The live canonical database was not migrated. This is deliberate: P0.1 is not authorized for deployment.
- The backup is local evidence; it is not copied into the repository.
- The restore does not test a failed migration mid-apply; the approved recovery is restore, and the copy
  migration applied cleanly.
- The migration adds two role rows, so `role_permissions` is the only existing-table count that changes.

Version 2 re-ran `server/test/migration-0010.test.ts` at 2026-12-09T17:30:42Z: 2/2 passed. The migration SQL,
journal, snapshot and schema are unchanged from version 1; the repository and tests changed.

## 9. Change history

- 2026-12-10: Initial migration evidence. Backup, copy migration, schema checks, restore and canonical-database
  non-modification recorded.
- 2026-12-10: Version 2. Re-verified the unchanged 0010 migration after the review corrections.
