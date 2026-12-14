// @vitest-environment jsdom
// The Coordination panel is mounted while agent presence changes on the
// server: it must refresh the agent list while mounted and visible, pause
// while hidden, and clean up on unmount without overlapping requests.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { CoordinationPanel } from '../src/components/CoordinationPanel';

const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');

const jsonResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

const agentPayload = (state: string) => ({
  agents: [
    {
      name: 'dev',
      project: 'TaskFlow',
      role: 'developer',
      capabilities: ['read'],
      presence: { state, lastActivityAt: null, detail: null },
      workload: { openTasks: 1, activeTasks: 0 },
      lastSeenAt: null,
    },
  ],
  sessionWindow: { truncated: false, limit: 300 },
});

const setVisibility = (state: DocumentVisibilityState): void => {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
};

const flush = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

const advance = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

let presenceState = 'working';

const agentsCalls = (fetchMock: ReturnType<typeof vi.fn>): number =>
  fetchMock.mock.calls.filter(([url]) => String(url) === '/api/coordination/agents').length;

function stubFetch(): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/coordination/agents')
      return jsonResponse(200, agentPayload(presenceState));
    if (url.startsWith('/api/coordination/blockers')) return jsonResponse(200, []);
    if (url.startsWith('/api/coordination/history')) return jsonResponse(200, []);
    return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const renderPanel = () =>
  render(<CoordinationPanel project="TaskFlow" capabilities={['read']} />);

beforeEach(() => {
  vi.useFakeTimers();
  presenceState = 'working';
  setVisibility('visible');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (originalVisibility) {
    Object.defineProperty(document, 'visibilityState', originalVisibility);
  } else {
    delete (document as unknown as { visibilityState?: unknown }).visibilityState;
  }
});

describe('Coordination panel presence refresh', () => {
  it('refetches the agents once per interval while mounted and visible', async () => {
    const fetchMock = stubFetch();
    renderPanel();
    await flush();

    expect(agentsCalls(fetchMock)).toBe(1);
    expect(screen.getByText('working')).toBeTruthy();

    presenceState = 'idle';
    await advance(4999);
    expect(agentsCalls(fetchMock)).toBe(1);

    await advance(1);
    expect(agentsCalls(fetchMock)).toBe(2);
    expect(screen.getByText('idle')).toBeTruthy();

    // One request per interval, no storm.
    await advance(15_000);
    expect(agentsCalls(fetchMock)).toBe(5);
  });

  it('pauses while the document is hidden and resumes when visible', async () => {
    const fetchMock = stubFetch();
    renderPanel();
    await flush();
    expect(agentsCalls(fetchMock)).toBe(1);

    act(() => setVisibility('hidden'));
    await advance(15_000);
    expect(agentsCalls(fetchMock)).toBe(1);

    act(() => setVisibility('visible'));
    await advance(4999);
    expect(agentsCalls(fetchMock)).toBe(1);
    await advance(1);
    expect(agentsCalls(fetchMock)).toBe(2);
  });

  it('clears the interval on unmount and never fetches afterwards', async () => {
    const fetchMock = stubFetch();
    const view = renderPanel();
    await flush();
    await advance(5000);
    expect(agentsCalls(fetchMock)).toBe(2);

    view.unmount();
    await advance(15_000);
    expect(agentsCalls(fetchMock)).toBe(2);
  });

  it('keeps the existing mount and reloadKey refetch', async () => {
    const fetchMock = stubFetch();
    const { rerender } = renderPanel();
    await flush();
    expect(agentsCalls(fetchMock)).toBe(1);

    rerender(<CoordinationPanel project="TaskFlow" capabilities={['read']} reloadKey={1} />);
    await flush();
    expect(agentsCalls(fetchMock)).toBe(2);

    await advance(5000);
    expect(agentsCalls(fetchMock)).toBe(3);
  });

  it('does not overlap a request already in flight', async () => {
    let hang = false;
    let release!: () => void;
    const fetchMock = vi.fn((url: string) => {
      if (url === '/api/coordination/agents') {
        if (hang) {
          return new Promise<Response>((resolve) => {
            release = () => resolve(jsonResponse(200, agentPayload('idle')));
          });
        }
        return Promise.resolve(jsonResponse(200, agentPayload(presenceState)));
      }
      if (url.startsWith('/api/coordination/blockers')) return Promise.resolve(jsonResponse(200, []));
      if (url.startsWith('/api/coordination/history')) return Promise.resolve(jsonResponse(200, []));
      return Promise.resolve(
        jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPanel();
    await flush();
    expect(agentsCalls(fetchMock)).toBe(1);

    hang = true;
    await advance(5000);
    expect(agentsCalls(fetchMock)).toBe(2);
    await advance(5000);
    expect(agentsCalls(fetchMock)).toBe(2);

    hang = false;
    release();
    await flush();
    expect(screen.getByText('idle')).toBeTruthy();

    await advance(5000);
    expect(agentsCalls(fetchMock)).toBe(3);
  });
});
