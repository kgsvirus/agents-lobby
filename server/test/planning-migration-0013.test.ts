// Migration 0013 (sprints): tables, CHECKs, foreign keys, unique/partial
// indexes and the five structural triggers. Fresh install, an upgrade from the
// 12-migration baseline (0000..0011) and an upgrade from the Stage 1
// 13-migration state (0000..0012) are rehearsed on disposable temp databases.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { tempDir } from './helpers.js';

interface ColumnInfo {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

interface IndexInfo {
  name: string;
  unique: number;
}

interface ForeignKeyInfo {
  table: string;
  from: string;
  to: string;
  on_delete: string;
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
  (
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as {
      sql: string;
    }
  ).sql.replace(/\s+/g, ' ');

const triggerSql = (db: Database.Database, name: string): string =>
  (
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(name) as {
      sql: string;
    }
  ).sql.replace(/\s+/g, ' ');

function indexColumns(db: Database.Database, table: string): Array<{ name: string; unique: boolean; columns: string[] }> {
  return (db.prepare(`PRAGMA index_list(${JSON.stringify(table)})`).all() as IndexInfo[]).map((index) => ({
    name: index.name,
    unique: index.unique === 1,
    columns: (
      db.prepare(`PRAGMA index_info(${JSON.stringify(index.name)})`).all() as Array<{ name: string }>
    ).map((row) => row.name),
  }));
}

function freshMigrated(): { db: Database.Database; dir: string } {
  const dir = tempDir();
  const handle = openDatabase(join(dir, 'fresh.db'));
  runMigrations(handle.db, migrationsFolder());
  return { db: handle.sqlite, dir };
}

/** A migrations folder holding only 0000..N, to build a real pre-0013 database. */
function migrationsThrough(dir: string, maxIdx: number): string {
  const source = migrationsFolder();
  const target = join(dir, `migrations-${maxIdx}`);
  mkdirSync(join(target, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as {
    version: string;
    dialect: string;
    entries: Array<{ idx: number; tag: string; when: number; version: string; breakpoints: boolean }>;
  };
  const entries = journal.entries.filter((entry) => entry.idx <= maxIdx);
  for (const entry of entries) {
    copyFileSync(join(source, `${entry.tag}.sql`), join(target, `${entry.tag}.sql`));
  }
  writeFileSync(join(target, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }));
  return target;
}

function seedProject(db: Database.Database, id = 1, name = 'P', withCounters = true): void {
  db.prepare(
    "INSERT INTO registered_projects (id, name, path, created_at, created_by) VALUES (?, ?, ?, 't', 'human')",
  ).run(id, name, `/${name}`);
  if (withCounters) {
    db.prepare(
      'INSERT OR IGNORE INTO project_counters (project_id, next_item_number, next_sprint_number) VALUES (?, 1, 1)',
    ).run(id);
  }
}

const insertSprint = (db: Database.Database) =>
  db.prepare(
    `INSERT INTO sprints (project_id, number, name, status, created_by, created_at, updated_at)
     VALUES (1, ?, ?, ?, 'human', 't', 't')`,
  );

describe('migration 0013 - sprints', () => {
  it('creates the two tables with the specified columns', () => {
    const { db } = freshMigrated();
    expect(tableNames(db, 'table')).toEqual(expect.arrayContaining(['sprints', 'sprint_items']));

    expect(columns(db, 'sprints').map((c) => [c.name, c.type, c.notnull, c.pk])).toEqual([
      ['id', 'INTEGER', 1, 1],
      ['project_id', 'INTEGER', 1, 0],
      ['number', 'INTEGER', 1, 0],
      ['name', 'TEXT', 1, 0],
      ['goal', 'TEXT', 0, 0],
      ['start_date', 'TEXT', 0, 0],
      ['end_date', 'TEXT', 0, 0],
      ['status', 'TEXT', 1, 0],
      ['started_at', 'TEXT', 0, 0],
      ['ended_at', 'TEXT', 0, 0],
      ['carryover_to_sprint_id', 'INTEGER', 0, 0],
      ['created_by', 'TEXT', 1, 0],
      ['created_at', 'TEXT', 1, 0],
      ['updated_at', 'TEXT', 1, 0],
    ]);

    expect(columns(db, 'sprint_items').map((c) => [c.name, c.type, c.notnull, c.pk])).toEqual([
      ['id', 'INTEGER', 1, 1],
      ['sprint_id', 'INTEGER', 1, 0],
      ['backlog_item_id', 'INTEGER', 1, 0],
      ['added_at', 'TEXT', 1, 0],
      ['added_by', 'TEXT', 1, 0],
      ['removed_at', 'TEXT', 0, 0],
      ['removed_by', 'TEXT', 0, 0],
      ['removed_reason', 'TEXT', 0, 0],
      ['outcome', 'TEXT', 0, 0],
      ['outcome_at', 'TEXT', 0, 0],
    ]);
    db.close();
  });

  it('declares the foreign keys and the unique + partial unique indexes', () => {
    const { db } = freshMigrated();
    seedProject(db);

    const sprintFks = db.prepare('PRAGMA foreign_key_list(sprints)').all() as ForeignKeyInfo[];
    expect(sprintFks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ table: 'registered_projects', from: 'project_id', to: 'id', on_delete: 'RESTRICT' }),
        expect.objectContaining({ table: 'sprints', from: 'carryover_to_sprint_id', to: 'id', on_delete: 'RESTRICT' }),
      ]),
    );
    const itemFks = db.prepare('PRAGMA foreign_key_list(sprint_items)').all() as ForeignKeyInfo[];
    expect(itemFks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ table: 'sprints', from: 'sprint_id', to: 'id', on_delete: 'RESTRICT' }),
        expect.objectContaining({ table: 'backlog_items', from: 'backlog_item_id', to: 'id', on_delete: 'RESTRICT' }),
      ]),
    );

    const sprintIndexes = indexColumns(db, 'sprints');
    const byNumber = sprintIndexes.find((index) => index.columns.join(',') === 'project_id,number');
    expect(byNumber?.unique).toBe(true);
    const active = sprintIndexes.find((index) => index.columns.join(',') === 'project_id');
    expect(active?.unique).toBe(true);
    expect(
      (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_sprints_project_active'").get() as { sql: string }).sql,
    ).toMatch(/WHERE\s+.*status.*=\s*'active'/i);

    const itemIndexes = indexColumns(db, 'sprint_items');
    const openItem = itemIndexes.find((index) => index.columns.join(',') === 'backlog_item_id');
    expect(openItem?.unique).toBe(true);
    expect(
      (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_sprint_items_open_item'").get() as { sql: string }).sql,
    ).toMatch(/WHERE\s+.*removed_at.*IS\s+NULL/i);
    db.close();
  });

  it('enforces the sprint status, date and foreign-key CHECKs', () => {
    const { db } = freshMigrated();
    seedProject(db);
    const insert = db.prepare(
      `INSERT INTO sprints (project_id, number, name, goal, start_date, end_date, status, created_by, created_at, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?, 'human', 't', 't')`,
    );
    expect(() => insert.run(1, 'ok', 'goal', '2026-01-01', '2026-01-14', 'planned')).not.toThrow();
    expect(() => insert.run(2, 'equal dates', null, '2026-01-01', '2026-01-01', 'planned')).not.toThrow();
    expect(() => insert.run(3, 'start only', null, '2026-01-01', null, 'planned')).toThrow();
    expect(() => insert.run(4, 'end only', null, null, '2026-01-01', 'planned')).toThrow();
    expect(() => insert.run(5, 'end before start', null, '2026-01-14', '2026-01-01', 'planned')).toThrow();
    expect(() => insert.run(6, 'malformed month', null, '2026-1-01', '2026-01-14', 'planned')).toThrow();
    expect(() => insert.run(7, 'impossible day', null, '2026-02-30', '2026-03-01', 'planned')).toThrow();
    expect(() => insert.run(8, 'bad status', null, null, null, 'started')).toThrow();
    expect(() => insert.run(1, 'duplicate number', null, null, null, 'planned')).toThrow();
    // A second sprint in the same project may not become active.
    insert.run(10, 'first active', null, null, null, 'planned');
    db.prepare("UPDATE sprints SET status = 'active' WHERE number = 10").run();
    insert.run(11, 'second active', null, null, null, 'planned');
    expect(() => db.prepare("UPDATE sprints SET status = 'active' WHERE number = 11").run()).toThrow();
    // A different project may hold its own active sprint.
    seedProject(db, 2, 'Q');
    expect(() =>
      db
        .prepare(
          "INSERT INTO sprints (project_id, number, name, status, created_by, created_at, updated_at) VALUES (2, 1, 'Q active', 'active', 'human', 't', 't')",
        )
        .run(),
    ).not.toThrow();
    // carryover target must exist.
    expect(() =>
      db
        .prepare(
          "INSERT INTO sprints (project_id, number, name, status, carryover_to_sprint_id, created_by, created_at, updated_at) VALUES (1, 12, 'bad target', 'planned', 999, 'human', 't', 't')",
        )
        .run(),
    ).toThrow();
    db.close();
  });

  it('enforces the sprint_items checks and the one-open-membership rule', () => {
    const { db } = freshMigrated();
    seedProject(db);
    db.prepare(
      "INSERT INTO backlog_items (project_id, number, position, title, type, status, created_by, created_at, updated_at) VALUES (1, 1, 1, 'item', 'feature', 'open', 'human', 't', 't')",
    ).run();
    db.prepare(
      "INSERT INTO sprints (id, project_id, number, name, status, created_by, created_at, updated_at) VALUES (1, 1, 1, 'S', 'planned', 'human', 't', 't')",
    ).run();

    const open = db.prepare(
      "INSERT INTO sprint_items (sprint_id, backlog_item_id, added_at, added_by) VALUES (1, 1, 't', 'human')",
    );
    expect(() => open.run()).not.toThrow();
    // A second open row for the same item is refused by the partial unique.
    expect(() => open.run()).toThrow();
    // A closed row for the same item is allowed.
    db.prepare(
      "INSERT INTO sprint_items (sprint_id, backlog_item_id, added_at, added_by, removed_at, removed_by, removed_reason, outcome, outcome_at) VALUES (1, 1, 't', 'human', 't', 'human', 'unscheduled', 'dropped', 't')",
    ).run();
    expect(
      (db.prepare('SELECT COUNT(*) AS n FROM sprint_items WHERE removed_at IS NULL').get() as { n: number }).n,
    ).toBe(1);

    const insertClosed = db.prepare(
      `INSERT INTO sprint_items
        (sprint_id, backlog_item_id, added_at, added_by, removed_at, removed_by, removed_reason, outcome, outcome_at)
       VALUES (1, 1, 't', 'human', ?, ?, ?, ?, ?)`,
    );
    // All-or-none: a removal stamp without an outcome is refused.
    expect(() => insertClosed.run('t', 'human', 'unscheduled', null, null)).toThrow();
    // An outcome without a removal block is refused.
    expect(() =>
      db
        .prepare(
          "INSERT INTO sprint_items (sprint_id, backlog_item_id, added_at, added_by, outcome) VALUES (1, 1, 't', 'human', 'dropped')",
        )
        .run(),
    ).toThrow();
    expect(() => insertClosed.run('t', 'human', 'nope', 'dropped', 't')).toThrow();
    expect(() => insertClosed.run('t', 'human', 'unscheduled', 'nope', 't')).toThrow();
    db.close();
  });

  it('creates the five triggers with the documented rules', () => {
    const { db } = freshMigrated();
    seedProject(db);
    const triggers = tableNames(db, 'trigger');
    expect(triggers).toEqual(
      expect.arrayContaining([
        'T1_sprints',
        'T2_sprint_items',
        'T3_sprint_items',
        'T9_sprints',
        'T10_closed_items',
      ]),
    );
    expect(triggerSql(db, 'T1_sprints')).toMatch(/BEFORE UPDATE ON sprints/i);
    expect(triggerSql(db, 'T1_sprints')).toMatch(/OLD\.status IN \('completed','cancelled'\)/i);
    expect(triggerSql(db, 'T2_sprint_items')).toMatch(/BEFORE UPDATE ON sprint_items/i);
    expect(triggerSql(db, 'T2_sprint_items')).toMatch(/NEW\.sprint_id/i);
    expect(triggerSql(db, 'T3_sprint_items')).toMatch(/BEFORE INSERT ON sprint_items/i);
    expect(triggerSql(db, 'T9_sprints')).toMatch(/BEFORE DELETE ON sprints/i);
    expect(triggerSql(db, 'T10_closed_items')).toMatch(/BEFORE DELETE ON sprint_items/i);
    expect(triggerSql(db, 'T10_closed_items')).toMatch(/OLD\.removed_at IS NOT NULL/i);
    db.close();
  });

  it('aborts direct-store updates, inserts and deletes that violate T1/T2/T3/T9/T10', () => {
    const { db } = freshMigrated();
    seedProject(db);
    db.prepare(
      "INSERT INTO backlog_items (project_id, number, position, title, type, status, created_by, created_at, updated_at) VALUES (1, 1, 1, 'item', 'feature', 'open', 'human', 't', 't')",
    ).run();
    db.prepare(
      "INSERT INTO sprints (id, project_id, number, name, status, created_by, created_at, updated_at) VALUES (1, 1, 1, 'planned', 'planned', 'human', 't', 't')",
    ).run();
    db.prepare(
      "INSERT INTO sprints (id, project_id, number, name, status, created_by, created_at, updated_at) VALUES (2, 1, 2, 'terminal', 'completed', 'human', 't', 't')",
    ).run();

    // T3: no membership may be inserted into a terminal sprint.
    expect(() =>
      db
        .prepare(
          "INSERT INTO sprint_items (sprint_id, backlog_item_id, added_at, added_by) VALUES (2, 1, 't', 'human')",
        )
        .run(),
    ).toThrow();

    // T1: a terminal sprint row cannot be updated.
    expect(() => db.prepare("UPDATE sprints SET name = 'renamed' WHERE id = 2").run()).toThrow();
    expect(() => db.prepare("UPDATE sprints SET name = 'renamed' WHERE id = 1").run()).not.toThrow();

    // T2: memberships of a terminal sprint are immutable, including re-parenting.
    db.prepare("INSERT INTO sprint_items (id, sprint_id, backlog_item_id, added_at, added_by) VALUES (1, 1, 1, 't', 'human')").run();
    db.prepare("UPDATE sprints SET status = 'completed' WHERE id = 1").run();
    expect(() => db.prepare('UPDATE sprint_items SET added_by = ? WHERE id = 1').run('boss')).toThrow();
    db.prepare("INSERT INTO sprints (id, project_id, number, name, status, created_by, created_at, updated_at) VALUES (3, 1, 3, 'other', 'planned', 'human', 't', 't')").run();
    db.prepare("INSERT INTO backlog_items (id, project_id, number, position, title, type, status, created_by, created_at, updated_at) VALUES (2, 1, 2, 2, 'item2', 'feature', 'open', 'human', 't', 't')").run();
    db.prepare("INSERT INTO sprint_items (id, sprint_id, backlog_item_id, added_at, added_by) VALUES (2, 3, 2, 't', 'human')").run();
    expect(() => db.prepare('UPDATE sprint_items SET sprint_id = 1 WHERE id = 2').run()).toThrow();

    // T9: a terminal sprint cannot be deleted; T10: a closed membership cannot be deleted.
    db.prepare("UPDATE sprint_items SET removed_at = 't', removed_by = 'human', removed_reason = 'unscheduled', outcome = 'dropped', outcome_at = 't' WHERE id = 2").run();
    expect(() => db.prepare('DELETE FROM sprint_items WHERE id = 2').run()).toThrow();
    // Deleting the open membership is allowed, but its terminal sprint is not.
    db.prepare('DELETE FROM sprint_items WHERE id = 1').run();
    expect(() => db.prepare('DELETE FROM sprints WHERE id = 1').run()).toThrow();
    // A planned sprint with no memberships is deletable.
    db.prepare("INSERT INTO sprints (id, project_id, number, name, status, created_by, created_at, updated_at) VALUES (4, 1, 4, 'planned-only', 'planned', 'human', 't', 't')").run();
    expect(() => db.prepare('DELETE FROM sprints WHERE id = 4').run()).not.toThrow();
    db.close();
  });

  it('upgrades from the 12-migration baseline (0000..0011)', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'upgrade.db'));
    runMigrations(handle.db, migrationsThrough(dir, 11));
    seedProject(handle.sqlite, 7, 'Legacy', false);
    runMigrations(handle.db, migrationsFolder());
    expect(tableNames(handle.sqlite, 'table')).toEqual(expect.arrayContaining(['sprints', 'sprint_items']));
    expect(
      handle.sqlite.prepare('SELECT project_id, next_sprint_number FROM project_counters').all(),
    ).toEqual([{ project_id: 7, next_sprint_number: 1 }]);
    handle.sqlite.close();
  });

  it('upgrades from the Stage 1 13-migration state (0000..0012) preserving its data', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'stage1.db'));
    runMigrations(handle.db, migrationsThrough(dir, 12));
    seedProject(handle.sqlite, 3, 'Stage1');
    handle.sqlite
      .prepare(
        "INSERT INTO backlog_items (project_id, number, position, title, type, status, created_by, created_at, updated_at) VALUES (3, 1, 1, 'kept', 'feature', 'open', 'human', 't', 't')",
      )
      .run();
    runMigrations(handle.db, migrationsFolder());
    expect(
      handle.sqlite.prepare('SELECT title, status FROM backlog_items WHERE id = 1').get(),
    ).toEqual({ title: 'kept', status: 'open' });
    expect(
      (handle.sqlite.prepare('SELECT COUNT(*) AS n FROM sprints').get() as { n: number }).n,
    ).toBe(0);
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

  it('preserves the role matrix and the overrides', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'perm.db'));
    runMigrations(handle.db, migrationsThrough(dir, 13));
    const before = {
      permissions: handle.sqlite
        .prepare('SELECT role, capability FROM role_permissions ORDER BY role, capability')
        .all(),
      overrides: handle.sqlite
        .prepare('SELECT role, capability, granted FROM role_seat_overrides ORDER BY role, capability')
        .all(),
    };
    runMigrations(handle.db, migrationsFolder());
    // 0015 adds the approve seats; D47 (0025) removes qa-reviewer's again and
    // records the policy override.
    const expectedPermissions = [
      ...before.permissions,
      { role: 'boss', capability: 'approve' },
      { role: 'human', capability: 'approve' },
    ].sort((a, b) =>
      a.role === b.role ? a.capability.localeCompare(b.capability) : a.role < b.role ? -1 : 1,
    );
    expect(
      handle.sqlite.prepare('SELECT role, capability FROM role_permissions ORDER BY role, capability').all(),
    ).toEqual(expectedPermissions);
    expect(
      handle.sqlite
        .prepare('SELECT role, capability, granted FROM role_seat_overrides ORDER BY role, capability')
        .all(),
    ).toEqual([...before.overrides, { role: 'qa-reviewer', capability: 'approve', granted: 0 }]);
    handle.sqlite.close();
  });

  it('runs the whole fresh chain with an empty foreign_key_check and integrity ok', () => {
    const { db } = freshMigrated();
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(tableSql(db, 'sprint_items')).toContain("removed_at");
    db.close();
  });
});
