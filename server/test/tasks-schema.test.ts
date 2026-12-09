import { describe, expect, it } from 'vitest';
import { openDatabase, runMigrations, migrationsFolder } from '../src/infrastructure/database/client.js';
import { seedTaskDefaults } from '../src/modules/tasks/infrastructure/seed.js';
import { join } from 'node:path';
import { tempDir } from './helpers.js';

describe('task schema and seeds', () => {
  it('creates the five tables and seeds tags and roles once', () => {
    // openDatabase returns { sqlite, db }; pass db to runMigrations, keep sqlite for SQL.
    const { sqlite, db } = openDatabase(join(tempDir(), 't.db'));
    runMigrations(db, migrationsFolder());
    seedTaskDefaults(sqlite);
    seedTaskDefaults(sqlite); // second run must not duplicate

    const tags = sqlite.prepare('SELECT name FROM tags ORDER BY name').all() as { name: string }[];
    expect(tags.map((t) => t.name)).toEqual(['api', 'docs', 'infra', 'qa', 'spec', 'ui']);

    const count = sqlite.prepare('SELECT COUNT(*) AS n FROM role_permissions').get() as { n: number };
    expect(count.n).toBe(6 + 6 + 6 + 6 + 4 + 4 + 4 + 3 + 2);
    const system = sqlite
      .prepare("SELECT capability FROM role_permissions WHERE role = 'system' ORDER BY capability")
      .all() as Array<{ capability: string }>;
    expect(system.map((r) => r.capability)).toEqual(['comment', 'read']);
  });

  it('does not re-seed a role the human has emptied', () => {
    const { sqlite, db } = openDatabase(join(tempDir(), 't2.db'));
    runMigrations(db, migrationsFolder());
    seedTaskDefaults(sqlite);
    sqlite.prepare("DELETE FROM role_permissions WHERE role = 'boss'").run();
    seedTaskDefaults(sqlite);
    const rows = sqlite.prepare("SELECT capability FROM role_permissions WHERE role = 'boss'").all();
    expect(rows).toEqual([]);
  });
});
