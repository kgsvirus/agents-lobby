import Database from 'better-sqlite3';
import type { Capability } from '../domain/capabilities.js';

// Explicit per role, NOT "CAPABILITIES everywhere": 0012 adds `plan` only to
// human, boss and scrum-master, and the coordinator seat stays as it was.
const CORE_CAPABILITIES: readonly Capability[] = [
  'read',
  'create',
  'update',
  'assign',
  'move',
  'comment',
];

const PLANNING_CAPABILITIES: readonly Capability[] = [...CORE_CAPABILITIES, 'plan'];
// 0015 adds `approve` for human, boss and qa-reviewer only; the scrum-master
// keeps plan but does NOT approve.
const APPROVAL_CAPABILITIES: readonly Capability[] = [...PLANNING_CAPABILITIES, 'approve'];

const roles: Record<string, readonly Capability[]> = {
  human: APPROVAL_CAPABILITIES,
  boss: APPROVAL_CAPABILITIES,
  coordinator: CORE_CAPABILITIES,
  'scrum-master': PLANNING_CAPABILITIES,
  'product-architect': ['read', 'create', 'update', 'comment'],
  'senior-developer': ['read', 'update', 'move', 'comment', 'claim'],
  developer: ['read', 'update', 'move', 'comment', 'claim'],
  'qa-reviewer': ['read', 'update', 'move', 'comment', 'approve'],
  'devops-maintainer': ['read', 'move', 'comment'],
  system: ['read', 'comment'],
};

const tags = ['spec', 'ui', 'api', 'docs', 'qa', 'infra'];

export function seedTaskDefaults(sqlite: Database.Database): void {
  sqlite.transaction(() => {
    if ((sqlite.prepare('SELECT COUNT(*) AS count FROM tags').get() as { count: number }).count === 0) {
      const insertTag = sqlite.prepare('INSERT OR IGNORE INTO tags (name) VALUES (?)');
      for (const tag of tags) insertTag.run(tag);
    }

    // Per-row idempotent seed. The human row is no longer a "was this seeded"
    // sentinel: 0012 inserts plan seats before the first seed runs, so the gate
    // would be true on a fresh database. Operator decisions live in
    // role_seat_overrides and are applied after the defaults.
    const insertPermission = sqlite.prepare(
      'INSERT OR IGNORE INTO role_permissions (role, capability) VALUES (?, ?)',
    );
    for (const [role, capabilities] of Object.entries(roles)) {
      for (const capability of capabilities) insertPermission.run(role, capability);
    }

    const deletePermission = sqlite.prepare(
      'DELETE FROM role_permissions WHERE role = ? AND capability = ?',
    );
    const overrides = sqlite
      .prepare('SELECT role, capability, granted FROM role_seat_overrides ORDER BY rowid')
      .all() as Array<{ role: string; capability: string; granted: number }>;
    for (const override of overrides) {
      if (override.granted === 0) {
        deletePermission.run(override.role, override.capability);
      } else {
        insertPermission.run(override.role, override.capability);
      }
    }
  })();
}
