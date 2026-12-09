import { describe, expect, it } from 'vitest';
import { exampleRegistry, fakeOpenCode, fakeRegistry, makeChatFixture } from './chat-fakes.js';
import { CoordinationDeliveryService } from '../src/modules/coordination/application/delivery-service.js';
import type { DeliveryRepository } from '../src/modules/coordination/application/ports.js';

const registry = fakeRegistry(exampleRegistry());

const ALLOWLIST = {
  human: ['boss', 'coordinator', 'developer'],
  boss: ['human', 'coordinator', 'developer'],
  coordinator: ['human', 'boss', 'developer'],
  developer: ['human', 'boss', 'coordinator'],
};

const peerRegistry = fakeRegistry({
  serverUrl: null,
  boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
  agents: [
    { name: 'ruben', project: 'TaskFlow', session: 'ses_ruben', role: 'coordinator' },
    { name: 'greg', project: 'TaskFlow', session: 'ses_greg', role: 'coordinator' },
    { name: 'taskflow', project: 'TaskFlow', session: 'ses_taskflow', role: 'developer' },
  ],
});

const peer = (name: string, extra: Record<string, unknown> = {}) => ({
  to: 'boss',
  message: 'hello',
  from: name,
  authenticated: true,
  messageId: 'msg_1',
  ...extra,
});

function messages(f: ReturnType<typeof makeChatFixture>) {
  return f.store.query({ view: 'all', after: 0, before: 0, limit: 500, agents: [] }).rows;
}

function eventTypes(f: ReturnType<typeof makeChatFixture>): string[] {
  return (f.sqlite.prepare('SELECT type FROM events ORDER BY id').all() as Array<{ type: string }>).map((r) => r.type);
}

describe('P0.2 delivery recording and dispatch', () => {
  it('persists the message and one delivery per prompted session before dispatch', async () => {
    const f = makeChatFixture(registry, fakeOpenCode(), undefined, true);
    const counts: Array<{ messages: number; deliveries: number }> = [];
    f.opencode.onPrompt = () => {
      counts.push({
        messages: (f.sqlite.prepare('SELECT COUNT(*) n FROM messages').get() as { n: number }).n,
        deliveries: (f.sqlite.prepare('SELECT COUNT(*) n FROM coordination_deliveries').get() as { n: number }).n,
      });
    };
    const result = await f.service.sendMessage({ to: 'all', message: 'status' });
    expect(result).toEqual({ sent: ['taskflow', 'immigapp'], skipped: [] });
    expect(counts).toEqual([
      { messages: 1, deliveries: 2 },
      { messages: 1, deliveries: 2 },
    ]);
    const rows = f.deliveries!.listByMessage(1);
    expect(rows.map((r) => r.deliveryKey).sort()).toEqual(['1:ses_immigapp', '1:ses_taskflow']);
    expect(rows.map((r) => r.transportState)).toEqual(['accepted', 'accepted']);
    expect((f.sqlite.prepare('SELECT delivery_state FROM messages WHERE id = 1').get() as { delivery_state: number }).delivery_state).toBe(1);
    expect(eventTypes(f)).toEqual(
      expect.arrayContaining(['message.created', 'coordination.delivery_changed', 'message.delivery']),
    );
  });

  it('records a partial fan-out as mixed terminal, never as a full skip', async () => {
    const f = makeChatFixture(registry, fakeOpenCode(), undefined, true);
    f.opencode.promptOutcome.set('ses_immigapp', 'upstream-error');
    const result = await f.service.sendMessage({ to: 'all', message: 'x' });
    expect(result).toEqual({ sent: ['taskflow'], skipped: ['immigapp'] });
    const rows = f.deliveries!.listByMessage(1);
    expect(rows.find((r) => r.recipient === 'taskflow')?.transportState).toBe('accepted');
    expect(rows.find((r) => r.recipient === 'immigapp')?.transportState).toBe('failed');
    expect((f.sqlite.prepare('SELECT delivery_state FROM messages WHERE id = 1').get() as { delivery_state: number }).delivery_state).toBe(3);
    expect(messages(f)[0]?.to).toBe('taskflow, immigapp');
  });

  it('saves the message even when every prompt fails', async () => {
    const f = makeChatFixture(registry, fakeOpenCode(), undefined, true);
    f.opencode.promptOutcome.set('ses_taskflow', 'upstream-error');
    f.opencode.promptOutcome.set('ses_immigapp', 'upstream-error');
    const result = await f.service.sendMessage({ to: 'all', message: 'x' });
    expect(result).toEqual({ sent: [], skipped: ['taskflow', 'immigapp'] });
    expect(messages(f)).toHaveLength(1);
    expect(messages(f)[0]?.to).toBe('taskflow, immigapp');
    expect((f.sqlite.prepare('SELECT delivery_state FROM messages WHERE id = 1').get() as { delivery_state: number }).delivery_state).toBe(2);
    expect(f.deliveries!.listByMessage(1).every((r) => r.transportState === 'failed')).toBe(true);
  });

  it('records a timeout as outcome_unknown, not as a success or a refusal', async () => {
    const f = makeChatFixture(registry, fakeOpenCode(), undefined, true);
    f.opencode.promptOutcome.set('ses_taskflow', 'timeout');
    const result = await f.service.sendMessage({ to: 'all', message: 'x' });
    expect(result).toEqual({ sent: ['immigapp'], skipped: [], pending: ['taskflow'] });
    const row = f.deliveries!.listByMessage(1).find((r) => r.recipient === 'taskflow');
    expect(row?.transportState).toBe('outcome_unknown');
    expect(row?.unknownSince).not.toBeNull();
    expect((f.sqlite.prepare('SELECT delivery_state FROM messages WHERE id = 1').get() as { delivery_state: number }).delivery_state).toBe(0);
  });

  it('deduplicates registry entries that share one session', async () => {
    const twins = fakeRegistry({
      serverUrl: null,
      boss: null,
      agents: [
        { name: 'twins', project: 'One', session: 'ses_t1' },
        { name: 'twins', project: 'Two', session: 'ses_t1' },
      ],
    });
    const f = makeChatFixture(twins, fakeOpenCode(), undefined, true);
    const result = await f.service.sendMessage({ to: 'all', message: 'x' });
    expect(result.sent).toHaveLength(1);
    expect(f.opencode.promptCalls).toHaveLength(1);
    expect(f.deliveries!.listByMessage(1)).toHaveLength(1);
  });

  it('returns the existing message for an authority retry and rejects conflicting content', async () => {
    const f = makeChatFixture(registry, fakeOpenCode(), undefined, true);
    const first = await f.service.sendMessage({ to: 'all', message: 'x', messageId: 'client-1' });
    expect(first).toEqual({ sent: ['taskflow', 'immigapp'], skipped: [], messageId: 'client-1', duplicate: false });
    const second = await f.service.sendMessage({ to: 'all', message: 'x', messageId: 'client-1' });
    expect(second).toEqual({ sent: ['taskflow', 'immigapp'], skipped: [], messageId: 'client-1', duplicate: true });
    expect(f.opencode.promptCalls).toHaveLength(2);
    expect(messages(f)).toHaveLength(1);
    await expect(
      f.service.sendMessage({ to: 'all', message: 'different', messageId: 'client-1' }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'idempotency_conflict' });
    await expect(
      f.service.sendMessage({ to: 'taskflow', message: 'x', messageId: 'client-1' }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'idempotency_conflict' });
    expect(f.opencode.promptCalls).toHaveLength(2);
  });

  it('creates one message and one delivery set for a concurrent authority duplicate', async () => {
    const f = makeChatFixture(registry, fakeOpenCode(), undefined, true);
    const [a, b] = await Promise.all([
      f.service.sendMessage({ to: 'all', message: 'x', messageId: 'client-2' }),
      f.service.sendMessage({ to: 'all', message: 'x', messageId: 'client-2' }),
    ]);
    expect(messages(f)).toHaveLength(1);
    expect(f.opencode.promptCalls).toHaveLength(2);
    expect(f.deliveries!.listByMessage(1)).toHaveLength(2);
    expect([a.duplicate, b.duplicate].sort()).toEqual([false, true]);
    expect(a.sent).toEqual(['taskflow', 'immigapp']);
    expect(b.sent).toEqual(['taskflow', 'immigapp']);
    expect(a.skipped).toEqual([]);
    expect(b.skipped).toEqual([]);
  });

  it('uses per-recipient rows for a peer retry after a partial fan-out', async () => {
    const f = makeChatFixture(peerRegistry, fakeOpenCode(), ALLOWLIST, true);
    f.opencode.promptOutcome.set('ses_greg', 'upstream-error');
    const first = await f.service.sendMessage(peer('taskflow', { to: 'coordinator' }));
    expect(first).toEqual({ sent: ['ruben'], skipped: ['greg'], messageId: 'msg_1' });
    expect(f.opencode.promptCalls).toHaveLength(2);
    const retry = await f.service.sendMessage(peer('taskflow', { to: 'coordinator' }));
    expect(retry).toEqual({ sent: ['ruben'], skipped: ['greg'], messageId: 'msg_1' });
    expect(f.opencode.promptCalls).toHaveLength(2);
    expect((f.sqlite.prepare('SELECT delivery_state FROM messages WHERE id = 1').get() as { delivery_state: number }).delivery_state).toBe(3);
  });

  it('creates an archive delivery for a peer send to human', async () => {
    const f = makeChatFixture(peerRegistry, fakeOpenCode(), ALLOWLIST, true);
    const result = await f.service.sendMessage(peer('ruben', { to: 'human' }));
    expect(result).toEqual({ sent: ['human'], skipped: [], messageId: 'msg_1' });
    expect(f.opencode.promptCalls).toEqual([]);
    const row = f.deliveries!.listByMessage(1)[0];
    expect(row).toMatchObject({ channel: 'archive', recipientSession: null, transportState: 'accepted' });
    expect((f.sqlite.prepare('SELECT delivery_state FROM messages WHERE id = 1').get() as { delivery_state: number }).delivery_state).toBe(1);
  });

  it('does not hold a SQLite transaction open while the prompt is in flight', async () => {
    const f = makeChatFixture(registry, fakeOpenCode(), undefined, true);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.opencode.promptGate = gate;
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    f.opencode.onPrompt = () => started();
    const send = f.service.sendMessage({ to: 'all', message: 'x' });
    await startedPromise;
    expect(() =>
      f.sqlite.prepare("INSERT INTO messages (ts, sender, receiver, body) VALUES ('t','human','boss','while prompt')").run(),
    ).not.toThrow();
    release();
    await send;
  });

  it('keeps dispatch working when a delivery event cannot be published', async () => {
    const f = makeChatFixture(registry, fakeOpenCode(), undefined, true);
    f.sqlite.prepare("INSERT INTO messages (ts, sender, receiver, body) VALUES ('t','boss','taskflow','x')").run();
    const service = new CoordinationDeliveryService(
      f.deliveries!,
      f.opencode.integration.prompts,
      { publish: () => { throw new Error('event bus down'); } },
    );
    const [handle] = service.record({
      messageId: 1,
      sender: 'boss',
      recipients: [{ name: 'taskflow', session: 'ses_taskflow' }],
      human: false,
      text: 'x',
    });
    const result = await service.dispatch(handle!, 'Boss: x');
    expect(result.state).toBe('accepted');
  });

  it('returns no handles and does not throw when the delivery insert fails', () => {
    const repo = {
      insert: () => {
        throw new Error('database down');
      },
    } as unknown as DeliveryRepository;
    const service = new CoordinationDeliveryService(repo, fakeOpenCode().integration.prompts, { publish: () => {} });
    expect(
      service.record({
        messageId: 1,
        sender: 'boss',
        recipients: [{ name: 'taskflow', session: 'ses_taskflow' }],
        human: false,
        text: 'x',
      }),
    ).toEqual([]);
  });

  it('keeps the message and prompts directly when the recorder returns no rows', async () => {
    const stub = {
      record: () => [],
      dispatch: async () => ({ state: 'accepted' }),
      summary: () => ({ sent: [], skipped: [], pending: [], hasRows: false }),
      refreshProjection: () => {},
    };
    const f = makeChatFixture(registry, fakeOpenCode(), undefined, true, stub);
    const result = await f.service.sendMessage({ to: 'all', message: 'x' });
    expect(result).toEqual({ sent: ['taskflow', 'immigapp'], skipped: [] });
    expect(f.opencode.promptCalls).toHaveLength(2);
    expect(messages(f)).toHaveLength(1);
    expect(f.deliveries!.listByMessage(1)).toHaveLength(0);
  });

  it('allows only one dispatch claim for a delivery', async () => {
    const f = makeChatFixture(registry, fakeOpenCode(), undefined, true);
    f.sqlite.prepare("INSERT INTO messages (ts, sender, receiver, body) VALUES ('t','boss','taskflow','x')").run();
    const service = f.delivery as CoordinationDeliveryService;
    const [handle] = service.record({
      messageId: 1,
      sender: 'boss',
      recipients: [{ name: 'taskflow', session: 'ses_taskflow' }],
      human: false,
      text: 'x',
    });
    const first = await service.dispatch(handle!, 'Boss: x');
    const changedBefore = (f.sqlite.prepare("SELECT COUNT(*) n FROM events WHERE type = 'coordination.delivery_changed'").get() as { n: number }).n;
    const second = await service.dispatch(handle!, 'Boss: x');
    const changedAfter = (f.sqlite.prepare("SELECT COUNT(*) n FROM events WHERE type = 'coordination.delivery_changed'").get() as { n: number }).n;
    expect(first.state).toBe('accepted');
    expect(second).toEqual({ state: 'skipped', errorCode: 'not_claimable' });
    expect(changedAfter).toBe(changedBefore);
    expect(f.opencode.promptCalls).toHaveLength(1);
  });

  it('reports an active claim while another dispatch owns the lease', async () => {
    const f = makeChatFixture(registry, fakeOpenCode(), undefined, true);
    f.sqlite.prepare("INSERT INTO messages (ts, sender, receiver, body) VALUES ('t','boss','taskflow','x')").run();
    const service = f.delivery as CoordinationDeliveryService;
    const [handle] = service.record({
      messageId: 1,
      sender: 'boss',
      recipients: [{ name: 'taskflow', session: 'ses_taskflow' }],
      human: false,
      text: 'x',
    });
    expect(f.deliveries!.claim(handle!.id, { worker: 'other', leaseMs: 60_000, now: new Date().toISOString() })).not.toBeNull();

    const result = await service.dispatch(handle!, 'Boss: x');

    expect(result).toEqual({ state: 'skipped', errorCode: 'claim_active' });
    expect(f.opencode.promptCalls).toHaveLength(0);
  });

  it('maps pending states in the retry summary', () => {
    const f = makeChatFixture(registry, fakeOpenCode(), undefined, true);
    f.sqlite.prepare("INSERT INTO messages (ts, sender, receiver, body, delivery_state) VALUES ('t','boss','x','x',0)").run();
    const service = f.delivery as CoordinationDeliveryService;
    const states = ['accepted', 'inbox', 'expired', 'created', 'sending', 'outcome_unknown', 'failed', 'dead', 'cancelled', 'superseded'] as const;
    for (const [i, state] of states.entries()) {
      f.deliveries!.insert({
        deliveryKey: `1:ses_${i}`,
        messageId: 1,
        sender: 'boss',
        recipient: state,
        recipientSession: `ses_${i}`,
        channel: 'session',
        kind: 'message',
        transportState: state,
        transportConfidence: state === 'outcome_unknown' ? 'estimated' : 'observed',
        deadCause: state === 'dead' ? 'attempt_cap' : null,
        now: '2026-12-10T00:00:00.000Z',
      });
    }
    const summary = service.summary(1);
    expect(summary.sent.sort()).toEqual(['accepted', 'inbox']);
    expect(summary.skipped.sort()).toEqual(['cancelled', 'dead', 'failed', 'superseded']);
    expect(summary.pending.sort()).toEqual(['created', 'expired', 'outcome_unknown', 'sending']);
  });

  it('leaves a created delivery when dispatch never starts', () => {
    const f = makeChatFixture(registry, fakeOpenCode(), undefined, true);
    f.sqlite.prepare("INSERT INTO messages (ts, sender, receiver, body, delivery_state) VALUES ('t','boss','taskflow','x',0)").run();
    const service = f.delivery as CoordinationDeliveryService;
    const [handle] = service.record({
      messageId: 1,
      sender: 'boss',
      recipients: [{ name: 'taskflow', session: 'ses_taskflow' }],
      human: false,
      text: 'x',
    });
    expect(handle).toBeDefined();
    expect(f.deliveries!.findById(handle!.id)?.transportState).toBe('created');
    expect(f.opencode.promptCalls).toHaveLength(0);
    service.refreshProjection(1, { noIntended: false });
    expect((f.sqlite.prepare('SELECT delivery_state FROM messages WHERE id = 1').get() as { delivery_state: number }).delivery_state).toBe(0);
  });
});
