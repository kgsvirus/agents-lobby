-- D47 (2026-12-19, supersedes OD-2): For approval is owned by the human with
-- Boss as delegate; the qa-reviewer role loses `approve`. Revoke the seat this
-- migration was generated for (custom/DML migration) and record the decision
-- the way the settings PUT path does (task-repository.setRoleCapabilities:
-- granted = 0 upsert), so the per-row INSERT OR IGNORE seed never restores it.
DELETE FROM role_permissions WHERE role = 'qa-reviewer' AND capability = 'approve';
--> statement-breakpoint
INSERT INTO role_seat_overrides (role, capability, granted, changed_by, changed_at)
VALUES ('qa-reviewer', 'approve', 0, 'migration:0025', strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT (role, capability) DO UPDATE SET
  granted = excluded.granted,
  changed_by = excluded.changed_by,
  changed_at = excluded.changed_at;
