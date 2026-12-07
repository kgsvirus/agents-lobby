// OpenCode prompt port tests (bridge.mjs:86-92 port, retired on main in
// 809440a). Upstream is a fake - no live server, and never a real prompt to a
// real session.
import { describe, expect, it, vi } from 'vitest';
import { OpenCodeRequestError, type OpenCodeHttpClient } from '../src/integrations/opencode/client.js';
import { createOpenCodeClient } from '../src/integrations/opencode/client.js';
import { createPromptPort } from '../src/integrations/opencode/prompts.js';

function capturingClient(): { client: OpenCodeHttpClient; calls: Array<{ pathname: string; init: RequestInit }> } {
  const calls: Array<{ pathname: string; init: RequestInit }> = [];
  return {
    calls,
    client: {
      serverUrl: 'http://test',
      request: vi.fn(async (pathname: string, init?: RequestInit) => {
        calls.push({ pathname, init: init ?? {} });
        return {};
      }),
      stream: vi.fn(async () => { throw new Error('not used'); }),
    },
  };
}

describe('prompt port (bridge.mjs:86-92 port)', () => {
  it('POSTs the queued prompt with the exact bridge request shape', async () => {
    const { client, calls } = capturingClient();
    await createPromptPort(client).prompt('ses_dev', 'Boss: hello');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.pathname).toBe('/api/session/ses_dev/prompt');
    expect(calls[0]?.init.method).toBe('POST');
    expect(new Headers(calls[0]?.init.headers).get('content-type')).toBe('application/json');
    // delivery: "queue" is adapter-internal - no option crosses the port.
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ text: 'Boss: hello', delivery: 'queue' });
  });

  it('isAvailable mirrors the bridge !SERVER_URL semantics (discovery injected - no spawn)', () => {
    // A fallback URL resolves → available; neither discovery nor fallback → not.
    const withUrl = createOpenCodeClient({ fallbackServerUrl: 'http://fallback:1' }, { discover: () => null });
    expect(createPromptPort(withUrl).isAvailable()).toBe(true);
    const withoutUrl = createOpenCodeClient({ fallbackServerUrl: null }, { discover: () => null });
    expect(createPromptPort(withoutUrl).isAvailable()).toBe(false);
  });

  it('rejects with the NEUTRAL PortError on upstream failure (fan-out "skipped" signal)', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing: OpenCodeHttpClient = {
      serverUrl: 'http://test',
      request: vi.fn(async () => { throw new OpenCodeRequestError('/p', 500, 'secret-body'); }),
      stream: vi.fn(async () => { throw new Error('not used'); }),
    };
    await expect(createPromptPort(failing).prompt('ses_dev', 'x')).rejects.toMatchObject({
      name: 'PortError',
      code: 'upstream-error',
    });
    await expect(createPromptPort(failing).prompt('ses_dev', 'x')).rejects.toSatisfy((err: unknown) => {
      const e = err as Error;
      return !e.message.includes('/p') && !e.message.includes('secret-body') && !('cause' in e);
    });
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });
});

