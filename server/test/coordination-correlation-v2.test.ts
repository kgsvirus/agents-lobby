// P0.3 v2 regression tests: event idempotence (BL-1), the reconstruction plus
// session-row intersection (BL-2), inbox replay safety, and the reconstruction
// race guards.
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { EventBus } from '../src/infrastructure/events/bus.js';
import { ChatMessageRepository } from '../src/modules/chat/infrastructure/message-repository.js';
import { CoordinationDeliveryRepository } from '../src/modules/coordination/infrastructure/delivery-repository.js';
import { CoordinationDeliveryService } from '../src/modules/coordination/application/delivery-service.js';
import { CoordinationCorrelationService } from '../src/modules/coordination/application/correlation-service.js';
import { OpenCodeSessionRowReader } from '../src/modules/coordination/infrastructure/opencode-session-rows.js';
import { correlationKey } from '../src/modules/coordination/domain/correlation.js';
import { tempDir } from './helpers.js';
import { exampleRegistry, fakeOpenCode, fakeRegistry, makeChatFixture } from './chat-fakes.js';

const OLD = '2026-01-01T00:00:00.000Z';
const SENTINEL = '2000-01-01T00:00:00.000Z';

const REGISTRY = {
  boss: { session: 'ses_boss' },
  agents: [
    { name: 'A', session: 'ses_a' },
    { name: 'B', session: 'ses_b' },
  ],
};

type Row = { id: string; session: string; text: string; at?: string };

function openCodeDb(rows: Row[]): string {
  const dir = tempDir();
  const path = join(dir, 'opencode.db');
  const db = new Database(path);
  db.exec(
    'CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, time_created INTEGER NOT NULL)',
  );
  const insert = db.prepare(
    'INSERT INTO session_message (id, session_id, type, data, time_created) VALUES (?, ?, ?, ?, ?)',
  );
  for (const row of rows) {
    insert.run(row.id, row.session, 'user', JSON.stringify({ text: row.text }), Date.parse(row.at ?? OLD));
  }
  db.close();
  return path;
}

function setup(rows: Row[] = []) {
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
    new OpenCodeSessionRowReader(rows.length === 0 ? join(dir, 'absent.db') : openCodeDb(rows)),
    bus,
  );
  return { dir, sqlite: handle.sqlite, messages, deliveries, bus, service };
}

function message(
  db: Database.Database,
  to: string,
  text: string,
  options: { ts?: string; state?: number; sender?: string } = {},
): number {
  db.prepare('INSERT INTO messages (ts, sender, receiver, body, delivery_state) VALUES (?, ?, ?, ?, ?)').run(
    options.ts ?? OLD,
    options.sender ?? 'boss',
    to,
    text,
    options.state ?? 1,
  );
  return (db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id;
}

function delivery(
  repo: CoordinationDeliveryRepository,
  messageId: number,
  session: string,
  promptText: string,
  options: { createdAt?: string } = {},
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
    now: options.createdAt ?? OLD,
  });
}

function changedCount(db: Database.Database): number {
  return (db.prepare("SELECT COUNT(*) n FROM events WHERE type = 'coordination.delivery_changed'").get() as {
    n: number;
  }).n;
}

function stateOf(
  db: Database.Database,
  table: 'coordination_deliveries',
  id: number,
): { transport_state: string; correlation_state: string; correlation_confidence: string | null; inbox_at: string | null; updated_at: string } {
  return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as {
    transport_state: string;
    correlation_state: string;
    correlation_confidence: string | null;
    inbox_at: string | null;
    updated_at: string;
  };
}

describe('BL-1: correlation transitions and events are idempotent', () => {
  it('emits one event for a matched row and nothing on later passes', async () => {
    const f = setup([{ id: 'm1', session: 'ses_a', text: 'Boss: hello', at: OLD }]);
    const mid = message(f.sqlite, 'A', 'hello');
    const row = delivery(f.deliveries, mid, 'ses_a', 'Boss: hello');

    await f.service.reconcile();
    expect(f.deliveries.findById(row.id)!.correlationState).toBe('matched');
    expect(changedCount(f.sqlite)).toBe(1);

    f.sqlite.prepare('UPDATE coordination_deliveries SET updated_at = ? WHERE id = ?').run(SENTINEL, row.id);
    await f.service.reconcile();
    await f.service.reconcile();

    expect(changedCount(f.sqlite)).toBe(1);
    expect(stateOf(f.sqlite, 'coordination_deliveries', row.id).updated_at).toBe(SENTINEL);
  });

  it('emits one event for an ambiguous pair and nothing on later passes', async () => {
    const f = setup([
      { id: 'm1', session: 'ses_a', text: 'Boss: hello', at: OLD },
      { id: 'm2', session: 'ses_a', text: 'Boss: hello', at: OLD },
    ]);
    const mid = message(f.sqlite, 'A', 'hello');
    const row = delivery(f.deliveries, mid, 'ses_a', 'Boss: hello');

    await f.service.reconcile();
    expect(f.deliveries.findById(row.id)!.correlationState).toBe('ambiguous');
    expect(changedCount(f.sqlite)).toBe(1);

    f.sqlite.prepare('UPDATE coordination_deliveries SET updated_at = ? WHERE id = ?').run(SENTINEL, row.id);
    await f.service.reconcile();
    await f.service.reconcile();

    expect(changedCount(f.sqlite)).toBe(1);
    expect(stateOf(f.sqlite, 'coordination_deliveries', row.id).updated_at).toBe(SENTINEL);
  });

  it('emits no duplicate event under concurrent reconciliation', async () => {
    const f = setup([{ id: 'm1', session: 'ses_a', text: 'Boss: hello', at: OLD }]);
    const mid = message(f.sqlite, 'A', 'hello');
    const row = delivery(f.deliveries, mid, 'ses_a', 'Boss: hello');

    await Promise.all([f.service.reconcile(), f.service.reconcile(), f.service.reconcile()]);

    expect(changedCount(f.sqlite)).toBe(1);
    expect(f.deliveries.findById(row.id)!.correlationState).toBe('matched');
  });

  it('refuses a stale generation without writing or publishing', () => {
    const f = setup();
    const mid = message(f.sqlite, 'A', 'hello');
    const row = delivery(f.deliveries, mid, 'ses_a', 'Boss: hello');

    expect(f.deliveries.markCorrelation(row.id, row.attemptGeneration + 1, 'matched', 'estimated')).toBeNull();
    expect(changedCount(f.sqlite)).toBe(0);
    const current = stateOf(f.sqlite, 'coordination_deliveries', row.id);
    expect(current.correlation_state).toBe('unmatched');
    expect(current.updated_at).toBe(OLD);
  });

  it('refuses a no-op update that targets the state the row already has', () => {
    const f = setup();
    const mid = message(f.sqlite, 'A', 'hello');
    const row = delivery(f.deliveries, mid, 'ses_a', 'Boss: hello');

    const first = f.deliveries.markCorrelation(row.id, row.attemptGeneration, 'matched', 'estimated');
    expect(first).not.toBeNull();
    f.sqlite.prepare('UPDATE coordination_deliveries SET updated_at = ? WHERE id = ?').run(SENTINEL, row.id);

    const second = f.deliveries.markCorrelation(row.id, row.attemptGeneration, 'matched', 'estimated');

    expect(second).toBeNull();
    expect(stateOf(f.sqlite, 'coordination_deliveries', row.id).updated_at).toBe(SENTINEL);
  });

  it('does not re-select a settled row as a candidate', async () => {
    const f = setup([{ id: 'm1', session: 'ses_a', text: 'Boss: hello', at: OLD }]);
    const mid = message(f.sqlite, 'A', 'hello');
    delivery(f.deliveries, mid, 'ses_a', 'Boss: hello');

    await f.service.reconcile();
    expect(f.deliveries.reconciliationCandidates()).toHaveLength(0);
  });
});

describe('BL-2: a reconstructed row correlates its pre-existing session row', () => {
  it('reaches matched/estimated from a session row older than the reconcile', async () => {
    const f = setup([{ id: 'm1', session: 'ses_a', text: 'Boss: hello', at: '2026-01-01T00:00:01.000Z' }]);
    const mid = message(f.sqlite, 'A', 'hello');

    await f.service.reconcile();

    const rows = f.deliveries.listByMessage(mid);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.correlationState).toBe('matched');
    expect(row.correlationConfidence).toBe('estimated');
    expect(row.transportState).toBe('accepted');
    expect(row.transportConfidence).toBe('observed');
    expect(row.inboxAt).toBeNull();
    expect(changedCount(f.sqlite)).toBe(1);
    expect(
      (f.sqlite.prepare("SELECT COUNT(*) n FROM events WHERE type = 'message.delivery'").get() as { n: number }).n,
    ).toBe(0);

    await f.service.reconcile();
    expect(changedCount(f.sqlite)).toBe(1);
    expect(f.deliveries.listByMessage(mid)).toHaveLength(1);
  });

  it('does not match unrelated historical session rows', async () => {
    const f = setup([
      { id: 'm1', session: 'ses_a', text: 'Boss: other', at: '2026-01-01T00:00:01.000Z' },
      { id: 'm2', session: 'ses_b', text: 'Boss: hello', at: '2026-01-01T00:00:01.000Z' },
      { id: 'm3', session: 'ses_a', text: 'Boss: hello', at: '2025-12-31T23:00:00.000Z' },
    ]);
    const mid = message(f.sqlite, 'A', 'hello');

    await f.service.reconcile();

    const row = f.deliveries.listByMessage(mid)[0]!;
    expect(row.transportState).toBe('accepted');
    expect(row.correlationState).toBe('unmatched');
    expect(changedCount(f.sqlite)).toBe(0);
  });
});

describe('inbox observation replay safety', () => {
  it('is idempotent for a repeated observation', () => {
    const f = setup();
    const mid = message(f.sqlite, 'A', 'hello', { ts: '2026-01-01T00:00:00.000Z' });
    const row = delivery(f.deliveries, mid, 'ses_a', 'Boss: hello', { createdAt: '2026-01-01T00:00:00.000Z' });

    f.service.correlateInbox({ sessionId: 'ses_a', body: 'Boss: hello', ts: '2026-01-01T00:00:05.000Z' });
    const first = stateOf(f.sqlite, 'coordination_deliveries', row.id);
    expect(first.transport_state).toBe('inbox');
    expect(changedCount(f.sqlite)).toBe(1);

    f.service.correlateInbox({ sessionId: 'ses_a', body: 'Boss: hello', ts: '2026-01-01T00:00:05.000Z' });
    f.service.correlateInbox({ sessionId: 'ses_a', body: 'Boss: hello', ts: '2026-02-01T00:00:00.000Z' });
    expect(changedCount(f.sqlite)).toBe(1);
    expect(stateOf(f.sqlite, 'coordination_deliveries', row.id).inbox_at).toBe(first.inbox_at);
  });

  it('cannot advance a newer delivery with identical prompt text', () => {
    const f = setup();
    const first = message(f.sqlite, 'A', 'hello', { ts: '2026-01-01T00:00:00.000Z' });
    const older = delivery(f.deliveries, first, 'ses_a', 'Boss: hello', { createdAt: '2026-01-01T00:00:00.000Z' });
    f.service.correlateInbox({ sessionId: 'ses_a', body: 'Boss: hello', ts: '2026-01-01T00:00:05.000Z' });
    expect(stateOf(f.sqlite, 'coordination_deliveries', older.id).transport_state).toBe('inbox');

    const second = message(f.sqlite, 'A', 'hello', { ts: '2026-01-02T00:00:00.000Z' });
    const newer = delivery(f.deliveries, second, 'ses_a', 'Boss: hello', { createdAt: '2026-01-02T00:00:00.000Z' });

    f.service.correlateInbox({ sessionId: 'ses_a', body: 'Boss: hello', ts: '2026-01-01T00:00:05.000Z' });

    const after = stateOf(f.sqlite, 'coordination_deliveries', newer.id);
    expect(after.transport_state).toBe('accepted');
    expect(after.inbox_at).toBeNull();
    expect(after.correlation_state).toBe('unmatched');
    expect(changedCount(f.sqlite)).toBe(1);
  });

  it('treats two pending identical deliveries as ambiguous and advances neither', () => {
    const f = setup();
    const a = message(f.sqlite, 'A', 'hello', { ts: '2026-01-01T00:00:00.000Z' });
    const b = message(f.sqlite, 'A', 'hello', { ts: '2026-01-01T00:00:01.000Z' });
    const rowA = delivery(f.deliveries, a, 'ses_a', 'Boss: hello', { createdAt: '2026-01-01T00:00:00.000Z' });
    const rowB = delivery(f.deliveries, b, 'ses_a', 'Boss: hello', { createdAt: '2026-01-01T00:00:01.000Z' });

    f.service.correlateInbox({ sessionId: 'ses_a', body: 'Boss: hello', ts: '2026-01-01T00:00:09.000Z' });

    expect(stateOf(f.sqlite, 'coordination_deliveries', rowA.id).transport_state).toBe('accepted');
    expect(stateOf(f.sqlite, 'coordination_deliveries', rowB.id).transport_state).toBe('accepted');
    expect(stateOf(f.sqlite, 'coordination_deliveries', rowA.id).correlation_state).toBe('ambiguous');
    expect(stateOf(f.sqlite, 'coordination_deliveries', rowB.id).correlation_state).toBe('ambiguous');
  });

  it('scopes the observation to its own session', () => {
    const f = setup();
    const a = message(f.sqlite, 'A', 'hello', { ts: OLD });
    const b = message(f.sqlite, 'B', 'hello', { ts: OLD });
    const rowA = delivery(f.deliveries, a, 'ses_a', 'Boss: hello');
    const rowB = delivery(f.deliveries, b, 'ses_b', 'Boss: hello');

    f.service.correlateInbox({ sessionId: 'ses_a', body: 'Boss: hello', ts: '2026-01-01T00:00:05.000Z' });

    expect(stateOf(f.sqlite, 'coordination_deliveries', rowA.id).transport_state).toBe('inbox');
    expect(stateOf(f.sqlite, 'coordination_deliveries', rowB.id).transport_state).toBe('accepted');
  });

  it('fails closed when the observation carries no usable timestamp', () => {
    const f = setup();
    const mid = message(f.sqlite, 'A', 'hello', { ts: OLD });
    const row = delivery(f.deliveries, mid, 'ses_a', 'Boss: hello');

    f.service.correlateInbox({ sessionId: 'ses_a', body: 'Boss: hello', ts: 'not-a-time' });

    expect(stateOf(f.sqlite, 'coordination_deliveries', row.id).transport_state).toBe('accepted');
    expect(changedCount(f.sqlite)).toBe(0);
  });
});

describe('reconstruction race guards', () => {
  it('does not reconstruct a message younger than the guard', async () => {
    const f = setup();
    const fresh = message(f.sqlite, 'A', 'fresh', { ts: new Date().toISOString(), state: 0 });
    const old = message(f.sqlite, 'A', 'old', { ts: OLD, state: 0 });

    await f.service.reconcile();

    expect(f.deliveries.listByMessage(fresh)).toHaveLength(0);
    expect(f.deliveries.listByMessage(old)).toHaveLength(1);
  });

  it('reuses an existing row on a unique conflict and never prompts twice', async () => {
    const f = setup();
    const mid = message(f.sqlite, 'A', 'hello');
    const existing = f.deliveries.insert({
      deliveryKey: `${mid}:ses_a`,
      messageId: mid,
      sender: 'boss',
      recipient: 'A',
      recipientSession: 'ses_a',
      channel: 'session',
      kind: 'message',
      transportState: 'outcome_unknown',
      transportConfidence: 'estimated',
      correlationKey: correlationKey('ses_a', 'Boss: hello'),
      now: OLD,
    });

    const opencode = fakeOpenCode();
    const service = new CoordinationDeliveryService(f.deliveries, opencode.integration.prompts, f.bus);

    const handles = service.record({
      messageId: mid,
      sender: 'boss',
      recipients: [{ name: 'A', session: 'ses_a' }],
      human: false,
      text: 'hello',
      promptText: 'Boss: hello',
    });

    expect(handles).toHaveLength(1);
    expect(handles[0]!.id).toBe(existing.id);
    expect(f.deliveries.listByMessage(mid)).toHaveLength(1);

    const result = await service.dispatch(handles[0]!, 'Boss: hello');
    expect(result).toEqual({ state: 'skipped', errorCode: 'not_claimable' });
    expect(opencode.promptCalls).toHaveLength(0);
    expect(f.deliveries.findById(existing.id)!.transportState).toBe('outcome_unknown');
  });

  it('prompts once on the normal path', async () => {
    const f = setup();
    const mid = message(f.sqlite, 'A', 'hello');
    const opencode = fakeOpenCode();
    const service = new CoordinationDeliveryService(f.deliveries, opencode.integration.prompts, f.bus);

    const handles = service.record({
      messageId: mid,
      sender: 'boss',
      recipients: [{ name: 'A', session: 'ses_a' }],
      human: false,
      text: 'hello',
      promptText: 'Boss: hello',
    });
    const result = await service.dispatch(handles[0]!, 'Boss: hello');

    expect(result.state).toBe('accepted');
    expect(opencode.promptCalls).toHaveLength(1);
    expect(f.deliveries.listByMessage(mid)).toHaveLength(1);
  });
});

describe('OPS-07: reconcile reads and database opens', () => {
  it('reads existing delivery keys once and opens the session-row DB once for all candidates', async () => {
    const f = setup();
    const a = message(f.sqlite, 'A', 'hello');
    const b = message(f.sqlite, 'B', 'hello');
    delivery(f.deliveries, a, 'ses_a', 'Boss: hello');
    delivery(f.deliveries, b, 'ses_b', 'Boss: hello');

    let keyReads = 0;
    const original = (f.deliveries as unknown as { deliveryKeysByMessage?: () => unknown })
      .deliveryKeysByMessage;
    (f.deliveries as unknown as { deliveryKeysByMessage: () => unknown }).deliveryKeysByMessage = () => {
      keyReads += 1;
      return original === undefined ? new Map() : original.call(f.deliveries);
    };
    let opens = 0;
    const requested: string[] = [];
    const reader = {
      recentUserRows() {
        opens += 1;
        return [];
      },
      recentUserRowsBatch(requests: Array<{ sessionId: string }>) {
        opens += 1;
        requested.push(...requests.map((request) => request.sessionId));
        return requests.map(() => []);
      },
    };
    const service = new CoordinationCorrelationService(
      f.deliveries,
      f.messages,
      { read: async () => REGISTRY },
      reader as never,
      f.bus,
    );

    await service.reconcile();

    expect(keyReads).toBe(1);
    expect(opens).toBe(1);
    expect(requested.sort()).toEqual(['ses_a', 'ses_b']);
  });
});

describe('correlation key persistence', () => {
  it('persists the key of the exact prompt the send path dispatched', async () => {
    const f = makeChatFixture(fakeRegistry(exampleRegistry()), fakeOpenCode(), undefined, true);

    await f.service.sendMessage({ to: 'all', message: 'status' });

    const rows = f.deliveries!.listByMessage(1);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const call = f.opencode.promptCalls.find((c) => c.sessionId === row.recipientSession);
      expect(call).toBeDefined();
      expect(row.correlationKey).toBe(correlationKey(row.recipientSession!, call!.text));
      expect(row.correlationKey).toHaveLength(64);
    }
    expect(rows[0]!.correlationKey).not.toBe(rows[1]!.correlationKey);
  });
});

describe('conservative recovery semantics', () => {
  it('does not promote an expired delivery from a session row', async () => {
    const f = setup([{ id: 'm1', session: 'ses_a', text: 'Boss: hello', at: '2026-01-01T00:00:01.000Z' }]);
    const mid = message(f.sqlite, 'A', 'hello');
    const row = f.deliveries.insert({
      deliveryKey: `${mid}:ses_a`,
      messageId: mid,
      sender: 'boss',
      recipient: 'A',
      recipientSession: 'ses_a',
      channel: 'session',
      kind: 'message',
      transportState: 'expired',
      transportConfidence: 'estimated',
      correlationKey: correlationKey('ses_a', 'Boss: hello'),
      now: OLD,
    });

    await f.service.reconcile();

    const after = stateOf(f.sqlite, 'coordination_deliveries', row.id);
    expect(after.transport_state).toBe('expired');
    expect(after.correlation_state).toBe('unmatched');
    expect(changedCount(f.sqlite)).toBe(0);
  });

  it('reconstructs an archive row as accepted for states 0 and 3', async () => {
    const f = setup();
    const unknownZero = message(f.sqlite, 'human', 'peer hello', { state: 0, sender: 'greg' });
    const unknownThree = message(f.sqlite, 'human', 'peer again', { state: 3, sender: 'greg' });

    await f.service.reconcile();

    for (const id of [unknownZero, unknownThree]) {
      const row = f.deliveries.listByMessage(id)[0]!;
      expect(row.channel).toBe('archive');
      expect(row.transportState).toBe('accepted');
    }
  });

  it('refuses a stale generation on the correlation-key backfill', () => {
    const f = setup();
    const mid = message(f.sqlite, 'A', 'hello');
    const row = delivery(f.deliveries, mid, 'ses_a', 'Boss: hello');

    expect(f.deliveries.setCorrelationKey(row.id, row.attemptGeneration + 1, 'x'.repeat(64))).toBeNull();
    expect(f.deliveries.findById(row.id)!.correlationKey).toBe(correlationKey('ses_a', 'Boss: hello'));
  });
});

describe('durability across restart and a busy database', () => {
  it('does not re-emit after a restart proves the settled state is durable', async () => {
    const f = setup([{ id: 'm1', session: 'ses_a', text: 'Boss: hello', at: '2026-01-01T00:00:01.000Z' }]);
    const mid = message(f.sqlite, 'A', 'hello');
    await f.service.reconcile();
    expect(changedCount(f.sqlite)).toBe(1);

    // A new process opens the same database: a fresh connection and service.
    const reopened = openDatabase(join(f.dir, 'coord.db'));
    const restarted = new CoordinationCorrelationService(
      new CoordinationDeliveryRepository(reopened.sqlite),
      new ChatMessageRepository(reopened.sqlite),
      { read: async () => REGISTRY },
      new OpenCodeSessionRowReader(join(f.dir, 'absent.db')),
      new EventBus(reopened.sqlite),
    );
    await restarted.reconcile();

    const rows = new CoordinationDeliveryRepository(reopened.sqlite).listByMessage(mid);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.correlationState).toBe('matched');
    expect(changedCount(reopened.sqlite)).toBe(1);
    reopened.sqlite.close();
  });

  it('fails a blocked reconciliation write and succeeds on retry', () => {
    const f = setup();
    const mid = message(f.sqlite, 'A', 'hello');
    const row = delivery(f.deliveries, mid, 'ses_a', 'Boss: hello');

    const other = new Database(join(f.dir, 'coord.db'));
    f.sqlite.pragma('busy_timeout = 0');
    other.pragma('busy_timeout = 0');
    other.exec('BEGIN IMMEDIATE');
    try {
      let code: string | undefined;
      try {
        f.deliveries.markCorrelation(row.id, row.attemptGeneration, 'matched', 'estimated');
      } catch (err) {
        code = (err as { code?: string }).code;
      }
      expect(code).toBe('SQLITE_BUSY');
    } finally {
      other.exec('ROLLBACK');
      other.close();
    }

    expect(stateOf(f.sqlite, 'coordination_deliveries', row.id).correlation_state).toBe('unmatched');
    expect(f.deliveries.markCorrelation(row.id, row.attemptGeneration, 'matched', 'estimated')).not.toBeNull();
  });
});
