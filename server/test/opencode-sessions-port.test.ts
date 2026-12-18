// OpenCode sessions port: the real `GET /api/session` envelope
// (`{ data, cursor }`), Session.Info `time.updated`, paging and malformed
// payload rejection. Fetch is injected; no live server is contacted.
import { describe, expect, it, vi } from 'vitest';
import { createOpenCodeClient } from '../src/integrations/opencode/client.js';
import { createSessionsPort } from '../src/integrations/opencode/sessions.js';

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

describe('createSessionsPort (real envelope)', () => {
  it('reads data[] and maps id, time.updated and the session agent file', async () => {
    const seen: string[] = [];
    const client = clientWith(seen, [
      {
        data: [
          {
            id: 'ses_1',
            time: { created: 1, updated: 1_700_000_000_000 },
            agent: 'senior-developer',
          },
          { id: 'ses_2', time: {} },
          { id: 'ses_3', agent: null },
        ],
        cursor: { next: null },
      },
    ]);
    const window = await createSessionsPort(client).listSessions();
    expect(window.sessions).toEqual([
      {
        id: 'ses_1',
        updatedAt: new Date(1_700_000_000_000).toISOString(),
        agent: 'senior-developer',
      },
      { id: 'ses_2', updatedAt: null, agent: null },
      { id: 'ses_3', updatedAt: null, agent: null },
    ]);
    expect(window.truncated).toBe(false);
    expect(window.limit).toBe(300);
    expect(seen).toEqual(['http://x/api/session?limit=100']);
  });

  it('follows cursor.next and combines the pages', async () => {
    const seen: string[] = [];
    const client = clientWith(seen, [
      { data: [{ id: 'ses_a', time: { updated: 1 } }], cursor: { next: 'page-two' } },
      { data: [{ id: 'ses_b', time: { updated: 2 } }], cursor: { next: null } },
    ]);
    const window = await createSessionsPort(client).listSessions();
    expect(window.sessions.map((session) => session.id)).toEqual(['ses_a', 'ses_b']);
    expect(window.truncated).toBe(false);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe('http://x/api/session?limit=100&cursor=page-two');
  });

  it('stops at the page cap and reports the window as truncated', async () => {
    const seen: string[] = [];
    const client = clientWith(seen, [
      { data: [{ id: 'ses_1' }], cursor: { next: 'more' } },
      { data: [{ id: 'ses_2' }], cursor: { next: 'more' } },
      { data: [{ id: 'ses_3' }], cursor: { next: 'more' } },
      { data: [{ id: 'ses_4' }], cursor: { next: null } },
    ]);
    const window = await createSessionsPort(client).listSessions();
    expect(window.sessions.map((session) => session.id)).toEqual(['ses_1', 'ses_2', 'ses_3']);
    expect(window.truncated).toBe(true);
    expect(window.limit).toBe(300);
    expect(seen).toHaveLength(3);
  });

  it('rejects a malformed page and the old bare-array shape', async () => {
    const malformed = clientWith([], [{ data: 'nope' }]);
    await expect(createSessionsPort(malformed).listSessions()).rejects.toMatchObject({
      name: 'PortError',
      code: 'invalid-response',
    });

    const bareArray = clientWith([], [[{ id: 'ses_1' }]]);
    await expect(createSessionsPort(bareArray).listSessions()).rejects.toMatchObject({
      name: 'PortError',
      code: 'invalid-response',
    });
  });
});
