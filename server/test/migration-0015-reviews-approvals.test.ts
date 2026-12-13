// Migration 0015: tasks additive columns/CHECKs, the approval/bypass tables and
// triggers, review/retro tables and triggers, the approve seats, and the
// created_by backfill. Fresh + upgrade rehearsals on disposable DBs.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { seedTaskDefaults } from '../src/modules/tasks/infrastructure/seed.js';
import { tempDir } from './helpers.js';

interface ForeignKeyInfo {
  table: string;
  from: string;
  to: string;
  on_delete: string;
}

const columns = (db: Database.Database, table: string) =>
  db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as Array<{ name: string; type: string; notnull: number }>;

const triggers = (db: Database.Database): string[] =>
  (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>
  ).map((row) => row.name);

const tableSql = (db: Database.Database, table: string): string =>
  (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string }).sql;

function fresh(): Database.Database {
  const dir = tempDir();
  const handle = openDatabase(join(dir, 'fresh.db'));
  runMigrations(handle.db, migrationsFolder());
  const db = handle.sqlite;
  db.prepare("INSERT INTO registered_projects (id, name, path, created_at, created_by) VALUES (1, 'P', '/p', 't', 'human')").run();
  db.prepare(
    "INSERT INTO tasks (id, project_id, phase, title, status, created_at, updated_at) VALUES (1, 1, 0, 'T', 'To do', 't', 't')",
  ).run();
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

describe('migration 0015 - reviews and approvals', () => {
  it('adds the tasks columns and enforces the reference CHECKs', () => {
    const db = fresh();
    expect(columns(db, 'tasks').map((c) => c.name)).toEqual(
      expect.arrayContaining(['revision', 'implementation_ref', 'implementation_ref_norm', 'created_by']),
    );
    const sql = tableSql(db, 'tasks');
    expect(sql).toContain('coalesce');
    expect(sql).toContain('length(trim');
    expect(() =>
      db.prepare('INSERT INTO tasks (project_id, phase, title, status, implementation_ref, implementation_ref_norm, created_at, updated_at) VALUES (1,0,\'x\',\'To do\',\'A\',\'B\',\'t\',\'t\')').run(),
    ).toThrow();
    expect(() =>
      db.prepare('INSERT INTO tasks (project_id, phase, title, status, implementation_ref, implementation_ref_norm, created_at, updated_at) VALUES (1,0,\'x\',\'To do\',\'   \',\'   \',\'t\',\'t\')').run(),
    ).toThrow();
    expect(() =>
      db.prepare('INSERT INTO tasks (project_id, phase, title, status, implementation_ref, implementation_ref_norm, created_at, updated_at) VALUES (1,0,\'x\',\'To do\',NULL,\'\',\'t\',\'t\')').run(),
    ).not.toThrow();
    db.close();
  });

  it('creates the approval tables with both composite FKs, uniques, K21 and triggers', () => {
    const db = fresh();
    const approvalFks = db.prepare('PRAGMA foreign_key_list(task_approvals)').all() as ForeignKeyInfo[];
    expect(approvalFks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ table: 'task_bypass_authorizations', from: 'bypass_authorization_id', to: 'id', on_delete: 'NO ACTION' }),
        expect.objectContaining({ table: 'task_approvals', from: 'overridden_approval_id', to: 'id', on_delete: 'RESTRICT' }),
        expect.objectContaining({ table: 'tasks', from: 'task_id', to: 'id', on_delete: 'RESTRICT' }),
      ]),
    );
    const authFks = db.prepare('PRAGMA foreign_key_list(task_bypass_authorizations)').all() as ForeignKeyInfo[];
    expect(authFks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ table: 'task_approvals', from: 'consumed_approval_id', to: 'id', on_delete: 'NO ACTION' }),
        expect.objectContaining({ table: 'tasks', from: 'task_id', to: 'id', on_delete: 'RESTRICT' }),
      ]),
    );
    const names = triggers(db);
    expect(names).toEqual(
      expect.arrayContaining([
        't4_approvals',
        't12_approvals_delete',
        't13_no_delete',
        't16_terminal_immutable',
        't7_transitions',
        't7_bindings',
        't17_bypass_insert',
      ]),
    );
    const k21 = db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'k21_one_live'")
      .get() as { sql: string };
    expect(k21.sql).toMatch(/WHERE .*terminal_kind.*IS NULL/i);

    const insertAuth = db.prepare(
      `INSERT INTO task_bypass_authorizations
        (id, task_id, revision, implementation_ref, implementation_ref_norm, authorized_boss, reason,
         authorized_by, authorized_at, expires_at)
       VALUES (?, 1, 1, NULL, '', 'boss', 'r', 'human', '2020-01-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z')`,
    );
    expect(() => insertAuth.run(1)).not.toThrow();
    expect(() => insertAuth.run(2)).toThrow(); // K21
    expect(() => db.prepare("UPDATE task_approvals SET body = 'x'").run()).not.toThrow();
    db.close();
  });

  it('protects approvals and authorisations at the store (T4/T12/T13/T16/T17)', () => {
    const db = fresh();
    const approval = db
      .prepare(
        "INSERT INTO task_approvals (id, task_id, revision, implementation_ref, implementation_ref_norm, decision, actor, actor_kind, ts) VALUES (1, 1, 1, NULL, '', 'approved', 'qa', 'agent', '2026-01-01T00:00:00.000Z')",
      )
      .run();
    expect(approval.changes).toBe(1);
    expect(() => db.prepare("UPDATE task_approvals SET body = 'x' WHERE id = 1").run()).toThrow(); // T4
    expect(() => db.prepare('DELETE FROM task_approvals WHERE id = 1').run()).toThrow(); // T12

    const auth = db
      .prepare(
        "INSERT INTO task_bypass_authorizations (id, task_id, revision, implementation_ref, implementation_ref_norm, authorized_boss, reason, authorized_by, authorized_at, expires_at) VALUES (1, 1, 1, NULL, '', 'boss', 'r', 'human', '2020-01-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z')",
      )
      .run();
    expect(auth.changes).toBe(1);
    expect(() =>
      db
        .prepare(
          "INSERT INTO task_approvals (id, task_id, revision, implementation_ref, implementation_ref_norm, decision, bypass_kind, bypass_authorization_id, human_authorizer, boss_actor, actor, actor_kind, ts) VALUES (2, 1, 1, NULL, '', 'bypass', 'missing', 1, 'human', 'boss', 'boss', 'boss', '2999-01-01T00:00:00.000Z')",
        )
        .run(),
    ).toThrow(); // T17: ts beyond expires_at
    expect(() => db.prepare('DELETE FROM task_bypass_authorizations WHERE id = 1').run()).toThrow(); // T13
    db.close();
  });

  it('creates the review/retro tables with their CHECKs and triggers', () => {
    const db = fresh();
    expect(columns(db, 'sprint_reviews').map((c) => c.name)).toEqual(
      expect.arrayContaining(['sprint_id', 'outcome', 'completed_summary', 'incomplete_summary', 'review_date', 'participants_json']),
    );
    expect(tableSql(db, 'sprint_reviews')).toContain("json_type");
    expect(triggers(db)).toEqual(
      expect.arrayContaining(['T6_reviews', 'T6_retros', 'T8_reviews', 'T8_retros']),
    );
    // #8 / 0020: T11 aborted every action delete; the audited route replaced
    // it, so the full chain no longer carries the trigger.
    expect(triggers(db)).not.toContain('T11_retro_actions');
    db.prepare("INSERT INTO sprints (id, project_id, number, name, status, created_by, created_at, updated_at) VALUES (1, 1, 1, 'S', 'completed', 'human', 't', 't')").run();
    expect(() =>
      db
        .prepare(
          "INSERT INTO sprint_reviews (id, sprint_id, outcome, completed_summary, incomplete_summary, review_date, participants_json, author, created_at) VALUES (1, 1, 'o', 'c', 'i', '2026-12-01', '[]', 'human', 't')",
        )
        .run(),
    ).not.toThrow();
    expect(() =>
      db
        .prepare(
          "INSERT INTO sprint_reviews (id, sprint_id, outcome, completed_summary, incomplete_summary, review_date, participants_json, author, created_at) VALUES (2, 1, 'o', 'c', 'i', '2026-13-01', '[]', 'human', 't')",
        )
        .run(),
    ).toThrow();
    expect(() => db.prepare("UPDATE sprint_reviews SET outcome = 'x' WHERE id = 1").run()).toThrow();
    expect(() => db.prepare('DELETE FROM sprint_reviews WHERE id = 1').run()).toThrow();
    expect(() =>
      db
        .prepare(
          "INSERT INTO sprint_retro_actions (id, sprint_id, text, owner, status, created_by, created_at, updated_at) VALUES (1, 1, 'x', 'qa', 'open', 'human', 't', 't')",
        )
        .run(),
    ).not.toThrow();
    // #8 / 0020: T11 is dropped - actions are deleted through the route, which
    // publishes sprint.retro_action.deleted; the store-level abort is gone.
    expect(() => db.prepare('DELETE FROM sprint_retro_actions WHERE id = 1').run()).not.toThrow();
    db.close();
  });

  it('adds the approve seats for human, boss and qa-reviewer only', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'seats.db'));
    runMigrations(handle.db, migrationsFolder());
    const approvalRoles = (
      handle.sqlite
        .prepare("SELECT role FROM role_permissions WHERE capability = 'approve' ORDER BY role")
        .all() as Array<{ role: string }>
    ).map((row) => row.role);
    expect(approvalRoles).toEqual(['boss', 'human', 'qa-reviewer']);
    seedTaskDefaults(handle.sqlite);
    expect(handle.sqlite.prepare('SELECT COUNT(*) AS n FROM role_permissions').get()).toEqual({ n: 48 });
    handle.sqlite.close();
  });

  it('backfills created_by from the oldest created event and upgrades 0000..0014 data', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'up.db'));
    runMigrations(handle.db, migrationsThrough(dir, 14));
    handle.sqlite.prepare("INSERT INTO registered_projects (id, name, path, created_at, created_by) VALUES (5, 'Dev', '/dev', 't', 'human')").run();
    handle.sqlite.prepare("INSERT INTO tasks (id, project_id, phase, title, status, created_at, updated_at) VALUES (1, 5, 0, 'dev task', 'To do', 't', 't')").run();
    handle.sqlite.prepare("INSERT INTO task_events (task_id, actor, actor_kind, kind, ts) VALUES (1, 'alice', 'agent', 'created', 't')").run();
    handle.sqlite.prepare("INSERT INTO task_events (task_id, actor, actor_kind, kind, ts) VALUES (1, 'bob', 'agent', 'moved', 't')").run();

    runMigrations(handle.db, migrationsFolder());
    expect(
      handle.sqlite.prepare('SELECT revision, implementation_ref_norm, created_by FROM tasks WHERE id = 1').get(),
    ).toEqual({ revision: 1, implementation_ref_norm: '', created_by: 'alice' });
    const before = (handle.sqlite.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get() as { n: number }).n;
    runMigrations(handle.db, migrationsFolder());
    expect((handle.sqlite.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get() as { n: number }).n).toBe(before);
    expect(handle.sqlite.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(handle.sqlite.pragma('foreign_key_check')).toEqual([]);
    handle.sqlite.close();
  });
});
