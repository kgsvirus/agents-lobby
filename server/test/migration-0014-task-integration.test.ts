// Migration 0014 (task-to-backlog integration): the single `tasks.backlog_item_id`
// column, its RESTRICT foreign key and the two T5 project-scope triggers.
// Fresh install and upgrades from the 0011, 0012 and 0013 states are rehearsed on
// disposable temp databases; every check asserts the persisted schema.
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

interface ForeignKeyInfo {
  table: string;
  from: string;
  to: string;
  on_delete: string;
}

const columns = (db: Database.Database, table: string): ColumnInfo[] =>
  db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as ColumnInfo[];

const tableNames = (db: Database.Database, type: 'table' | 'trigger'): string[] =>
  (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%'")
      .all(type) as Array<{ name: string }>
  ).map((row) => row.name);

const triggerSql = (db: Database.Database, name: string): string =>
  (
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(name) as {
      sql: string;
    }
  ).sql.replace(/\s+/g, ' ');

function freshMigrated(): { db: Database.Database; dir: string } {
  const dir = tempDir();
  const handle = openDatabase(join(dir, 'fresh.db'));
  runMigrations(handle.db, migrationsFolder());
  return { db: handle.sqlite, dir };
}

/** A migrations folder holding only 0000..maxIdx. */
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

function seedProjectsAndItems(db: Database.Database): void {
  db.prepare("INSERT INTO registered_projects (id, name, path, created_at, created_by) VALUES (1, 'P', '/p', 't', 'human')").run();
  db.prepare("INSERT INTO registered_projects (id, name, path, created_at, created_by) VALUES (2, 'Q', '/q', 't', 'human')").run();
  db.prepare('INSERT INTO project_counters (project_id, next_item_number, next_sprint_number) VALUES (1, 10, 10)').run();
  db.prepare('INSERT INTO project_counters (project_id, next_item_number, next_sprint_number) VALUES (2, 10, 10)').run();
  db.prepare(
    "INSERT INTO backlog_items (id, project_id, number, position, title, type, status, created_by, created_at, updated_at) VALUES (1, 1, 1, 1, 'P item', 'feature', 'open', 'human', 't', 't')",
  ).run();
  db.prepare(
    "INSERT INTO backlog_items (id, project_id, number, position, title, type, status, created_by, created_at, updated_at) VALUES (2, 2, 1, 1, 'Q item', 'feature', 'open', 'human', 't', 't')",
  ).run();
}

const insertTask = (db: Database.Database) =>
  db.prepare(
    `INSERT INTO tasks (project_id, phase, title, status, backlog_item_id, created_at, updated_at)
     VALUES (?, 0, ?, 'To do', ?, 't', 't')`,
  );

describe('migration 0014 - task to backlog integration', () => {
  it('adds the nullable backlog_item_id column with a RESTRICT foreign key', () => {
    const { db } = freshMigrated();
    const column = columns(db, 'tasks').find((entry) => entry.name === 'backlog_item_id');
    expect(column).toMatchObject({
      name: 'backlog_item_id',
      type: 'INTEGER',
      notnull: 0,
      dflt_value: null,
      pk: 0,
    });
    const fks = db.prepare('PRAGMA foreign_key_list(tasks)').all() as ForeignKeyInfo[];
    expect(fks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          table: 'backlog_items',
          from: 'backlog_item_id',
          to: 'id',
          on_delete: 'RESTRICT',
        }),
        expect.objectContaining({ table: 'registered_projects', from: 'project_id', to: 'id' }),
      ]),
    );
    db.close();
  });

  it('creates the two T5 triggers with the project-scope rule', () => {
    const { db } = freshMigrated();
    expect(tableNames(db, 'trigger')).toEqual(expect.arrayContaining(['T5a_tasks', 'T5b_tasks']));
    for (const name of ['T5a_tasks', 'T5b_tasks']) {
      const sql = triggerSql(db, name);
      expect(sql).toMatch(new RegExp(`BEFORE ${name === 'T5a_tasks' ? 'INSERT' : 'UPDATE'} ON tasks`, 'i'));
      expect(sql).toMatch(/NEW\.backlog_item_id IS NOT NULL/i);
      expect(sql).toMatch(/SELECT 1 FROM backlog_items WHERE id = NEW\.backlog_item_id AND project_id = NEW\.project_id/i);
    }
    db.close();
  });

  it('aborts a cross-project INSERT and a cross-project UPDATE, and allows same-project link/unlink', () => {
    const { db } = freshMigrated();
    seedProjectsAndItems(db);

    // Same-project link succeeds.
    const linked = insertTask(db).run(1, 'same project', 1);
    const taskId = Number(linked.lastInsertRowid);
    // Cross-project INSERT aborts (trigger and FK both refuse).
    expect(() => insertTask(db).run(1, 'cross project', 2)).toThrow();
    // Nonexistent item is refused.
    expect(() => insertTask(db).run(1, 'missing item', 999)).toThrow();
    // Cross-project UPDATE (relink) aborts.
    expect(() => db.prepare('UPDATE tasks SET backlog_item_id = 2 WHERE id = ?').run(taskId)).toThrow();
    // Moving a linked task to another project aborts.
    expect(() => db.prepare('UPDATE tasks SET project_id = 2 WHERE id = ?').run(taskId)).toThrow();
    // Same-project unlink and relink succeed (each is a real matrix change, with
    // the paired revision bump required by the later T18 invariant).
    expect(() =>
      db.prepare('UPDATE tasks SET backlog_item_id = NULL, revision = revision + 1 WHERE id = ?').run(taskId),
    ).not.toThrow();
    expect(() =>
      db.prepare('UPDATE tasks SET backlog_item_id = 1, revision = revision + 1 WHERE id = ?').run(taskId),
    ).not.toThrow();
    // A second same-project task may link to the same item (many tasks per item).
    expect(() =>
      db
        .prepare(
          `INSERT INTO tasks (project_id, phase, title, status, backlog_item_id, created_at, updated_at)
           VALUES (1, 0, 'second', 'To do', 1, 't', 't')`,
        )
        .run(),
    ).not.toThrow();
    db.close();
  });

  it('upgrades from the 12-migration baseline (0000..0011)', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'up-0011.db'));
    runMigrations(handle.db, migrationsThrough(dir, 11));
    handle.sqlite.prepare("INSERT INTO registered_projects (id, name, path, created_at, created_by) VALUES (7, 'Legacy', '/legacy', 't', 'human')").run();
    runMigrations(handle.db, migrationsFolder());
    expect(columns(handle.sqlite, 'tasks').some((c) => c.name === 'backlog_item_id')).toBe(true);
    expect(tableNames(handle.sqlite, 'trigger')).toEqual(expect.arrayContaining(['T5a_tasks', 'T5b_tasks']));
    expect(handle.sqlite.pragma('integrity_check', { simple: true })).toBe('ok');
    handle.sqlite.close();
  });

  it('upgrades from the Stage 1 state (0000..0012) preserving its rows', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'up-0012.db'));
    runMigrations(handle.db, migrationsThrough(dir, 12));
    seedProjectsAndItems(handle.sqlite);
    // 0012 has no backlog_item_id yet, so the pre-upgrade fixture is a plain row.
    handle.sqlite
      .prepare(
        "INSERT INTO tasks (project_id, phase, title, status, created_at, updated_at) VALUES (1, 0, 'kept', 'To do', 't', 't')",
      )
      .run();
    runMigrations(handle.db, migrationsFolder());
    expect(
      handle.sqlite.prepare('SELECT title, backlog_item_id FROM tasks WHERE id = 1').get(),
    ).toEqual({ title: 'kept', backlog_item_id: null });
    expect(handle.sqlite.pragma('integrity_check', { simple: true })).toBe('ok');
    handle.sqlite.close();
  });

  it('upgrades from the Stage 2 state (0000..0013) with backlog and sprint data', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'up-0013.db'));
    runMigrations(handle.db, migrationsThrough(dir, 13));
    seedProjectsAndItems(handle.sqlite);
    handle.sqlite
      .prepare(
        "INSERT INTO sprints (id, project_id, number, name, status, created_by, created_at, updated_at) VALUES (1, 1, 1, 'S', 'planned', 'human', 't', 't')",
      )
      .run();
    handle.sqlite
      .prepare(
        "INSERT INTO sprint_items (id, sprint_id, backlog_item_id, added_at, added_by) VALUES (1, 1, 1, 't', 'human')",
      )
      .run();
    runMigrations(handle.db, migrationsFolder());
    expect(
      handle.sqlite.prepare('SELECT title, status FROM backlog_items WHERE id = 1').get(),
    ).toEqual({ title: 'P item', status: 'open' });
    expect(
      handle.sqlite.prepare('SELECT sprint_id, backlog_item_id, removed_at FROM sprint_items').all(),
    ).toEqual([{ sprint_id: 1, backlog_item_id: 1, removed_at: null }]);
    expect(handle.sqlite.pragma('foreign_key_check')).toEqual([]);
    handle.sqlite.close();
  });

  it('is a no-op when applied a second time', () => {
    const { db, dir } = freshMigrated();
    const before = {
      columns: columns(db, 'tasks').map((c) => c.name),
      triggers: tableNames(db, 'trigger'),
      applied: (db.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get() as { n: number }).n,
    };
    runMigrations(openDatabase(join(dir, 'fresh.db')).db, migrationsFolder());
    expect(columns(db, 'tasks').map((c) => c.name)).toEqual(before.columns);
    expect(tableNames(db, 'trigger')).toEqual(before.triggers);
    expect((db.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get() as { n: number }).n).toBe(
      before.applied,
    );
    expect(db.pragma('foreign_key_check')).toEqual([]);
    db.close();
  });
});
