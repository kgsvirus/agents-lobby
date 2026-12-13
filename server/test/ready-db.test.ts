// Readiness against a real file: a corrupt database must fail the probe, not
// pass it. `SELECT 1` never touches a page; quick_check does.
import { mkdtempSync, openSync, closeSync, writeSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { assertDatabaseReadable } from '../src/infrastructure/database/probe.js';

function healthyDb(): string {
  const file = join(mkdtempSync(join(tmpdir(), 'lobby-probe-')), 'ok.db');
  const db = new Database(file);
  db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, body TEXT)');
  const insert = db.prepare('INSERT INTO t (body) VALUES (?)');
  // One transaction: 500 autocommit inserts meant 500 fsync'd commits per
  // fixture, ~1500 across the file, and it timed out under suite load
  // (backlog #15). The probe under test is unchanged - same rows, same file.
  db.transaction(() => {
    for (let i = 0; i < 500; i += 1) insert.run('x'.repeat(200));
  })();
  db.close();
  return file;
}

describe('database probe', () => {
  it('passes on a healthy file', () => {
    const db = new Database(healthyDb(), { readonly: true });
    try {
      expect(() => assertDatabaseReadable(db)).not.toThrow();
    } finally {
      db.close();
    }
  });

  it('fails on a corrupted file (SELECT 1 would pass)', () => {
    const file = healthyDb();
    const fd = openSync(file, 'r+');
    writeSync(fd, Buffer.alloc(200, 0xff), 0, 200, Math.floor(statSync(file).size / 2));
    closeSync(fd);

    const db = new Database(file, { readonly: true });
    try {
      // The in-memory probe still answers, which is why it is not used.
      expect(db.prepare('SELECT 1 AS one').get()).toEqual({ one: 1 });
      expect(() => assertDatabaseReadable(db)).toThrow(/quick_check|malformed|database disk image/i);
    } finally {
      db.close();
    }
  });

  it('fails on a closed handle', () => {
    const db = new Database(healthyDb(), { readonly: true });
    db.close();
    expect(() => assertDatabaseReadable(db)).toThrow();
  });
});
