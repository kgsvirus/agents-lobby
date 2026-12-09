import Database from 'better-sqlite3';
import { CAPABILITIES, type Capability } from '../domain/capabilities.js';

const roles: Record<string, readonly Capability[]> = {
  human: CAPABILITIES,
  boss: CAPABILITIES,
  coordinator: CAPABILITIES,
  'scrum-master': CAPABILITIES,
  'product-architect': ['read', 'create', 'update', 'comment'],
  developer: ['read', 'update', 'move', 'comment'],
  'qa-reviewer': ['read', 'update', 'move', 'comment'],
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

    // `human` is immutable, so its absence means the matrix was never seeded.
    // The coordination migration inserts `system` before this seed runs; an
    // empty-table check would skip every other role on a fresh database.
    const hasHuman = sqlite
      .prepare("SELECT 1 AS present FROM role_permissions WHERE role = 'human' LIMIT 1")
      .get() as { present: number } | undefined;
    if (hasHuman === undefined) {
      const insertPermission = sqlite.prepare(
        'INSERT OR IGNORE INTO role_permissions (role, capability) VALUES (?, ?)',
      );
      for (const [role, capabilities] of Object.entries(roles)) {
        for (const capability of capabilities) insertPermission.run(role, capability);
      }
    }
  })();
}
