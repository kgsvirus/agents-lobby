import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { EventBus } from '../src/infrastructure/events/bus.js';
import { ChatMessageRepository } from '../src/modules/chat/infrastructure/message-repository.js';
import { CoordinationDeliveryRepository } from '../src/modules/coordination/infrastructure/delivery-repository.js';
import { OpenCodeSessionRowReader } from '../src/modules/coordination/infrastructure/opencode-session-rows.js';
import { CoordinationCorrelationService } from '../src/modules/coordination/application/correlation-service.js';
import { correlationKey } from '../src/modules/coordination/domain/correlation.js';
import { tempDir } from './helpers.js';

// Fixture time is in the past: reconstruction ignores a message younger than
// its age guard, so a future "now" would make every backfill test a no-op.
const T = '2026-01-01T00:00:00.000Z';
const REGISTRY = {
  boss: { session: 'ses_boss' },
  agents: [
    { name: 'A', session: 'ses_a' },
    { name: 'B', session: 'ses_b' },
  ],
};

function setup(ocPath?: string) {
  const dir = tempDir();
  const handle = openDatabase(join(dir, 'coord.db'));
  runMigrations(handle.db, migrationsFolder());
  const messages = new ChatMessageRepository(handle.sqlite);
  const deliveries = new CoordinationDeliveryRepository(handle.sqlite);
  const bus = new EventBus(handle.sqlite);
  const service = new CoordinationCorrelationService(
    deliveries,
    messages,
    { read: async () => REGISTRY },
    new OpenCodeSessionRowReader(ocPath ?? join(dir, 'absent-opencode.db')),
    bus,
  );
  return { dir, db: handle.sqlite, messages, deliveries, bus, service };
}

function message(db: Database.Database, to: string, text: string, state = 1, sender = 'boss'): number {
  db.prepare('INSERT INTO messages (ts, sender, receiver, body, delivery_state) VALUES (?, ?, ?, ?, ?)')
    .run(T, sender, to, text, state);
  return (db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id;
}

function delivery(
  repo: CoordinationDeliveryRepository,
  messageId: number,
  session: string,
  promptText: string,
) {
  return repo.insert({
    deliveryKey: `${messageId}:${session}`,
    messageId,
    sender: 'boss',
    recipient: session === 'ses_a' ? 'A' : 'B',
    recipientSession: session,
    channel: 'session',
    kind: 'message',
    transportState: 'accepted',
    transportConfidence: 'observed',
    correlationKey: correlationKey(session, promptText),
    now: T,
  });
}

function openCodeDb(rows: Array<{ id: string; session: string; text: string; at?: number }>): string {
  const dir = tempDir();
  const path = join(dir, 'opencode.db');
  const db = new Database(path);
  db.exec(
    'CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL)',
  );
  const insert = db.prepare('INSERT INTO session_message (id, session_id, type, data, time_created) VALUES (?, ?, ?, ?, ?)');
  for (const row of rows) insert.run(row.id, row.session, 'user', JSON.stringify({ text: row.text }), row.at ?? Date.parse(T));
  db.close();
  return path;
}

describe('P0.3 correlation and reconciliation', () => {
  it('correlates one exact inbox event to inbox with observed confidence', () => {
    const f = setup();
    const mid = message(f.db, 'A', 'hello');
    const row = delivery(f.deliveries, mid, 'ses_a', 'Boss: hello');
    f.service.correlateInbox({ sessionId: 'ses_a', body: 'Boss: hello', ts: T });
    const after = f.deliveries.findById(row.id)!;
    expect(after.transportState).toBe('inbox');
    expect(after.transportConfidence).toBe('observed');
    expect(after.inboxAt).toBe(T);
    expect(after.correlationState).toBe('matched');
    expect(after.correlationConfidence).toBe('observed');
    const events = f.db.prepare("SELECT type FROM events WHERE type='coordination.delivery_changed'").all();
    expect(events).toHaveLength(1);
  });

  it('marks multiple candidates ambiguous and advances none', () => {
    const f = setup();
    const m1 = message(f.db, 'A', 'hello');
    const m2 = message(f.db, 'A', 'hello');
    const a = delivery(f.deliveries, m1, 'ses_a', 'Boss: hello');
    const b = delivery(f.deliveries, m2, 'ses_a', 'Boss: hello');
    f.service.correlateInbox({ sessionId: 'ses_a', body: 'Boss: hello', ts: T });
    expect(f.deliveries.findById(a.id)?.transportState).toBe('accepted');
    expect(f.deliveries.findById(b.id)?.transportState).toBe('accepted');
    expect(f.deliveries.findById(a.id)?.correlationState).toBe('ambiguous');
    expect(f.deliveries.findById(b.id)?.correlationState).toBe('ambiguous');
  });

  it('ignores a duplicate inbox observation after the row is inbox', () => {
    const f = setup();
    const mid = message(f.db, 'A', 'hello');
    const row = delivery(f.deliveries, mid, 'ses_a', 'Boss: hello');
    f.service.correlateInbox({ sessionId: 'ses_a', body: 'Boss: hello', ts: T });
    const first = f.deliveries.findById(row.id)!;
    f.service.correlateInbox({ sessionId: 'ses_a', body: 'Boss: hello', ts: '2026-12-10T00:01:00.000Z' });
    expect(f.deliveries.findById(row.id)?.inboxAt).toBe(first.inboxAt);
  });

  it('correlates an expired delivery to inbox on an exact event', () => {
    const f = setup();
    const mid = message(f.db, 'A', 'hello');
    const row = delivery(f.deliveries, mid, 'ses_a', 'Boss: hello');
    f.db.prepare("UPDATE coordination_deliveries SET transport_state = 'expired' WHERE id = ?").run(row.id);
    f.service.correlateInbox({ sessionId: 'ses_a', body: 'Boss: hello', ts: T });
    expect(f.deliveries.findById(row.id)?.transportState).toBe('inbox');
  });

  it('correlates an exact session row as accepted with estimated confidence', async () => {
    const f = setup(openCodeDb([{ id: 'msg_1', session: 'ses_a', text: 'Boss: hello' }]));
    const mid = message(f.db, 'A', 'hello');
    const row = delivery(f.deliveries, mid, 'ses_a', 'Boss: hello');
    await f.service.reconcile();
    const after = f.deliveries.findById(row.id)!;
    expect(after.transportState).toBe('accepted');
    expect(after.inboxAt).toBeNull();
    expect(after.correlationState).toBe('matched');
    expect(after.correlationConfidence).toBe('estimated');
    expect(
      (f.db.prepare("SELECT COUNT(*) n FROM events WHERE type = 'message.delivery'").get() as { n: number }).n,
    ).toBe(0);
  });

  it('marks multiple session rows ambiguous', async () => {
    const f = setup(
      openCodeDb([
        { id: 'msg_1', session: 'ses_a', text: 'Boss: hello' },
        { id: 'msg_2', session: 'ses_a', text: 'Boss: hello' },
      ]),
    );
    const mid = message(f.db, 'A', 'hello');
    const row = delivery(f.deliveries, mid, 'ses_a', 'Boss: hello');
    await f.service.reconcile();
    expect(f.deliveries.findById(row.id)?.correlationState).toBe('ambiguous');
    expect(f.deliveries.findById(row.id)?.transportState).toBe('accepted');
  });

  it('reconstructs missing rows from the message projection', async () => {
    const f = setup();
    const accepted = message(f.db, 'A', 'accepted', 1);
    const dead = message(f.db, 'A', 'dead', 2);
    const unknown = message(f.db, 'A', 'unknown', 3);
    const archive = message(f.db, 'human', 'archive', 1);
    await f.service.reconcile();
    expect(f.deliveries.listByMessage(accepted)[0]).toMatchObject({ transportState: 'accepted', channel: 'session' });
    expect(f.deliveries.listByMessage(dead)[0]).toMatchObject({ transportState: 'dead', deadCause: 'attempt_cap' });
    expect(f.deliveries.listByMessage(unknown)[0]).toMatchObject({ transportState: 'outcome_unknown' });
    expect(f.deliveries.listByMessage(unknown)[0]?.unknownSince).not.toBeNull();
    expect(f.deliveries.listByMessage(archive)[0]).toMatchObject({ transportState: 'accepted', channel: 'archive' });
  });

  it('reconstructs a partial fan-out and stays idempotent under repeated and concurrent reconcile', async () => {
    const f = setup();
    const mid = message(f.db, 'A, B', 'hello', 0);
    const existing = delivery(f.deliveries, mid, 'ses_a', 'Boss: hello');
    await Promise.all([f.service.reconcile(), f.service.reconcile()]);
    await f.service.reconcile();
    const rows = f.deliveries.listByMessage(mid);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === existing.id)?.transportState).toBe('accepted');
    expect(rows.find((r) => r.recipientSession === 'ses_b')?.transportState).toBe('outcome_unknown');
    expect((f.db.prepare('SELECT delivery_state FROM messages WHERE id = ?').get(mid) as { delivery_state: number }).delivery_state).toBe(0);
  });

  it('deduplicates duplicate registry entries that share a session', async () => {
    const f = setup();
    const mid = message(f.db, 'A', 'hello', 1);
    const service = new CoordinationCorrelationService(
      f.deliveries,
      f.messages,
      { read: async () => ({ boss: null, agents: [{ name: 'A', session: 'ses_a' }, { name: 'A', session: 'ses_a' }] }) },
      new OpenCodeSessionRowReader(join(f.dir, 'absent.db')),
      f.bus,
    );
    await service.reconcile();
    expect(f.deliveries.listByMessage(mid)).toHaveLength(1);
  });

  it('ignores an inbox body that matches no delivery', () => {
    const f = setup();
    const mid = message(f.db, 'A', 'hello');
    const row = delivery(f.deliveries, mid, 'ses_a', 'Boss: hello');
    f.service.correlateInbox({ sessionId: 'ses_a', body: 'Boss: other', ts: T });
    expect(f.deliveries.findById(row.id)?.transportState).toBe('accepted');
    expect(f.deliveries.findById(row.id)?.correlationState).toBe('unmatched');
  });

  it('backfills a missing correlation key from the message before session-row matching', async () => {
    const f = setup(openCodeDb([{ id: 'msg_1', session: 'ses_a', text: 'Boss: hello' }]));
    const mid = message(f.db, 'A', 'hello');
    const row = f.deliveries.insert({
      deliveryKey: `${mid}:ses_a`,
      messageId: mid,
      sender: 'boss',
      recipient: 'A',
      recipientSession: 'ses_a',
      channel: 'session',
      kind: 'message',
      transportState: 'accepted',
      transportConfidence: 'observed',
      now: T,
    });
    expect(row.correlationKey).toBeNull();
    await f.service.reconcile();
    const after = f.deliveries.findById(row.id)!;
    expect(after.correlationKey).not.toBeNull();
    expect(after.correlationState).toBe('matched');
    expect(after.correlationConfidence).toBe('estimated');
  });

  it('correlates the right delivery in a two-message backlog', () => {
    const f = setup();
    const first = message(f.db, 'A', 'first');
    const second = message(f.db, 'A', 'second');
    const a = delivery(f.deliveries, first, 'ses_a', 'Boss: first');
    const b = delivery(f.deliveries, second, 'ses_a', 'Boss: second');
    f.service.correlateInbox({ sessionId: 'ses_a', body: 'Boss: second', ts: T });
    expect(f.deliveries.findById(a.id)?.transportState).toBe('accepted');
    expect(f.deliveries.findById(b.id)?.transportState).toBe('inbox');
  });

  it('exposes the per-session pending count in FIFO order and decreases on inbox', () => {
    const f = setup();
    const first = message(f.db, 'A', 'first');
    const second = message(f.db, 'A', 'second');
    const a = delivery(f.deliveries, first, 'ses_a', 'Boss: first');
    const b = delivery(f.deliveries, second, 'ses_a', 'Boss: second');
    expect(f.deliveries.pendingForSession('ses_a').map((r) => r.id)).toEqual([a.id, b.id]);
    f.service.correlateInbox({ sessionId: 'ses_a', body: 'Boss: first', ts: T });
    expect(f.deliveries.pendingForSession('ses_a').map((r) => r.id)).toEqual([b.id]);
  });

  it('rejects a stale generation update', () => {
    const f = setup();
    const mid = message(f.db, 'A', 'hello');
    const row = delivery(f.deliveries, mid, 'ses_a', 'Boss: hello');
    expect(f.deliveries.markInbox(row.id, 2, 'evt', T)).toBeNull();
    expect(f.deliveries.findById(row.id)?.transportState).toBe('accepted');
  });

  it('does not mark an unresolvable message zero-intended', async () => {
    const f = setup();
    const mid = message(f.db, 'ghost', 'hello', 1);
    await f.service.reconcile();
    expect(f.deliveries.listByMessage(mid)).toHaveLength(0);
    expect((f.db.prepare('SELECT delivery_state FROM messages WHERE id = ?').get(mid) as { delivery_state: number }).delivery_state).toBe(1);
  });

  it('does not advance created, sending, expired, failed, dead, cancelled or superseded deliveries', async () => {
    const f = setup();
    const states = ['created', 'sending', 'expired', 'failed', 'dead', 'cancelled', 'superseded'] as const;
    const rows = states.map((state) => {
      const mid = message(f.db, 'A', `body-${state}`, 0);
      return f.deliveries.insert({
        deliveryKey: `${mid}:ses_a`,
        messageId: mid,
        sender: 'boss',
        recipient: 'A',
        recipientSession: 'ses_a',
        channel: 'session',
        kind: 'message',
        transportState: state,
        transportConfidence: state === 'created' || state === 'sending' ? 'observed' : 'estimated',
        deadCause: state === 'dead' ? 'attempt_cap' : null,
        now: T,
      });
    });
    await f.service.reconcile();
    for (const [i, row] of rows.entries()) {
      expect(f.deliveries.findById(row.id)?.transportState).toBe(states[i]);
    }
  });
});
