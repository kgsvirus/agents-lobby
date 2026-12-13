// Migration 0011: additive-only cancellation audit columns. The upgrade path is
// exercised with the real migration runner on a disposable database built at
// 0010, then upgraded; the fresh path builds an empty database end to end.
import { describe, expect, it } from 'vitest';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { CoordinationDeliveryRepository } from '../src/modules/coordination/infrastructure/delivery-repository.js';
import { tempDir } from './helpers.js';

/** A migrations folder whose journal stops at 0010: a database built before 0011. */
function folderAt0010(): string {
  return folderAt(10);
}

/** A migrations folder whose journal stops at 0011: the 0011 upgrade alone. */
function folderAt0011(): string {
  return folderAt(11);
}

function folderAt(maxIdx: number): string {
  const dir = mkdtempSync(join(tmpdir(), `mig-${maxIdx}-`));
  const out = join(dir, 'migrations');
  cpSync(migrationsFolder(), out, { recursive: true });
  for (const name of readdirSync(out)) {
    const match = /^(\d{4})_/.exec(name);
    if (match !== null && Number(match[1]) > maxIdx) rmSync(join(out, name), { recursive: true });
  }
  for (const name of readdirSync(join(out, 'meta'))) {
    const match = /^(\d{4})_/.exec(name);
    if (match !== null && Number(match[1]) > maxIdx) rmSync(join(out, 'meta', name));
  }
  const journalPath = join(out, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
    entries: Array<{ idx: number }>;
  };
  journal.entries = journal.entries.filter((entry) => entry.idx <= maxIdx);
  writeFileSync(journalPath, JSON.stringify(journal));
  return out;
}

function columns(db: Database.Database): string[] {
  return (db.prepare("SELECT name FROM pragma_table_info('coordination_deliveries')").all() as { name: string }[]).map(
    (row) => row.name,
  );
}

function migrationRows(db: Database.Database): number {
  return (db.prepare('SELECT COUNT(*) n FROM __drizzle_migrations').get() as { n: number }).n;
}

describe('migration 0011 upgrade', () => {
  it('adds exactly the two nullable columns and leaves pre-existing rows untouched', () => {
    const dir = tempDir();
    const file = join(dir, 'upgrade.db');
    const handle = openDatabase(file);

    runMigrations(handle.db, folderAt0010());
    expect(migrationRows(handle.sqlite)).toBe(11);
    expect(columns(handle.sqlite)).not.toContain('cancelled_by');

    const repo = new CoordinationDeliveryRepository(handle.sqlite);
    const existing = repo.insert({
      deliveryKey: 'before:ses_a',
      sender: 'boss',
      recipient: 'A',
      recipientSession: 'ses_a',
      channel: 'session',
      kind: 'message',
      transportState: 'accepted',
      transportConfidence: 'observed',
      now: '2026-01-01T00:00:00.000Z',
    });
    const countBefore = (handle.sqlite.prepare('SELECT COUNT(*) n FROM coordination_deliveries').get() as { n: number })
      .n;

    runMigrations(handle.db, migrationsFolder());

    expect(migrationRows(handle.sqlite)).toBe(19);
    expect(columns(handle.sqlite)).toEqual(expect.arrayContaining(['cancelled_by', 'cancel_reason']));
    expect(
      (handle.sqlite.prepare('SELECT COUNT(*) n FROM coordination_deliveries').get() as { n: number }).n,
    ).toBe(countBefore);
    const row = handle.sqlite
      .prepare('SELECT transport_state, cancelled_by, cancel_reason FROM coordination_deliveries WHERE id = ?')
      .get(existing.id) as { transport_state: string; cancelled_by: string | null; cancel_reason: string | null };
    expect(row).toEqual({ transport_state: 'accepted', cancelled_by: null, cancel_reason: null });
    handle.sqlite.close();
  });

  it('adds no index and does not rebuild the table', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'shape.db'));
    runMigrations(handle.db, folderAt0010());
    const shape = () =>
      handle.sqlite
        .prepare("SELECT type, name, tbl_name FROM sqlite_master WHERE tbl_name = 'coordination_deliveries' ORDER BY type, name")
        .all();
    const tableSql = () =>
      (handle.sqlite
        .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='coordination_deliveries'")
        .get() as { sql: string }).sql;
    const before = shape();
    const beforeSql = tableSql();
    runMigrations(handle.db, folderAt0011());
    const after = shape();
    const afterSql = tableSql();

    // One table entry added or removed would mean a rebuild; none is.
    expect(after).toEqual(before);
    // The only schema delta is the two appended column definitions.
    let prefix = 0;
    while (prefix < beforeSql.length && beforeSql[prefix] === afterSql[prefix]) prefix += 1;
    const inserted = ' `cancelled_by` text, `cancel_reason` text,';
    expect(afterSql).toBe(beforeSql.slice(0, prefix) + inserted + beforeSql.slice(prefix));
    handle.sqlite.close();
  });

  it('keeps the audit columns null on every non-cancellation transition', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'rule.db'));
    runMigrations(handle.db, migrationsFolder());
    const repo = new CoordinationDeliveryRepository(handle.sqlite);
    const created = repo.insert({
      deliveryKey: 'rule:ses_a',
      sender: 'boss',
      recipient: 'A',
      recipientSession: 'ses_a',
      channel: 'session',
      kind: 'message',
      transportState: 'created',
      transportConfidence: 'observed',
      now: '2026-01-01T00:00:00.000Z',
    });

    const claimed = repo.claim(created.id, { worker: 'w', leaseMs: 60_000, now: '2026-01-01T00:00:00.000Z' });
    expect(claimed?.cancelledBy).toBeNull();
    expect(claimed?.cancelReason).toBeNull();

    const cancelledRow = repo.cancelCreated(created.id, {
      generation: created.attemptGeneration,
      actor: 'human',
      reason: 'withdrawn',
      now: '2026-01-01T00:00:01.000Z',
    });
    expect(cancelledRow).toBeNull(); // it is sending now, not created
    handle.sqlite.close();
  });
});

describe('migration 0011 on a fresh database', () => {
  it('applies end to end with the seed rows and both columns present', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'fresh.db'));
    runMigrations(handle.db, migrationsFolder());

    expect(migrationRows(handle.sqlite)).toBe(19);
    expect(columns(handle.sqlite)).toEqual(expect.arrayContaining(['cancelled_by', 'cancel_reason']));
    const system = handle.sqlite
      .prepare("SELECT COUNT(*) n FROM role_permissions WHERE role = 'system'")
      .get() as { n: number };
    expect(system.n).toBe(2);
    handle.sqlite.close();
  });
});
