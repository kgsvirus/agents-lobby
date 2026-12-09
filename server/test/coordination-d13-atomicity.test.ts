// D13: an ambiguity group is written atomically. A failure anywhere in the
// group leaves no member changed, a settled group is never rewritten, and the
// survivor of a partial group written by an older version is never promoted to
// matched on incomplete evidence.
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { EventBus } from '../src/infrastructure/events/bus.js';
import { ChatMessageRepository } from '../src/modules/chat/infrastructure/message-repository.js';
import { CoordinationDeliveryRepository } from '../src/modules/coordination/infrastructure/delivery-repository.js';
import type { DeliveryRow } from '../src/modules/coordination/application/ports.js';
import { CoordinationCorrelationService } from '../src/modules/coordination/application/correlation-service.js';
import { OpenCodeSessionRowReader } from '../src/modules/coordination/infrastructure/opencode-session-rows.js';
import { correlationKey } from '../src/modules/coordination/domain/correlation.js';
import { tempDir } from './helpers.js';

const OLD = '2026-01-01T00:00:00.000Z';
const PROMPT = 'Boss: hello';
const REGISTRY = { boss: { session: 'ses_boss' }, agents: [{ name: 'A', session: 'ses_a' }] };

function sessionRowDb(): string {
  const path = join(tempDir(), 'opencode.db');
  const db = new Database(path);
  db.exec(
    'CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL)',
  );
  db.prepare(
    'INSERT INTO session_message (id, session_id, type, data, time_created) VALUES (?, ?, ?, ?, ?)',
  ).run('m1', 'ses_a', 'user', JSON.stringify({ text: PROMPT }), Date.parse('2026-01-01T00:00:01.000Z'));
  db.close();
  return path;
}

function setup(options: { sessionRow?: boolean } = {}) {
  const dir = tempDir();
  const path = join(dir, 'coord.db');
  const handle = openDatabase(path);
  runMigrations(handle.db, migrationsFolder());
  const messages = new ChatMessageRepository(handle.sqlite);
  const deliveries = new CoordinationDeliveryRepository(handle.sqlite);
  const service = new CoordinationCorrelationService(
    deliveries,
    messages,
    { read: async () => REGISTRY },
    new OpenCodeSessionRowReader(options.sessionRow === true ? sessionRowDb() : join(dir, 'absent.db')),
    new EventBus(handle.sqlite),
  );
  return { dir, path, sqlite: handle.sqlite, deliveries, service };
}

function messageToA(db: Database.Database, text: string): number {
  db.prepare('INSERT INTO messages (ts, sender, receiver, body, delivery_state) VALUES (?, ?, ?, ?, ?)').run(
    OLD,
    'boss',
    'A',
    text,
    1,
  );
  return (db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id;
}

function deliveryFor(
  repo: CoordinationDeliveryRepository,
  messageId: number,
  promptText: string,
): DeliveryRow {
  return repo.insert({
    deliveryKey: `${messageId}:ses_a`,
    messageId,
    sender: 'boss',
    recipient: 'A',
    recipientSession: 'ses_a',
    channel: 'session',
    kind: 'message',
    transportState: 'accepted',
    transportConfidence: 'observed',
    correlationKey: correlationKey('ses_a', promptText),
    now: OLD,
  });
}

/** One ambiguity group: `count` deliveries sharing a correlation key. */
function group(count: number, options: { sessionRow?: boolean } = {}) {
  const f = setup(options);
  const rows: DeliveryRow[] = [];
  for (let i = 0; i < count; i += 1) {
    rows.push(deliveryFor(f.deliveries, messageToA(f.sqlite, 'hello'), PROMPT));
  }
  return { ...f, rows };
}

/** Aborts any update of this row, inside the surrounding transaction. */
function failUpdate(db: Database.Database, id: number): void {
  db.exec(
    `CREATE TRIGGER d13_fail_${id} BEFORE UPDATE ON coordination_deliveries WHEN OLD.id = ${id} BEGIN SELECT RAISE(ABORT, 'd13 injected'); END`,
  );
}

function changedEvents(db: Database.Database): number {
  return (
    db.prepare("SELECT COUNT(*) n FROM events WHERE type = 'coordination.delivery_changed'").get() as { n: number }
  ).n;
}

function states(db: Database.Database, ids: readonly number[]): Array<{ correlation: string; updatedAt: string }> {
  const select = db.prepare('SELECT correlation_state, updated_at FROM coordination_deliveries WHERE id = ?');
  return ids.map((id) => {
    const row = select.get(id) as { correlation_state: string; updated_at: string };
    return { correlation: row.correlation_state, updatedAt: row.updated_at };
  });
}

describe('D13: an ambiguity group is written atomically', () => {
  it('fails before the first write and leaves the whole group untouched', async () => {
    const g = group(2);
    failUpdate(g.sqlite, g.rows[0]!.id);

    await expect(g.service.reconcile()).rejects.toThrow();

    expect(states(g.sqlite, g.rows.map((r) => r.id)).map((s) => s.correlation)).toEqual([
      'unmatched',
      'unmatched',
    ]);
    expect(changedEvents(g.sqlite)).toBe(0);
  });

  it('rolls the first member back when a later member fails', async () => {
    const g = group(2);
    const before = states(g.sqlite, g.rows.map((r) => r.id));
    failUpdate(g.sqlite, g.rows[1]!.id);

    await expect(g.service.reconcile()).rejects.toThrow();

    const after = states(g.sqlite, g.rows.map((r) => r.id));
    expect(after).toEqual(before);
    expect(changedEvents(g.sqlite)).toBe(0);
  });

  it('settles the whole group on the next pass after a failed one', async () => {
    const g = group(2);
    failUpdate(g.sqlite, g.rows[1]!.id);
    await expect(g.service.reconcile()).rejects.toThrow();
    g.sqlite.exec(`DROP TRIGGER d13_fail_${g.rows[1]!.id}`);

    await g.service.reconcile();

    expect(states(g.sqlite, g.rows.map((r) => r.id)).map((s) => s.correlation)).toEqual([
      'ambiguous',
      'ambiguous',
    ]);
    expect(changedEvents(g.sqlite)).toBe(2);
  });

  it('writes nothing and publishes nothing when the group is already settled', async () => {
    const g = group(2);
    await g.service.reconcile();
    const settled = states(g.sqlite, g.rows.map((r) => r.id));

    await g.service.reconcile();
    await g.service.reconcile();

    expect(states(g.sqlite, g.rows.map((r) => r.id))).toEqual(settled);
    expect(settled.map((s) => s.correlation)).toEqual(['ambiguous', 'ambiguous']);
    expect(changedEvents(g.sqlite)).toBe(2);
  });

  it('writes no partial group while another writer holds the database', async () => {
    const g = group(2);
    const other = new Database(g.path);
    g.sqlite.pragma('busy_timeout = 0');
    other.pragma('busy_timeout = 0');
    other.exec('BEGIN IMMEDIATE');
    try {
      await expect(g.service.reconcile()).rejects.toThrow();
    } finally {
      other.exec('ROLLBACK');
      other.close();
    }

    expect(states(g.sqlite, g.rows.map((r) => r.id)).map((s) => s.correlation)).toEqual([
      'unmatched',
      'unmatched',
    ]);
    expect(changedEvents(g.sqlite)).toBe(0);

    await g.service.reconcile();
    expect(states(g.sqlite, g.rows.map((r) => r.id)).map((s) => s.correlation)).toEqual([
      'ambiguous',
      'ambiguous',
    ]);
  });

  it('refuses the whole group when a member generation no longer matches', () => {
    const g = group(2);
    const changed = g.deliveries.markCorrelationGroup(
      [
        { id: g.rows[0]!.id, generation: g.rows[0]!.attemptGeneration },
        { id: g.rows[1]!.id, generation: g.rows[1]!.attemptGeneration + 1 },
      ],
      'ambiguous',
      'observed',
    );

    expect(changed).toEqual([]);
    expect(states(g.sqlite, g.rows.map((r) => r.id)).map((s) => s.correlation)).toEqual([
      'unmatched',
      'unmatched',
    ]);
    expect(changedEvents(g.sqlite)).toBe(0);
  });

  it('publishes no matched state across a failure at every write boundary', async () => {
    for (const boundary of [0, 1, 2]) {
      const g = group(3);
      failUpdate(g.sqlite, g.rows[boundary]!.id);

      await expect(g.service.reconcile()).rejects.toThrow();

      expect(states(g.sqlite, g.rows.map((r) => r.id)).map((s) => s.correlation)).toEqual([
        'unmatched',
        'unmatched',
        'unmatched',
      ]);
      expect(changedEvents(g.sqlite)).toBe(0);

      g.sqlite.exec(`DROP TRIGGER d13_fail_${g.rows[boundary]!.id}`);
      await g.service.reconcile();
      expect(states(g.sqlite, g.rows.map((r) => r.id)).map((s) => s.correlation)).toEqual([
        'ambiguous',
        'ambiguous',
        'ambiguous',
      ]);
    }
  });

  it('never promotes the survivor of a partial group written by an older version', async () => {
    const g = group(2, { sessionRow: true });
    // The state the pre-fix loop could leave behind: one member recorded, one not.
    g.sqlite
      .prepare("UPDATE coordination_deliveries SET correlation_state = 'ambiguous' WHERE id = ?")
      .run(g.rows[0]!.id);

    await g.service.reconcile();

    expect(states(g.sqlite, g.rows.map((r) => r.id)).map((s) => s.correlation)).toEqual([
      'ambiguous',
      'unmatched',
    ]);
    expect(changedEvents(g.sqlite)).toBe(0);
  });

  it('applies the same protection to the inbox path', async () => {
    const g = group(2);
    failUpdate(g.sqlite, g.rows[1]!.id);

    expect(() =>
      g.service.correlateInbox({ sessionId: 'ses_a', body: PROMPT, ts: '2026-01-01T00:00:09.000Z' }),
    ).toThrow();

    expect(states(g.sqlite, g.rows.map((r) => r.id)).map((s) => s.correlation)).toEqual([
      'unmatched',
      'unmatched',
    ]);
    expect(changedEvents(g.sqlite)).toBe(0);
  });

  it('commits one outcome when two reconciliation passes overlap on one group', async () => {
    const g = group(2);

    await Promise.all([g.service.reconcile(), g.service.reconcile()]);

    expect(states(g.sqlite, g.rows.map((r) => r.id)).map((s) => s.correlation)).toEqual([
      'ambiguous',
      'ambiguous',
    ]);
    // One committed transition: two members, two events, nothing from the loser.
    expect(changedEvents(g.sqlite)).toBe(2);
  });

  it('refuses a pass whose group view another writer already settled', async () => {
    const g = group(2);

    // A reads the group as unmatched, then B (its own connection and service,
    // standing in for a second process) commits the group before A writes.
    const viewOfA = g.deliveries.reconciliationCandidates();
    expect(viewOfA.map((row) => row.correlationState)).toEqual(['unmatched', 'unmatched']);

    const other = openDatabase(g.path);
    const serviceB = new CoordinationCorrelationService(
      new CoordinationDeliveryRepository(other.sqlite),
      new ChatMessageRepository(other.sqlite),
      { read: async () => REGISTRY },
      new OpenCodeSessionRowReader(join(g.dir, 'absent.db')),
      new EventBus(other.sqlite),
    );
    await serviceB.reconcile();

    const writtenByA = g.deliveries.markCorrelationGroup(
      viewOfA.map((row) => ({ id: row.id, generation: row.attemptGeneration })),
      'ambiguous',
      'observed',
    );
    expect(writtenByA).toEqual([]);

    await g.service.reconcile();

    expect(states(g.sqlite, g.rows.map((r) => r.id)).map((s) => s.correlation)).toEqual([
      'ambiguous',
      'ambiguous',
    ]);
    expect(changedEvents(g.sqlite)).toBe(2);
    other.sqlite.close();
  });
});
