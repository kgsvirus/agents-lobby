// Chat application - boss-inbox echo suppression (send-only reporting).
//
// A /send that targets the boss is archived by the send itself; the prompt the
// lobby delivers into the boss session is an echo, not a second message. Genuine
// input typed straight into the session is still captured.
import { describe, expect, it } from 'vitest';
import { fakeOpenCode, fakeRegistry, makeChatFixture } from './chat-fakes.js';
import type { WireMessage } from '../src/shared/schemas/wire.js';

const ALLOWLIST = {
  human: ['boss', 'coordinator', 'developer'],
  boss: ['human', 'coordinator', 'developer'],
  coordinator: ['human', 'boss', 'developer'],
  developer: ['human', 'boss', 'coordinator'],
};

const registry = fakeRegistry({
  serverUrl: null,
  boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
  agents: [
    { name: 'ruben', project: 'TaskFlow', session: 'ses_ruben', role: 'coordinator' },
    { name: 'taskflow', project: 'TaskFlow', session: 'ses_taskflow', role: 'developer' },
  ],
});

type Fixture = ReturnType<typeof makeChatFixture>;

function rows(f: Fixture): WireMessage[] {
  return f.store.query({ view: 'all', after: 0, before: 0, limit: 500, agents: [] }).rows as WireMessage[];
}

describe('echo suppression for a /send that targets the boss', () => {
  it('archives the raw body once, not the prefixed echo', async () => {
    const f = makeChatFixture(registry, fakeOpenCode(), ALLOWLIST);
    await f.service.sendMessage({ to: 'boss', message: 'hello boss', from: 'human', authenticated: true });
    await f.service.handleEvent({
      kind: 'inbox',
      from: 'human',
      to: 'boss',
      body: 'Human: hello boss',
      sessionId: 'ses_boss',
      ts: '2026-11-19T10:00:01.000Z',
    });
    expect(rows(f).map((r) => [r.from, r.to, r.text])).toEqual([['human', 'boss', 'hello boss']]);
  });

  it('still captures genuine desktop typing (no prefix)', async () => {
    const f = makeChatFixture(registry, fakeOpenCode(), ALLOWLIST);
    await f.service.handleEvent({
      kind: 'inbox',
      from: 'human',
      to: 'boss',
      body: 'typed straight into the session',
      sessionId: 'ses_boss',
      ts: '2026-11-19T10:00:02.000Z',
    });
    expect(rows(f).map((r) => r.text)).toEqual(['typed straight into the session']);
  });

  it('attributes a peer prompt to the peer, never to the human', async () => {
    const f = makeChatFixture(registry, fakeOpenCode(), ALLOWLIST);
    await f.service.handleEvent({
      kind: 'inbox',
      from: 'human',
      to: 'boss',
      body: 'Peer ruben: hi boss',
      sessionId: 'ses_boss',
      ts: '2026-11-19T10:00:03.000Z',
    });
    expect(rows(f).map((r) => [r.from, r.to, r.text])).toEqual([['ruben', 'boss', 'Peer ruben: hi boss']]);
  });
});

describe('agent session text is not chat history', () => {
  it('never archives an agent reply, even after a peer send', async () => {
    const f = makeChatFixture(registry, fakeOpenCode(), ALLOWLIST);
    await f.service.sendMessage({
      to: 'taskflow',
      message: 'do the thing',
      from: 'ruben',
      authenticated: true,
      messageId: 'msg_1',
    });
    await f.service.handleEvent({
      kind: 'reply',
      from: 'taskflow',
      to: null,
      body: 'done - report sent by /send',
      sessionId: 'ses_taskflow',
      ts: '2026-11-19T10:00:05.000Z',
    });
    await f.service.flushTurn('ses_taskflow');
    expect(rows(f).map((r) => [r.from, r.to, r.text])).toEqual([['ruben', 'taskflow', 'do the thing']]);
  });
});
