// Migration 0024: the two metrics usage tables (spec 6.3). Verifies the
// generated SQL is additive, the fresh migrated schema matches the planned
// DDL exactly (columns, composite primary key, duplicate guard), and that a
// DB migrated to 0023 with existing rows upgrades to 0024 without touching a
// single pre-existing row (same helper pattern as migration.test.ts).
import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { cpSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { tempDir } from './helpers.js';

interface ColumnInfo {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

function columns(db: Database.Database, table: string): ColumnInfo[] {
  return db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as ColumnInfo[];
}

function col(db: Database.Database, table: string, name: string): ColumnInfo {
  const found = columns(db, table).find((c) => c.name === name);
  if (found === undefined) throw new Error(`column ${table}.${name} missing`);
  return found;
}

/** A migrations folder truncated to 0023 (sql files + journal copied verbatim,
 *  the 0024 journal entry filtered out) so a db can be parked at 0023. */
function migrationsAt0023(dir: string): string {
  const source = migrationsFolder();
  const target = join(dir, 'migrations-at-0023');
  cpSync(source, target, { recursive: true });
  const journalPath = join(target, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: Array<{ idx: number; tag: string }> };
  journal.entries = journal.entries.filter((entry) => entry.idx <= 23);
  writeFileSync(journalPath, JSON.stringify(journal, null, 2));
  return target;
}

describe('migration 0024 - usage_daily and usage_session_state', () => {
  it('applies cleanly to a fresh db with both tables and the planned columns', async () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'fresh.db'));
    expect(() => runMigrations(handle.db, migrationsFolder())).not.toThrow();
    const db = handle.sqlite;

    // usage_daily: composite PK (session_id, day, model), counters NOT NULL DEFAULT 0.
    expect(columns(db, 'usage_daily').map((c) => c.name)).toEqual([
      'session_id',
      'day',
      'model',
      'input',
      'output',
      'reasoning',
      'cache_read',
      'cache_write',
    ]);
    expect(col(db, 'usage_daily', 'session_id').pk).toBe(1);
    expect(col(db, 'usage_daily', 'day').pk).toBe(2);
    expect(col(db, 'usage_daily', 'model').pk).toBe(3);
    for (const name of ['session_id', 'day', 'model']) {
      expect(col(db, 'usage_daily', name).notnull).toBe(1);
      expect(col(db, 'usage_daily', name).type.toUpperCase()).toBe('TEXT');
    }
    for (const name of ['input', 'output', 'reasoning', 'cache_read', 'cache_write']) {
      expect(col(db, 'usage_daily', name).notnull).toBe(1);
      expect(col(db, 'usage_daily', name).dflt_value).toBe('0');
      expect(col(db, 'usage_daily', name).type.toUpperCase()).toBe('INTEGER');
    }

    // usage_session_state: single-column PK, nullable directory/watermark/error.
    expect(columns(db, 'usage_session_state').map((c) => c.name)).toEqual([
      'session_id',
      'directory',
      'watermark_updated',
      'status',
      'error',
      'refreshed_at',
    ]);
    expect(col(db, 'usage_session_state', 'session_id').pk).toBe(1);
    expect(col(db, 'usage_session_state', 'session_id').notnull).toBe(1);
    for (const name of ['directory', 'watermark_updated', 'error']) {
      expect(col(db, 'usage_session_state', name).notnull).toBe(0);
      expect(col(db, 'usage_session_state', name).type.toUpperCase()).toBe('TEXT');
    }
    expect(col(db, 'usage_session_state', 'status').notnull).toBe(1);
    expect(col(db, 'usage_session_state', 'refreshed_at').notnull).toBe(1);
    await handle.sqlite.close();
  });

  it('rejects a duplicate (session_id, day, model) usage_daily row', async () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'fresh.db'));
    runMigrations(handle.db, migrationsFolder());
    const db = handle.sqlite;
    const insert = db.prepare('INSERT INTO usage_daily (session_id, day, model) VALUES (?, ?, ?)');
    insert.run('ses_1', '2026-12-18', 'glm-5.3-flash');
    expect(() => insert.run('ses_1', '2026-12-18', 'glm-5.3-flash')).toThrow();
    // A different model on the same session/day is a separate row.
    expect(() => insert.run('ses_1', '2026-12-18', 'other-model')).not.toThrow();
    await handle.sqlite.close();
  });

  it('0024 SQL is additive CREATE TABLE only; journal and snapshot landed', async () => {
    const folder = migrationsFolder();
    const sqlFile = readdirSync(folder).find((f) => f.startsWith('0024_') && f.endsWith('.sql'));
    expect(sqlFile).toBeDefined();
    const sql = readFileSync(join(folder, sqlFile as string), 'utf8');
    expect(sql).toContain('CREATE TABLE `usage_daily`');
    expect(sql).toContain('CREATE TABLE `usage_session_state`');
    expect(sql).not.toMatch(/ALTER TABLE/i);
    expect(sql).not.toMatch(/DROP /i);
    expect(sql).not.toMatch(/CREATE INDEX/i);

    const journal = JSON.parse(readFileSync(join(folder, 'meta', '_journal.json'), 'utf8')) as {
      entries: Array<{ idx: number; tag: string }>;
    };
    const entry24 = journal.entries.find((e) => e.idx === 24);
    expect(entry24).toBeDefined();
    expect(entry24?.tag).toBe(sqlFile?.replace('.sql', ''));
    expect(readdirSync(join(folder, 'meta')).some((f) => f.startsWith('0024_'))).toBe(true);
  });

  it('a db at 0023 with existing rows upgrades to 0024 with every row unchanged', async () => {
    const dir = tempDir();
    const parkedPath = join(dir, 'parked.db');
    const parked = openDatabase(parkedPath);
    runMigrations(parked.db, migrationsAt0023(dir));
    const db = parked.sqlite;

    // Representative pre-existing rows across two legacy tables.
    const insMsg = db.prepare('INSERT INTO messages (ts, sender, receiver, body, session_id) VALUES (?, ?, ?, ?, ?)');
    insMsg.run('2026-12-01T00:00:00.000Z', 'human', 'boss', 'pre-0024 row one', 'ses_a');
    insMsg.run('2026-12-01T00:00:01.000Z', 'boss', 'all', 'pre-0024 row two', null);
    db.prepare('INSERT INTO bookmarks (consumer, last_seen_id) VALUES (?, ?)').run('boss', 7);
    const beforeMessages = db.prepare('SELECT id, ts, sender, receiver, body, session_id FROM messages ORDER BY id').all();
    const beforeBookmarks = db.prepare('SELECT consumer, last_seen_id FROM bookmarks ORDER BY consumer').all();
    await parked.sqlite.close();

    // Re-open on the real (full) migrations folder: applies 0024 only.
    const upgraded = openDatabase(parkedPath);
    expect(() => runMigrations(upgraded.db, migrationsFolder())).not.toThrow();
    const udb = upgraded.sqlite;
    expect(udb.prepare('SELECT id, ts, sender, receiver, body, session_id FROM messages ORDER BY id').all()).toEqual(beforeMessages);
    expect(udb.prepare('SELECT consumer, last_seen_id FROM bookmarks ORDER BY consumer').all()).toEqual(beforeBookmarks);
    expect(udb.prepare('SELECT COUNT(*) AS n FROM usage_daily').get()).toEqual({ n: 0 });
    expect(udb.prepare('SELECT COUNT(*) AS n FROM usage_session_state').get()).toEqual({ n: 0 });
    expect(udb.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(udb.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    await upgraded.sqlite.close();
  });
});
