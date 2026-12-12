// Migration 0016: T18 only (no tables/columns). Fresh + upgrade from 0015.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { tempDir } from './helpers.js';

const tableNames = (db: Database.Database): string[] =>
  (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as Array<{ name: string }>
  ).map((row) => row.name);

const columnNames = (db: Database.Database, table: string): string[] =>
  (db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as Array<{ name: string }>).map(
    (row) => row.name,
  );

function fresh(): Database.Database {
  const handle = openDatabase(join(tempDir(), 'fresh.db'));
  runMigrations(handle.db, migrationsFolder());
  const db = handle.sqlite;
  db.prepare("INSERT INTO registered_projects (id, name, path, created_at, created_by) VALUES (1, 'P', '/p', 't', 'human')").run();
  db.prepare("INSERT INTO tasks (id, project_id, phase, title, status, created_at, updated_at) VALUES (1, 1, 0, 'T', 'To do', 't', 't')").run();
  return db;
}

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
  for (const entry of entries) copyFileSync(join(source, `${entry.tag}.sql`), join(target, `${entry.tag}.sql`));
  writeFileSync(join(target, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }));
  return target;
}

describe('migration 0016 - revision guard', () => {
  it('creates T18 and enforces the paired revision change', () => {
    const db = fresh();
    const trigger = db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'T18_revision_guard'")
      .get() as { sql: string } | undefined;
    expect(trigger?.sql).toMatch(/BEFORE UPDATE ON tasks/i);
    expect(trigger?.sql).toMatch(/NEW\.revision <> OLD\.revision \+ 1/i);

    expect(() => db.prepare("UPDATE tasks SET title = 'x' WHERE id = 1").run()).toThrow();
    expect(() => db.prepare('UPDATE tasks SET revision = revision + 1 WHERE id = 1').run()).toThrow();
    expect(() => db.prepare("UPDATE tasks SET title = 'x', revision = revision + 1 WHERE id = 1").run()).not.toThrow();
    expect(() => db.prepare("UPDATE tasks SET status = 'Done' WHERE id = 1").run()).not.toThrow();
    expect(db.prepare('SELECT title, status, revision FROM tasks WHERE id = 1').get()).toEqual({
      title: 'x',
      status: 'Done',
      revision: 2,
    });
    db.close();
  });

  it('upgrades 0000..0015 with data, preserves it, and is a no-op on rerun', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'up.db'));
    runMigrations(handle.db, migrationsThrough(dir, 15));
    const tablesBefore = tableNames(handle.sqlite);
    const columnsBefore = columnNames(handle.sqlite, 'tasks');
    handle.sqlite.prepare("INSERT INTO registered_projects (id, name, path, created_at, created_by) VALUES (5, 'Dev', '/dev', 't', 'human')").run();
    handle.sqlite.prepare("INSERT INTO tasks (id, project_id, phase, title, status, revision, created_at, updated_at) VALUES (1, 5, 0, 'kept', 'To do', 1, 't', 't')").run();
    handle.sqlite.prepare("INSERT INTO task_approvals (id, task_id, revision, implementation_ref, implementation_ref_norm, decision, actor, actor_kind, ts) VALUES (1, 1, 1, NULL, '', 'approved', 'qa', 'agent', 't')").run();
    handle.sqlite.prepare("INSERT INTO backlog_items (id, project_id, number, position, title, type, status, created_by, created_at, updated_at) VALUES (1, 5, 1, 1, 'item', 'feature', 'open', 'human', 't', 't')").run();
    handle.sqlite.prepare("INSERT INTO sprints (id, project_id, number, name, status, created_by, created_at, updated_at) VALUES (1, 5, 1, 'S', 'planned', 'human', 't', 't')").run();
    handle.sqlite.prepare("INSERT INTO sprint_items (id, sprint_id, backlog_item_id, added_at, added_by) VALUES (1, 1, 1, 't', 'human')").run();

    // Stay scoped to 0016: later migrations (0017 adds the ACM tables) are not
    // part of this migration's surface.
    runMigrations(handle.db, migrationsThrough(dir, 16));
    expect(tableNames(handle.sqlite)).toEqual(tablesBefore);
    expect(columnNames(handle.sqlite, 'tasks')).toEqual(columnsBefore);
    expect(
      handle.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name='T18_revision_guard'").get(),
    ).toEqual({ name: 'T18_revision_guard' });
    expect(handle.sqlite.prepare('SELECT title, status, revision FROM tasks WHERE id = 1').get()).toEqual({
      title: 'kept',
      status: 'To do',
      revision: 1,
    });
    expect(
      handle.sqlite.prepare('SELECT decision, revision FROM task_approvals WHERE id = 1').get(),
    ).toEqual({ decision: 'approved', revision: 1 });
    expect(handle.sqlite.prepare('SELECT COUNT(*) AS n FROM sprints').get()).toEqual({ n: 1 });

    const before = (handle.sqlite.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get() as { n: number }).n;
    runMigrations(handle.db, migrationsThrough(dir, 16));
    expect((handle.sqlite.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get() as { n: number }).n).toBe(before);
    expect(handle.sqlite.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(handle.sqlite.pragma('foreign_key_check')).toEqual([]);
    handle.sqlite.close();
  });
});
