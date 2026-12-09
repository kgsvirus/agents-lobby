import { describe, expect, it } from 'vitest';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { tempDir } from './helpers.js';

function tables(db: Database.Database): string[] {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((r: { name: string }) => r.name);
}

function counts(db: Database.Database): Record<string, number> {
  const out: Record<string, number> = {};
  for (const table of ['messages', 'tasks', 'task_events', 'role_permissions', 'registered_projects']) {
    out[table] = (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  }
  return out;
}

function journalCount(): number {
  const journal = JSON.parse(
    readFileSync(join(migrationsFolder(), 'meta', '_journal.json'), 'utf8'),
  ) as { entries: unknown[] };
  return journal.entries.length;
}

describe('migration 0010 parity', () => {
  it('applies on a fresh database and records every journal entry', () => {
    const dir = tempDir();
    const db = openDatabase(join(dir, 'fresh.db'));
    runMigrations(db.db, migrationsFolder());
    expect(tables(db.sqlite)).toEqual(
      expect.arrayContaining([
        'coordination_deliveries',
        'coordination_delivery_attempts',
        'coordination_delivery_resolutions',
        'coordination_rounds',
        'coordination_escalations',
      ]),
    );
    expect((db.sqlite.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get() as { n: number }).n).toBe(journalCount());
    expect(db.sqlite.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(db.sqlite.pragma('foreign_key_check')).toEqual([]);
    db.sqlite.close();
  });

  it('migrates a populated 0009 copy without changing existing table counts', () => {
    const source = process.env.LOBBY_CANONICAL_DB;
    if (source === undefined || !existsSync(source)) {
      console.warn('[migration-0010] LOBBY_CANONICAL_DB not set; populated-copy parity not run');
      return;
    }
    const dir = tempDir();
    const copy = join(dir, 'populated.db');
    copyFileSync(source, copy);
    const before = new Database(copy, { readonly: true });
    const beforeCounts = counts(before);
    before.close();

    const db = openDatabase(copy);
    runMigrations(db.db, migrationsFolder());
    const afterCounts = counts(db.sqlite);
    expect(afterCounts.messages).toBe(beforeCounts.messages);
    expect(afterCounts.tasks).toBe(beforeCounts.tasks);
    expect(afterCounts.task_events).toBe(beforeCounts.task_events);
    expect(afterCounts.registered_projects).toBe(beforeCounts.registered_projects);
    expect(afterCounts.role_permissions).toBe((beforeCounts.role_permissions ?? 0) + 2);
    expect(tables(db.sqlite)).toEqual(
      expect.arrayContaining([
        'coordination_deliveries',
        'coordination_delivery_attempts',
        'coordination_delivery_resolutions',
        'coordination_rounds',
        'coordination_escalations',
      ]),
    );
    const system = db.sqlite
      .prepare("SELECT capability FROM role_permissions WHERE role = 'system' ORDER BY capability")
      .all() as Array<{ capability: string }>;
    expect(system.map((r) => r.capability)).toEqual(['comment', 'read']);
    expect(db.sqlite.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(db.sqlite.pragma('foreign_key_check')).toEqual([]);
    expect((db.sqlite.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get() as { n: number }).n).toBe(journalCount());
    db.sqlite.close();
  });
});
