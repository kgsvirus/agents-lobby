// OpenCode usage port: full-paging session read, model catalog read and
// per-session message read, pinned to the captured fixtures. Fetch is
// injected; no live server is contacted.
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createOpenCodeClient } from '../src/integrations/opencode/client.js';
import { createOpenCodeIntegration } from '../src/integrations/opencode/index.js';
import { createUsagePort } from '../src/integrations/opencode/usage.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function clientWith(seen: string[], responses: unknown[]) {
  let index = 0;
  const fetchImpl = vi.fn(async (url: string | URL) => {
    seen.push(String(url));
    return jsonResponse(responses[Math.min(index++, responses.length - 1)]);
  });
  return createOpenCodeClient(
    { fallbackServerUrl: 'http://x' },
    { fetchImpl, discover: () => null, readServicePassword: async () => null },
  );
}

function fixture<T = unknown>(name: string): T {
  const path = fileURLToPath(new URL(`./fixtures/opencode/${name}`, import.meta.url));
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

describe('createUsagePort sessions', () => {
  it('parses the captured session page into full usage records', async () => {
    const seen: string[] = [];
    const port = createUsagePort(clientWith(seen, [fixture('session-page.json')]));
    const window = await port.listAllSessions();
    expect(window.sessions).toEqual([
      {
        id: 'ses_fixture_1',
        updatedAt: new Date(1797623176404).toISOString(),
        agent: 'developer',
        model: 'deepseek-v4.1-flash',
        directory: 'E:\\work\\project-one',
        outcome: 'succeeded',
        tokens: { input: 18727, output: 2314, reasoning: 79, cacheRead: 166272, cacheWrite: 0 },
      },
      {
        id: 'ses_fixture_2',
        updatedAt: new Date(1797613956182).toISOString(),
        agent: 'boss',
        model: 'deepseek-v4.1-flash',
        directory: 'E:\\work\\project-two',
        outcome: 'succeeded',
        tokens: {
          input: 15323274,
          output: 221849,
          reasoning: 286099,
          cacheRead: 186984576,
          cacheWrite: 0,
        },
      },
    ]);
    expect(window.truncated).toBe(false);
    expect(window.limit).toBe(5000);
    expect(seen).toEqual(['http://x/api/session?limit=100']);
  });

  it('follows cursor.next past three pages', async () => {
    const seen: string[] = [];
    const pages = [1, 2, 3, 4].map((n) => ({
      data: [{ id: `ses_${n}` }],
      cursor: { next: n === 4 ? null : `page-${n + 1}` },
    }));
    const window = await createUsagePort(clientWith(seen, pages)).listAllSessions();
    expect(window.sessions.map((session) => session.id)).toEqual([
      'ses_1',
      'ses_2',
      'ses_3',
      'ses_4',
    ]);
    expect(window.truncated).toBe(false);
    expect(seen).toHaveLength(4);
    expect(seen[1]).toBe('http://x/api/session?limit=100&cursor=page-2');
  });

  it('stops at the 50 page cap and reports the window as truncated', async () => {
    const seen: string[] = [];
    const pages = Array.from({ length: 51 }, (_, i) => ({
      data: [{ id: `ses_${i + 1}` }],
      cursor: { next: 'more' },
    }));
    const window = await createUsagePort(clientWith(seen, pages)).listAllSessions();
    expect(seen).toHaveLength(50);
    expect(window.sessions).toHaveLength(50);
    expect(window.truncated).toBe(true);
    expect(window.limit).toBe(5000);
  });

  it('keeps an odd item without failing the page and ignores unknown fields', async () => {
    const seen: string[] = [];
    const client = clientWith(seen, [
      {
        data: [
          {
            id: 'ses_loose',
            agent: '',
            model: 7,
            directory: 42,
            outcome: 'weird',
            time: { updated: 'yesterday' },
            tokens: { input: 'oops', output: 5, reasoning: -1, cache: { read: 10, write: 'x' } },
            unknown_extra: { a: 1 },
          },
          { id: 'ses_string_model', model: 'muse-ember-1.1' },
          { id: 'ses_bad_tokens', tokens: 'nope' },
        ],
        cursor: { next: null },
      },
    ]);
    const window = await createUsagePort(client).listAllSessions();
    expect(window.sessions[0]).toEqual({
      id: 'ses_loose',
      updatedAt: null,
      agent: null,
      model: null,
      directory: null,
      outcome: null,
      tokens: { input: null, output: 5, reasoning: null, cacheRead: 10, cacheWrite: null },
    });
    expect('unknown_extra' in window.sessions[0]!).toBe(false);
    expect(window.sessions[1]).toEqual({
      id: 'ses_string_model',
      updatedAt: null,
      agent: null,
      model: 'muse-ember-1.1',
      directory: null,
      outcome: null,
      tokens: null,
    });
    expect(window.sessions[2]?.tokens).toBeNull();
  });

  it('rejects malformed pages and items without a non-empty string id', async () => {
    for (const bad of [{ data: 'nope' }, [{ id: 'ses_1' }], { data: [{ id: 5 }] }, { data: [{}] }]) {
      const port = createUsagePort(clientWith([], [bad]));
      await expect(port.listAllSessions()).rejects.toMatchObject({
        name: 'PortError',
        code: 'invalid-response',
      });
    }
  });
});

describe('createUsagePort models', () => {
  it('maps the captured catalog to concrete prices per 1M tokens', async () => {
    const seen: string[] = [];
    const rates = await createUsagePort(
      clientWith(seen, [fixture('model-list.json')]),
    ).listModels();
    expect(seen).toEqual(['http://x/api/model']);
    expect(rates).toEqual([
      { model: 'muse-ember-1.1', rateIn: 0.07, rateOut: 0.35, rateCacheRead: 0.002 },
      { model: 'deepseek-v4.1-flash', rateIn: 0.15, rateOut: 0.6, rateCacheRead: 0.003 },
    ]);
  });

  it('skips a model without a usable base price', async () => {
    const rates = await createUsagePort(
      clientWith([], [
        {
          data: [
            { id: 'unpriced', cost: [] },
            { id: 'priced', cost: [{ input: 1, output: 2, cache: { read: 0.5, write: 0 } }] },
          ],
        },
      ]),
    ).listModels();
    expect(rates).toEqual([
      { model: 'priced', rateIn: 1, rateOut: 2, rateCacheRead: 0.5 },
    ]);
  });

  it('rejects a malformed model list', async () => {
    for (const bad of [{ data: 'nope' }, [], { data: [{ id: 5 }] }, { data: [{}] }]) {
      const port = createUsagePort(clientWith([], [bad]));
      await expect(port.listModels()).rejects.toMatchObject({
        name: 'PortError',
        code: 'invalid-response',
      });
    }
  });
});

describe('createUsagePort session messages', () => {
  it('maps the captured mixed user/assistant message list', async () => {
    const seen: string[] = [];
    const result = await createUsagePort(
      clientWith(seen, [fixture('session-messages.json')]),
    ).listSessionMessages('ses_fixture_1');
    expect(seen).toEqual(['http://x/api/session/ses_fixture_1/message?limit=100']);
    expect(result.truncated).toBe(false);
    expect(result.messages).toEqual([
      {
        id: 'msg_fixture_a1',
        createdMs: 1797623518170,
        model: 'deepseek-v4.1-flash',
        tokens: { input: 625, output: 216, reasoning: 49, cacheRead: 56320, cacheWrite: 0 },
      },
      { id: 'msg_fixture_u1', createdMs: 1797623456104, model: null, tokens: null },
      {
        id: 'msg_fixture_a2',
        createdMs: 1797623456124,
        model: 'deepseek-v4.1-flash',
        tokens: { input: 40113, output: 218, reasoning: 331, cacheRead: 0, cacheWrite: 0 },
      },
    ]);
  });

  it('follows the message cursor and caps at 20 pages', async () => {
    const seen: string[] = [];
    const twoPages = [
      { data: [{ id: 'msg_1', time: { created: 1 } }], cursor: { next: 'msg-next' } },
      { data: [{ id: 'msg_2', time: { created: 2 } }], cursor: { next: null } },
    ];
    const two = await createUsagePort(clientWith(seen, twoPages)).listSessionMessages('ses_1');
    expect(seen).toEqual([
      'http://x/api/session/ses_1/message?limit=100',
      'http://x/api/session/ses_1/message?limit=100&cursor=msg-next',
    ]);
    expect(two.messages.map((message) => message.id)).toEqual(['msg_1', 'msg_2']);
    expect(two.truncated).toBe(false);

    const cappedSeen: string[] = [];
    const many = Array.from({ length: 21 }, (_, i) => ({
      data: [{ id: `msg_${i + 1}`, time: { created: i + 1 } }],
      cursor: { next: 'more' },
    }));
    const capped = await createUsagePort(clientWith(cappedSeen, many)).listSessionMessages(
      'ses_1',
    );
    expect(cappedSeen).toHaveLength(20);
    expect(capped.messages).toHaveLength(20);
    expect(capped.truncated).toBe(true);
  });

  it('rejects a malformed message page', async () => {
    const port = createUsagePort(clientWith([], [{ data: [{ id: 5 }] }]));
    await expect(port.listSessionMessages('ses_1')).rejects.toMatchObject({
      name: 'PortError',
      code: 'invalid-response',
    });
  });
});

describe('usage port composition', () => {
  it('builds the usage port on OpenCodeIntegration', () => {
    const integration = createOpenCodeIntegration({ fallbackServerUrl: 'http://x' });
    expect(integration.usage).toBeDefined();
    expect(Object.keys(integration.usage!).sort()).toEqual([
      'listAllSessions',
      'listModels',
      'listSessionMessages',
    ]);
  });
});
