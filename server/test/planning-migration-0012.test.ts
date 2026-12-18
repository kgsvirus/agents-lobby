// Migration 0012 (planning foundation): tables, constraints, trigger, counters,
// the pre-upgrade permission snapshot and the plan seats. Fresh install and an
// upgrade from the 12-migration (0000..0011) schema are both rehearsed on
// disposable temp databases.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { seedTaskDefaults } from '../src/modules/tasks/infrastructure/seed.js';
import { tempDir } from './helpers.js';

interface ColumnInfo {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

const tableNames = (db: Database.Database, type: 'table' | 'trigger' | 'index'): string[] =>
  (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%'")
      .all(type) as Array<{ name: string }>
  ).map((row) => row.name);

const columns = (db: Database.Database, table: string): ColumnInfo[] =>
  db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as ColumnInfo[];

const tableSql = (db: Database.Database, table: string): string =>
  (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as {
    sql: string;
  }).sql.replace(/\s+/g, ' ');

interface IndexInfo {
  name: string;
  unique: number;
}

function indexColumns(db: Database.Database, table: string): Array<{ unique: boolean; columns: string[] }> {
  return (db.prepare(`PRAGMA index_list(${JSON.stringify(table)})`).all() as IndexInfo[]).map((index) => ({
    unique: index.unique === 1,
    columns: (
      db.prepare(`PRAGMA index_info(${JSON.stringify(index.name)})`).all() as Array<{ name: string }>
    ).map((row) => row.name),
  }));
}

interface ForeignKeyInfo {
  table: string;
  from: string;
  to: string;
  on_delete: string;
}

function freshMigrated(): { db: Database.Database; dir: string } {
  const dir = tempDir();
  const handle = openDatabase(join(dir, 'fresh.db'));
  runMigrations(handle.db, migrationsFolder());
  return { db: handle.sqlite, dir };
}

/** The 41-pair matrix the pre-0012 code seeded (v6 defaults, no plan). */
const LEGACY_MATRIX: ReadonlyArray<readonly [string, string]> = [
  ...(['human', 'boss', 'coordinator', 'scrum-master'] as const).flatMap((role) =>
    ['read', 'create', 'update', 'assign', 'move', 'comment'].map(
      (capability) => [role, capability] as const,
    ),
  ),
  ...['read', 'create', 'update', 'comment'].map(
    (capability) => ['product-architect', capability] as const,
  ),
  ...['read', 'update', 'move', 'comment'].map((capability) => ['developer', capability] as const),
  ...['read', 'update', 'move', 'comment'].map((capability) => ['qa-reviewer', capability] as const),
  ...['read', 'move', 'comment'].map((capability) => ['devops-maintainer', capability] as const),
  ...['read', 'comment'].map((capability) => ['system', capability] as const),
];

/** A migrations folder holding only 0000..0011, to build a real pre-0012 database. */
function preUpgradeMigrationsFolder(dir: string): string {
  const source = migrationsFolder();
  const target = join(dir, 'migrations-0011');
  mkdirSync(join(target, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
    version: string;
    dialect: string;
    entries: Array<{ idx: number; tag: string; when: number; version: string; breakpoints: boolean }>;
  };
  const entries = journal.entries.filter((entry) => entry.idx <= 11);
  for (const entry of entries) {
    copyFileSync(join(source, `${entry.tag}.sql`), join(target, `${entry.tag}.sql`));
  }
  writeFileSync(join(target, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }));
  return target;
}

describe('migration 0012 - planning foundation', () => {
  it('creates the tables with the specified columns', () => {
    const { db } = freshMigrated();
    expect(tableNames(db, 'table')).toEqual(
      expect.arrayContaining(['project_counters', 'backlog_items', 'role_seat_overrides']),
    );

    expect(columns(db, 'project_counters').map((c) => [c.name, c.type, c.notnull, c.pk])).toEqual([
      ['project_id', 'INTEGER', 1, 1],
      ['next_item_number', 'INTEGER', 1, 0],
      ['next_sprint_number', 'INTEGER', 1, 0],
    ]);

    expect(columns(db, 'backlog_items').map((c) => [c.name, c.type, c.notnull, c.pk])).toEqual([
      ['id', 'INTEGER', 1, 1],
      ['project_id', 'INTEGER', 1, 0],
      ['number', 'INTEGER', 1, 0],
      ['position', 'INTEGER', 1, 0],
      ['title', 'TEXT', 1, 0],
      ['description', 'TEXT', 0, 0],
      ['acceptance_criteria', 'TEXT', 0, 0],
      ['type', 'TEXT', 1, 0],
      ['estimate', 'INTEGER', 0, 0],
      ['status', 'TEXT', 1, 0],
      ['done_override_actor', 'TEXT', 0, 0],
      ['done_override_reason', 'TEXT', 0, 0],
      ['done_override_at', 'TEXT', 0, 0],
      ['created_by', 'TEXT', 1, 0],
      ['created_at', 'TEXT', 1, 0],
      ['updated_at', 'TEXT', 1, 0],
      ['dropped_at', 'TEXT', 0, 0],
      ['dropped_reason', 'TEXT', 0, 0],
    ]);

    expect(columns(db, 'role_seat_overrides').map((c) => [c.name, c.type, c.notnull, c.pk])).toEqual([
      ['role', 'TEXT', 1, 1],
      ['capability', 'TEXT', 1, 2],
      ['granted', 'INTEGER', 1, 0],
      ['changed_by', 'TEXT', 1, 0],
      ['changed_at', 'TEXT', 1, 0],
    ]);
    db.close();
  });

  it('enforces the foreign keys, unique orders and CHECKs', () => {
    const { db } = freshMigrated();
    db.prepare("INSERT INTO registered_projects (id, name, path, created_at, created_by) VALUES (1, 'P', '/p', 't', 'human')").run();

    const counterFks = db.prepare('PRAGMA foreign_key_list(project_counters)').all() as ForeignKeyInfo[];
    expect(counterFks).toEqual([
      expect.objectContaining({ table: 'registered_projects', from: 'project_id', to: 'id', on_delete: 'CASCADE' }),
    ]);
    const itemFks = db.prepare('PRAGMA foreign_key_list(backlog_items)').all() as ForeignKeyInfo[];
    expect(itemFks).toEqual([
      expect.objectContaining({ table: 'registered_projects', from: 'project_id', to: 'id', on_delete: 'RESTRICT' }),
    ]);

    const uniqueOrders = indexColumns(db, 'backlog_items').filter((index) => index.unique);
    expect(uniqueOrders).toEqual(
      expect.arrayContaining([
        { unique: true, columns: ['project_id', 'number'] },
        { unique: true, columns: ['project_id', 'position'] },
      ]),
    );

    const insert = db.prepare(
      `INSERT INTO backlog_items
        (project_id, number, position, title, acceptance_criteria, type, estimate, status, created_by, created_at, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, 'human', 't', 't')`,
    );
    expect(() => insert.run(1, 1, 'ok', null, 'feature', null, 'open')).not.toThrow();
    expect(() => insert.run(2, 2, 'bad type', null, 'epic', null, 'open')).toThrow();
    expect(() => insert.run(3, 3, 'bad status', null, 'feature', null, 'started')).toThrow();
    expect(() => insert.run(4, 4, 'estimate zero', null, 'feature', 0, 'open')).toThrow();
    expect(() => insert.run(5, 5, 'estimate fourteen', null, 'feature', 14, 'open')).toThrow();
    expect(() => insert.run(6, 6, 'ready no AC', null, 'feature', null, 'ready')).toThrow();
    expect(() => insert.run(7, 7, 'ready empty AC', '   ', 'feature', null, 'ready')).toThrow();
    expect(() => insert.run(8, 8, 'ready with AC', 'It works', 'feature', null, 'ready')).not.toThrow();
    expect(() => insert.run(9, 1, 'duplicate number', null, 'feature', null, 'open')).toThrow();
    expect(() => insert.run(10, 1, 'duplicate position', null, 'feature', null, 'open')).toThrow();
    // The override trio is all-or-none.
    expect(() =>
      db
        .prepare(
          `INSERT INTO backlog_items
            (project_id, number, position, title, type, status, done_override_actor, created_by, created_at, updated_at)
           VALUES (1, 11, 11, 'partial override', 'feature', 'open', 'human', 'human', 't', 't')`,
        )
        .run(),
    ).toThrow();
    expect(() =>
      db
        .prepare(
          `INSERT INTO backlog_items
            (project_id, number, position, title, type, status, done_override_actor, done_override_reason, done_override_at, created_by, created_at, updated_at)
           VALUES (1, 12, 12, 'full override', 'feature', 'done', 'human', 'hotfix', 't', 'human', 't', 't')`,
        )
        .run(),
    ).not.toThrow();

    expect(() =>
      db.prepare('INSERT INTO project_counters (project_id, next_item_number, next_sprint_number) VALUES (1, 0, 1)').run(),
    ).toThrow();
    expect(() =>
      db.prepare('INSERT INTO project_counters (project_id, next_item_number, next_sprint_number) VALUES (1, 1, 0)').run(),
    ).toThrow();
    db.close();
  });

  it('protects done and dropped backlog history (t15_backlog_history)', () => {
    const { db } = freshMigrated();
    expect(tableNames(db, 'trigger')).toContain('t15_backlog_history');
    db.prepare("INSERT INTO registered_projects (id, name, path, created_at, created_by) VALUES (1, 'P', '/p', 't', 'human')").run();
    const insert = db.prepare(
      `INSERT INTO backlog_items (project_id, number, position, title, type, status, created_by, created_at, updated_at)
       VALUES (1, ?, ?, ?, 'feature', ?, 'human', 't', 't')`,
    );
    insert.run(1, 1, 'open', 'open');
    insert.run(2, 2, 'done', 'done');
    insert.run(3, 3, 'dropped', 'dropped');
    expect(() => db.prepare('DELETE FROM backlog_items WHERE id = 1').run()).not.toThrow();
    expect(() => db.prepare('DELETE FROM backlog_items WHERE id = 2').run()).toThrow();
    expect(() => db.prepare('DELETE FROM backlog_items WHERE id = 3').run()).toThrow();
    db.close();
  });

  it('creates a counter row for every project already registered', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'upgrade.db'));
    runMigrations(handle.db, preUpgradeMigrationsFolder(dir));
    handle.sqlite
      .prepare("INSERT INTO registered_projects (id, name, path, created_at, created_by) VALUES (7, 'P', '/p', 't', 'human')")
      .run();
    runMigrations(handle.db, migrationsFolder());
    expect(handle.sqlite.prepare('SELECT project_id, next_item_number, next_sprint_number FROM project_counters').all()).toEqual([
      { project_id: 7, next_item_number: 1, next_sprint_number: 1 },
    ]);
    handle.sqlite.close();
  });

  it('is a no-op when applied a second time', () => {
    const { db, dir } = freshMigrated();
    const before = {
      tables: tableNames(db, 'table'),
      triggers: tableNames(db, 'trigger'),
      applied: (db.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get() as { n: number }).n,
    };
    runMigrations(openDatabase(join(dir, 'fresh.db')).db, migrationsFolder());
    expect(tableNames(db, 'table')).toEqual(before.tables);
    expect(tableNames(db, 'trigger')).toEqual(before.triggers);
    expect((db.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get() as { n: number }).n).toBe(
      before.applied,
    );
    db.close();
  });

  it('inserts the plan seats unconditionally in 0012', () => {
    const { db } = freshMigrated();
    // Migration only (no seed): system read/comment from 0010 plus the three
    // plan seats. This is also what the seed sees on a fresh database.
    const rows = db
      .prepare("SELECT role FROM role_permissions WHERE capability = 'plan' ORDER BY role")
      .all() as Array<{ role: string }>;
    expect(rows.map((row) => row.role)).toEqual(['boss', 'human', 'scrum-master']);
    // 0010 system (2) + 0012 plan (3) + 0015 approve (3), of which D47 (0025)
    // removes qa-reviewer's again.
    expect(db.prepare('SELECT COUNT(*) AS n FROM role_permissions').get()).toEqual({ n: 7 });
    db.close();
  });

  it('writes no overrides when the human row is absent (fresh path)', () => {
    const dir = tempDir();
    const partial = preUpgradeMigrationsFolder(dir);
    const handle = openDatabase(join(dir, 'fresh.db'));
    runMigrations(handle.db, partial);
    // Only the system seats exist (0010's insert); no human row.
    handle.sqlite.exec("DELETE FROM role_permissions");
    runMigrations(handle.db, migrationsFolder());
    expect(handle.sqlite.prepare('SELECT COUNT(*) AS n FROM role_seat_overrides').get()).toEqual({ n: 1 }); // D47's policy override (0025)
    handle.sqlite.close();
  });

  it('upgrades an untouched default installation without overrides', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'upgrade.db'));
    runMigrations(handle.db, preUpgradeMigrationsFolder(dir));
    for (const [role, capability] of LEGACY_MATRIX) {
      handle.sqlite
        .prepare('INSERT OR IGNORE INTO role_permissions (role, capability) VALUES (?, ?)')
        .run(role, capability);
    }
    runMigrations(handle.db, migrationsFolder());
    seedTaskDefaults(handle.sqlite);
    // D47 (0025) records one policy override in every database: qa-reviewer
    // loses approve and the seed must never restore it.
    expect(handle.sqlite.prepare('SELECT COUNT(*) AS n FROM role_seat_overrides').get()).toEqual({ n: 1 });
    // 41 legacy pairs + plan (3) + approve (2 under D47) + claim (1 for developer) + senior-developer (5); the seed re-applies overrides idempotently.
    expect(handle.sqlite.prepare('SELECT COUNT(*) AS n FROM role_permissions').get()).toEqual({ n: 52 });
    handle.sqlite.close();
  });

  it('snapshots a customised pre-upgrade matrix into overrides and preserves it', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'custom.db'));
    runMigrations(handle.db, preUpgradeMigrationsFolder(dir));
    for (const [role, capability] of LEGACY_MATRIX) {
      handle.sqlite
        .prepare('INSERT OR IGNORE INTO role_permissions (role, capability) VALUES (?, ?)')
        .run(role, capability);
    }
    // Operator removed two defaults and added one non-default pair.
    handle.sqlite.prepare("DELETE FROM role_permissions WHERE role = 'developer' AND capability = 'move'").run();
    handle.sqlite.prepare("DELETE FROM role_permissions WHERE role = 'qa-reviewer' AND capability = 'read'").run();
    handle.sqlite.prepare("INSERT INTO role_permissions (role, capability) VALUES ('designer', 'read')").run();

    runMigrations(handle.db, migrationsFolder());
    seedTaskDefaults(handle.sqlite);

    const overrides = handle.sqlite
      .prepare('SELECT role, capability, granted, changed_by FROM role_seat_overrides ORDER BY role, capability')
      .all();
    expect(overrides).toEqual([
      { role: 'designer', capability: 'read', granted: 1, changed_by: 'migration:0012' },
      { role: 'developer', capability: 'move', granted: 0, changed_by: 'migration:0012' },
      { role: 'qa-reviewer', capability: 'approve', granted: 0, changed_by: 'migration:0025' },
      { role: 'qa-reviewer', capability: 'read', granted: 0, changed_by: 'migration:0012' },
    ]);

    const pair = (role: string, capability: string): number =>
      (
        handle.sqlite
          .prepare('SELECT COUNT(*) AS n FROM role_permissions WHERE role = ? AND capability = ?')
          .get(role, capability) as { n: number }
      ).n;
    expect(pair('developer', 'move')).toBe(0);
    expect(pair('qa-reviewer', 'read')).toBe(0);
    expect(pair('qa-reviewer', 'approve')).toBe(0);
    expect(pair('designer', 'read')).toBe(1);
    expect(pair('developer', 'read')).toBe(1);
    expect(pair('scrum-master', 'plan')).toBe(1);
    // The seed did not restore a removed pair (human row exists).
    expect(pair('developer', 'move')).toBe(0);
    handle.sqlite.close();
  });

  it('never snapshots the immutable human or system roles', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'custom.db'));
    runMigrations(handle.db, preUpgradeMigrationsFolder(dir));
    for (const [role, capability] of LEGACY_MATRIX) {
      handle.sqlite
        .prepare('INSERT OR IGNORE INTO role_permissions (role, capability) VALUES (?, ?)')
        .run(role, capability);
    }
    handle.sqlite.prepare("DELETE FROM role_permissions WHERE role = 'system' AND capability = 'comment'").run();
    runMigrations(handle.db, migrationsFolder());
    const roles = (
      handle.sqlite.prepare('SELECT DISTINCT role FROM role_seat_overrides').all() as Array<{ role: string }>
    ).map((row) => row.role);
    expect(roles).not.toContain('human');
    expect(roles).not.toContain('system');
    handle.sqlite.close();
  });

  it('runs the whole fresh chain with an empty foreign_key_check and integrity ok', () => {
    const { db } = freshMigrated();
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(tableSql(db, 'backlog_items')).toContain("<> 'ready'");
    db.close();
  });
});
