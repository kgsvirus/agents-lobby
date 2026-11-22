// Chat application - capture policy (send-only reporting):
// boss-only inbox capture with echo suppression, and the boss's own replies
// archived ONE row per turn (last part on success, every part when
// interrupted). An agent's session text is never chat history. Fakes only -
// no live OpenCode server, no canonical db.
import { describe, expect, it } from 'vitest';
import type { WireMessage } from '../src/shared/schemas/wire.js';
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

  it('a new inbound flushes the buffered boss turn before recording it', async () => {
    const f = makeChatFixture(registry);
    await f.service.handleEvent({
      kind: 'reply', from: 'boss', to: null, body: 'previous answer', sessionId: 'ses_boss', ts: '2026-11-17T10:00:00.000Z',
    });
    // No turn-end event (stream blip): the human's next prompt is the boundary.
    await f.service.handleEvent({
      kind: 'inbox', from: 'human', to: 'boss', body: 'next question', sessionId: 'ses_boss', ts: '2026-11-17T10:05:00.000Z',
    });
    expect(savedRows(f).map((r) => [r.from, r.text])).toEqual([
      ['boss', 'previous answer'],
      ['human', 'next question'],
    ]);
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
