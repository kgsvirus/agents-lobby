// Database backup and retention.
import Database from 'better-sqlite3';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { backupDatabase, backupName, listBackups, pruneBackups } from '../src/backup/backup.js';

function sourceDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lobby-backup-'));
  const file = join(dir, 'dev.db');
  const db = new Database(file);
  db.exec('CREATE TABLE things (id INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  db.prepare('INSERT INTO things (name) VALUES (?)').run('a');
  db.prepare('INSERT INTO things (name) VALUES (?)').run('b');
  db.close();
  return file;
}

describe('backup', () => {
  it('name is timestamped and sortable', () => {
    const name = backupName('dev.db', new Date('2026-12-09T10:20:30.400Z'));
    expect(name).toBe('dev-20261209T102030Z.db');
  });

  it('copies an open database and verifies the copy', async () => {
    const source = sourceDb();
    const dir = mkdtempSync(join(tmpdir(), 'lobby-backup-out-'));
    const result = await backupDatabase({ source, dir, now: new Date('2026-12-09T10:00:00Z') });
    expect(result.integrity).toBe('ok');
    expect(result.bytes).toBeGreaterThan(0);
    expect(result.dest.endsWith('dev-20261209T100000Z.db')).toBe(true);

    const copy = new Database(result.dest, { readonly: true });
    try {
      expect(copy.prepare('select count(*) c from things').get()).toEqual({ c: 2 });
    } finally {
      copy.close();
    }
  });

  it('fails loudly when the source does not exist', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lobby-backup-out-'));
    await expect(backupDatabase({ source: join(dir, 'missing.db'), dir })).rejects.toThrow();
  });

  it('deletes a copy that fails integrity_check instead of keeping it', async () => {
    const source = sourceDb();
    const dir = mkdtempSync(join(tmpdir(), 'lobby-backup-bad-'));
    const now = new Date('2026-12-09T10:00:00Z');
    const spy = vi.spyOn(Database.prototype, 'pragma').mockReturnValue('bad' as never);
    try {
      await expect(backupDatabase({ source, dir, now })).rejects.toThrow(/integrity_check/);
    } finally {
      spy.mockRestore();
    }
    expect(existsSync(join(dir, 'dev-20261209T100000Z.db'))).toBe(false);
  });

  it('prunes only its own timestamped files, newest kept', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lobby-backup-prune-'));
    const keepMe = ['20261209T100000Z', '20261209T110000Z', '20261209T120000Z'];
    for (const stamp of keepMe) writeFileSync(join(dir, `dev-${stamp}.db`), 'x');
    writeFileSync(join(dir, 'notes.txt'), 'not a backup');
    expect(listBackups(dir, 'dev')).toHaveLength(3);
    const removed = pruneBackups(dir, 'dev', 2);
    expect(removed).toHaveLength(1);
    expect(removed[0]!.endsWith('dev-20261209T100000Z.db')).toBe(true);
    expect(listBackups(dir, 'dev')).toHaveLength(2);
    expect(listBackups(dir, 'other')).toHaveLength(0);
  });
});
