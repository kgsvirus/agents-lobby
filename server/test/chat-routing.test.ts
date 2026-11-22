// Chat application - capture policy (send-only reporting):
// boss-only inbox capture with echo suppression, and the boss's own replies
// archived ONE row per turn (last part on success, every part when
// interrupted). An agent's session text is never chat history. Fakes only -
// no live OpenCode server, no canonical db.
import { describe, expect, it, vi } from 'vitest';
import type { WireMessage } from '../src/shared/schemas/wire.js';
import { ChatService } from '../src/modules/chat/application/chat-service.js';
import { exampleRegistry, fakeRegistry, makeChatFixture } from './chat-fakes.js';

const registry = fakeRegistry(exampleRegistry());

function savedRows(fixture: ReturnType<typeof makeChatFixture>): WireMessage[] {
  return fixture.store.query({ view: 'all', after: 0, before: 0, limit: 1000, agents: [] }).rows as WireMessage[];
}

describe('ChatService.handleEvent - capture policy', () => {
  it('saves boss inbox items as human -> boss (genuine human input)', async () => {
    const f = makeChatFixture(registry);
    await f.service.handleEvent({
      kind: 'inbox', from: 'human', to: 'boss', body: 'hello boss', sessionId: 'ses_boss', ts: '2026-11-17T10:00:00.000Z',
    });
    expect(savedRows(f)).toEqual([
      { id: 1, time: '2026-11-17T10:00:00.000Z', from: 'human', to: 'boss', text: 'hello boss' },
    ]);
  });

  it('drops inbox items for agent sessions (boss-only filter)', async () => {
    const f = makeChatFixture(registry);
    await f.service.handleEvent({
      kind: 'inbox', from: 'human', to: 'taskflow', body: 'human typed into an agent session', sessionId: 'ses_taskflow', ts: '2026-11-17T10:00:00.000Z',
    });
    expect(savedRows(f)).toEqual([]);
    expect(f.opencode.promptCalls).toEqual([]); // nothing is prompted
  });

  it('suppresses the echo of a prompt this service delivered (already archived)', async () => {
    const f = makeChatFixture(registry);
    await f.service.sendMessage({ to: 'taskflow', message: 'do it', from: 'human' });
    const archived = savedRows(f);
    await f.service.handleEvent({
      kind: 'inbox', from: 'human', to: 'taskflow', body: 'Human: do it', sessionId: 'ses_taskflow', ts: '2026-11-17T10:00:01.000Z',
    });
    expect(savedRows(f)).toEqual(archived); // no duplicate row
  });

  it('archives a boss reply as boss -> human', async () => {
    const f = makeChatFixture(registry);
    await f.service.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'boss says hi', sessionId: 'ses_boss', ts: '2026-11-17T10:00:00.000Z',
    });
    await f.service.flushTurn('ses_boss');
    expect(savedRows(f)).toEqual([
      { id: 1, time: '2026-11-17T10:00:00.000Z', from: 'boss', to: 'human', text: 'boss says hi' },
    ]);
  });

  it('archives ONE row per turn and keeps the last part', async () => {
    const f = makeChatFixture(registry);
    await f.service.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'Checking the files:', sessionId: 'ses_boss', ts: '2026-11-17T10:00:00.000Z',
    });
    await f.service.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'Found it - the wake is the leak.', sessionId: 'ses_boss', ts: '2026-11-17T10:00:02.000Z',
    });
    expect(savedRows(f)).toEqual([]); // buffered, not archived yet
    await f.service.flushTurn('ses_boss');
    expect(savedRows(f).map((r) => r.text)).toEqual(['Found it - the wake is the leak.']);
  });

  it('an interrupted turn keeps every part in one row', async () => {
    const f = makeChatFixture(registry);
    await f.service.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'Cause: capture at every segment.', sessionId: 'ses_boss', ts: '2026-11-17T10:00:00.000Z',
    });
    await f.service.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'Fix: buffer until the turn ends.', sessionId: 'ses_boss', ts: '2026-11-17T10:00:01.000Z',
    });
    await f.service.flushTurn('ses_boss', 'interrupted');
    expect(savedRows(f).map((r) => r.text)).toEqual([
      'Cause: capture at every segment.\nFix: buffer until the turn ends.',
    ]);
  });

  it('flush is idempotent', async () => {
    const f = makeChatFixture(registry);
    await f.service.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'answer', sessionId: 'ses_boss', ts: '2026-11-17T10:00:00.000Z',
    });
    await f.service.flushTurn('ses_boss');
    await f.service.flushTurn('ses_boss');
    expect(savedRows(f)).toHaveLength(1);
  });

  it('a new inbound flushes a STRANDED boss turn before recording it', async () => {
    const f = makeChatFixture(registry);
    await f.service.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'previous answer', sessionId: 'ses_boss', ts: '2026-11-17T10:00:00.000Z',
    });
    // No turn-end event (stream blip): the human's next prompt is the fallback.
    await f.service.handleEvent({
      kind: 'inbox', from: 'human', to: 'boss', body: 'next question', sessionId: 'ses_boss', ts: '2026-11-17T10:05:00.000Z',
    });
    expect(savedRows(f).map((r) => [r.from, r.text])).toEqual([
      ['boss', 'previous answer'],
      ['human', 'next question'],
    ]);
  });

  it('an inbound enqueued MID-TURN is not a boundary (no split row)', async () => {
    const f = makeChatFixture(registry);
    await f.service.noteActivity('ses_boss', 'typing', 'start'); // turn running
    await f.service.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'narration so far', sessionId: 'ses_boss', ts: new Date().toISOString(),
    });
    // A queued prompt lands while the turn is still running.
    await f.service.handleEvent({
      kind: 'inbox', from: 'human', to: 'boss', body: 'queued question', sessionId: 'ses_boss', ts: new Date().toISOString(),
    });
    expect(savedRows(f).map((r) => r.text)).toEqual(['queued question']); // no narration row
    // The turn finishes: exactly one boss row, the last part.
    await f.service.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'the real answer', sessionId: 'ses_boss', ts: new Date().toISOString(),
    });
    await f.service.flushTurn('ses_boss');
    await f.service.noteActivity('ses_boss', 'done', 'end');
    expect(savedRows(f).map((r) => [r.from, r.text])).toEqual([
      ['human', 'queued question'],
      ['boss', 'the real answer'],
    ]);
  });

  it('a long turn stays live while activity continues (no split)', async () => {
    const f = makeChatFixture(registry);
    const nowSpy = vi.spyOn(Date, 'now');
    try {
      nowSpy.mockReturnValue(1_000_000);
      await f.service.noteActivity('ses_boss', 'typing', 'start');
      // 40 minutes of work, with activity along the way.
      nowSpy.mockReturnValue(1_000_000 + 40 * 60_000);
      await f.service.noteActivity('ses_boss', 'working');
      await f.service.handleEvent({
        kind: 'reply', from: 'boss', to: null, body: 'mid-turn part', sessionId: 'ses_boss',
        ts: new Date(1_000_000 + 40 * 60_000).toISOString(),
      });
      await f.service.handleEvent({
        kind: 'inbox', from: 'human', to: 'boss', body: 'queued', sessionId: 'ses_boss',
        ts: new Date(1_000_000 + 40 * 60_000).toISOString(),
      });
    } finally {
      nowSpy.mockRestore();
    }
    expect(savedRows(f).map((r) => r.text)).toEqual(['queued']);
  });

  it('a silent session past the stale window is idle: the inbound flushes the stranded answer', async () => {
    const f = makeChatFixture(registry);
    await f.service.noteActivity('ses_boss', 'working');
    await f.service.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'stranded answer', sessionId: 'ses_boss', ts: '2026-11-17T10:00:00.000Z',
    });
    const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60_000);
    try {
      await f.service.handleEvent({
        kind: 'inbox', from: 'human', to: 'boss', body: 'next', sessionId: 'ses_boss', ts: '2026-11-17T10:20:00.000Z',
      });
    } finally {
      spy.mockRestore();
    }
    expect(savedRows(f).map((r) => r.text)).toEqual(['stranded answer', 'next']);
  });

  it('a lost done is recovered at the next turn START, with no inbound event', async () => {
    const f = makeChatFixture(registry);
    await f.service.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'first answer', sessionId: 'ses_boss',
      ts: new Date(Date.now() - 60_000).toISOString(),
    });
    // Turn 2 was already queued: no inbox event fires. Its start recovers turn 1.
    await f.service.noteActivity('ses_boss', 'typing', 'start');
    expect(savedRows(f).map((r) => r.text)).toEqual(['first answer']);
    await f.service.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'second answer', sessionId: 'ses_boss', ts: new Date().toISOString(),
    });
    await f.service.flushTurn('ses_boss');
    expect(savedRows(f).map((r) => r.text)).toEqual(['first answer', 'second answer']);
  });

  it('sweeps a stranded answer older than the age, but never a running turn', async () => {
    const f = makeChatFixture(registry);
    await f.service.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'stranded', sessionId: 'ses_boss', ts: '2026-11-17T10:00:00.000Z',
    });
    await f.service.noteActivity('ses_boss', 'typing', 'start'); // running: untouched (and it would flush - so seed after)
    await f.service.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'live part', sessionId: 'ses_boss', ts: '2026-11-17T10:00:01.000Z',
    });
    await f.service.sweepReplies(60_000);
    expect(savedRows(f).map((r) => r.text)).toEqual(['stranded']); // the start flush, not the sweep
    await f.service.noteActivity('ses_boss', 'done', 'end');
    await f.service.sweepReplies(60_000);
    expect(savedRows(f).map((r) => r.text)).toEqual(['stranded', 'live part']);
  });


  it('a failing stranded flush does not cost the inbound itself', async () => {
    const f = makeChatFixture(registry);
    let failNext = true;
    const flaky = new ChatService({
      store: {
        insert: (row, dedup) => {
          if (failNext) {
            failNext = false;
            throw Object.assign(new Error('disk says no'), { code: 'SQLITE_IOERR' });
          }
          return f.store.insert(row, dedup);
        },
        busyTimeout: () => f.store.busyTimeout(),
        setBusyTimeout: (ms) => f.store.setBusyTimeout(ms),
        query: (params) => f.store.query(params),
        lastActivity: (names) => f.store.lastActivity(names),
        findOwnMessage: (key, sender) => f.store.findOwnMessage(key, sender),
        isMessageIdConflict: (err) => f.store.isMessageIdConflict(err),
        markDeliverySent: (id) => f.store.markDeliverySent(id),
        markDeliveryRetried: (id) => f.store.markDeliveryRetried(id),
        unconfirmedPeerDeliveries: () => f.store.unconfirmedPeerDeliveries(),
      },
      registry,
      ports: { prompts: f.opencode.integration.prompts, bus: f.bus },
    });
    await flaky.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'stranded', sessionId: 'ses_boss', ts: new Date(Date.now() - 60_000).toISOString(),
    });
    await flaky.handleEvent({
      kind: 'inbox', from: 'human', to: 'boss', body: 'important question', sessionId: 'ses_boss', ts: new Date().toISOString(),
    });
    // The stranded flush failed and logged; the inbound was still archived.
    expect(savedRows(f).map((r) => r.text)).toEqual(['important question']);
    // The failed parts stayed queued and are retried on the next flush.
    await flaky.flushTurn('ses_boss');
    expect(savedRows(f).map((r) => r.text)).toEqual(['important question', 'stranded']);
  });

  it('a failed turn flush is retried as its own row, never merged into the next turn', async () => {
    const f = makeChatFixture(registry);
    let failNext = true;
    const flaky = new ChatService({
      store: {
        insert: (row, dedup) => {
          if (failNext) {
            failNext = false;
            throw Object.assign(new Error('disk says no'), { code: 'SQLITE_IOERR' });
          }
          return f.store.insert(row, dedup);
        },
        busyTimeout: () => f.store.busyTimeout(),
        setBusyTimeout: (ms) => f.store.setBusyTimeout(ms),
        query: (params) => f.store.query(params),
        lastActivity: (names) => f.store.lastActivity(names),
        findOwnMessage: (key, sender) => f.store.findOwnMessage(key, sender),
        isMessageIdConflict: (err) => f.store.isMessageIdConflict(err),
        markDeliverySent: (id) => f.store.markDeliverySent(id),
        markDeliveryRetried: (id) => f.store.markDeliveryRetried(id),
        unconfirmedPeerDeliveries: () => f.store.unconfirmedPeerDeliveries(),
      },
      registry,
      ports: { prompts: f.opencode.integration.prompts, bus: f.bus },
    });
    // Turn 1's answer is buffered; its end is lost.
    await flaky.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'turn one answer', sessionId: 'ses_boss', ts: new Date(Date.now() - 60_000).toISOString(),
    });
    // Turn 2 starts: the stranded flush fails (one IO error), parts are queued.
    await flaky.noteActivity('ses_boss', 'typing', 'start');
    await flaky.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'turn two answer', sessionId: 'ses_boss', ts: new Date().toISOString(),
    });
    // A successful end must not keep only the last part: the queued turn-1
    // answer is retried first, then turn 2 is archived.
    await flaky.flushTurn('ses_boss', 'succeeded');
    expect(savedRows(f).map((r) => r.text)).toEqual(['turn one answer', 'turn two answer']);
  });

  it('flushAll archives every buffered turn as interrupted', async () => {
    const f = makeChatFixture(registry);
    await f.service.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'part one', sessionId: 'ses_boss', ts: '2026-11-17T10:00:00.000Z',
    });
    await f.service.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'part two', sessionId: 'ses_boss', ts: '2026-11-17T10:00:01.000Z',
    });
    await f.service.flushAll();
    expect(savedRows(f).map((r) => r.text)).toEqual(['part one\npart two']);
    await f.service.flushAll(); // idempotent
    expect(savedRows(f)).toHaveLength(1);
  });

  it('a failed save restores the buffer instead of losing the turn', async () => {
    const f = makeChatFixture(registry);
    let failNext = true;
    const flaky = new ChatService({
      store: {
        insert: (row, dedup) => {
          if (failNext) {
            failNext = false;
            throw Object.assign(new Error('disk says no'), { code: 'SQLITE_IOERR' });
          }
          return f.store.insert(row, dedup);
        },
        busyTimeout: () => f.store.busyTimeout(),
        setBusyTimeout: (ms) => f.store.setBusyTimeout(ms),
        query: (params) => f.store.query(params),
        lastActivity: (names) => f.store.lastActivity(names),
        findOwnMessage: (key, sender) => f.store.findOwnMessage(key, sender),
        isMessageIdConflict: (err) => f.store.isMessageIdConflict(err),
        markDeliverySent: (id) => f.store.markDeliverySent(id),
        markDeliveryRetried: (id) => f.store.markDeliveryRetried(id),
        unconfirmedPeerDeliveries: () => f.store.unconfirmedPeerDeliveries(),
      },
      registry,
      ports: { prompts: f.opencode.integration.prompts, bus: f.bus },
    });
    await flaky.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'the answer', sessionId: 'ses_boss', ts: '2026-11-17T10:00:00.000Z',
    });
    await expect(flaky.flushTurn('ses_boss')).rejects.toThrow();
    expect(savedRows(f)).toEqual([]); // nothing written
    await flaky.flushTurn('ses_boss'); // retried from the restored buffer
    expect(savedRows(f).map((r) => r.text)).toEqual(['the answer']);
  });

  it('never archives an agent reply', async () => {
    const f = makeChatFixture(registry);
    await f.service.handleEvent({
      kind: 'reply', from: 'taskflow', to: null, body: 'agent reply', sessionId: 'ses_taskflow', ts: '2026-11-17T10:00:00.000Z',
    });
    await f.service.flushTurn('ses_taskflow');
    expect(savedRows(f)).toEqual([]);
  });

  it('ingests atomically: the message.created event carries the wire row and fires only after commit', async () => {
    const f = makeChatFixture(registry);
    const events: unknown[] = [];
    f.bus.subscribe((e) => events.push(e));
    await f.service.handleEvent({
      kind: 'inbox', from: 'human', to: 'boss', body: 'atomic', sessionId: 'ses_boss', ts: '2026-11-17T10:00:00.000Z',
    });
    expect(events[0]).toMatchObject({
      id: 1,
      type: 'message.created',
      payload: { id: 1, time: '2026-11-17T10:00:00.000Z', from: 'human', to: 'boss', text: 'atomic' },
    });
    expect(savedRows(f)).toHaveLength(1);
  });
});
