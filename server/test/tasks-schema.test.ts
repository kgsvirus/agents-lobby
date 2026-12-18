import { describe, expect, it } from 'vitest';
import { openDatabase, runMigrations, migrationsFolder } from '../src/infrastructure/database/client.js';
import { seedTaskDefaults } from '../src/modules/tasks/infrastructure/seed.js';
import { join } from 'node:path';
import { tempDir } from './helpers.js';

describe('task schema and seeds', () => {
  it('creates the task tables and seeds tags and roles once', () => {
    // openDatabase returns { sqlite, db }; pass db to runMigrations, keep sqlite for SQL.
    const { sqlite, db } = openDatabase(join(tempDir(), 't.db'));
    runMigrations(db, migrationsFolder());
    seedTaskDefaults(sqlite);
    seedTaskDefaults(sqlite); // second run must not duplicate

    const tags = sqlite.prepare('SELECT name FROM tags ORDER BY name').all() as { name: string }[];
    expect(tags.map((t) => t.name)).toEqual(['api', 'docs', 'infra', 'qa', 'spec', 'ui']);

    const count = sqlite.prepare('SELECT COUNT(*) AS n FROM role_permissions').get() as { n: number };
    expect(count.n).toBe(8 + 8 + 6 + 7 + 4 + 5 + 5 + 4 + 3 + 2);
    const system = sqlite
      .prepare("SELECT capability FROM role_permissions WHERE role = 'system' ORDER BY capability")
      .all() as Array<{ capability: string }>;
    expect(system.map((r) => r.capability)).toEqual(['comment', 'read']);
  });

  it('applies role_seat_overrides instead of a human-row sentinel', () => {
    const { sqlite, db } = openDatabase(join(tempDir(), 't2.db'));
    runMigrations(db, migrationsFolder());
    seedTaskDefaults(sqlite);

    // Direct SQL deletion is not an operator decision; the next seed restores it.
    sqlite.prepare("DELETE FROM role_permissions WHERE role = 'boss'").run();
    seedTaskDefaults(sqlite);
    const boss = () =>
      (
        sqlite
          .prepare("SELECT capability FROM role_permissions WHERE role = 'boss' ORDER BY rowid")
          .all() as Array<{ capability: string }>
      ).map((row) => row.capability);
    expect(boss()).toEqual([
      'read',
      'create',
      'update',
      'assign',
      'move',
      'comment',
      'plan',
      'approve',
    ]);

    // A granted=0 override is the operator decision: it survives every seed.
    sqlite
      .prepare(
        "INSERT INTO role_seat_overrides (role, capability, granted, changed_by, changed_at) VALUES ('boss','plan',0,'human','t')",
      )
      .run();
    seedTaskDefaults(sqlite);
    expect(boss()).not.toContain('plan');
    seedTaskDefaults(sqlite);
    expect(boss()).not.toContain('plan');

    // A granted=1 override adds a pair the matrix does not contain.
    sqlite
      .prepare(
        "INSERT INTO role_seat_overrides (role, capability, granted, changed_by, changed_at) VALUES ('designer','read',1,'human','t')",
      )
      .run();
    seedTaskDefaults(sqlite);
    const designer = sqlite
      .prepare("SELECT capability FROM role_permissions WHERE role = 'designer'")
      .all() as Array<{ capability: string }>;
    expect(designer.map((row) => row.capability)).toEqual(['read']);
  });
});
