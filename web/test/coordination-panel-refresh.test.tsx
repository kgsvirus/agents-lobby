// @vitest-environment jsdom
// Presence is event-driven from the app-level SSE stream: the panel consumes
// the shared roster/typing state from its parent and never polls. A direct
// standalone render falls back to one agents fetch (no interval).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { CoordinationPanel } from '../src/components/CoordinationPanel';
import type { CoordinationAgent } from '../src/lib/coordination';

const jsonResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

const agent = (state: CoordinationAgent['presence']['state']): CoordinationAgent => ({
  name: 'dev',
  project: 'TaskFlow',
  role: 'developer',
  capabilities: ['read'],
  presence: { state, lastActivityAt: null, detail: null },
  workload: { openTasks: 1, activeTasks: 0 },
  lastSeenAt: null,
});

const calls = (fetchMock: ReturnType<typeof vi.fn>, url: string): number =>
  fetchMock.mock.calls.filter(([value]) => String(value) === url).length;

const flush = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/coordination/agents')
        return jsonResponse(200, {
          agents: [agent('working')],
          sessionWindow: { truncated: false, limit: 300 },
        });
      if (url.startsWith('/api/coordination/blockers')) return jsonResponse(200, []);
      if (url.startsWith('/api/coordination/history')) return jsonResponse(200, []);
      return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Coordination panel event-driven presence', () => {
  it('renders the shared roster from props and fetches no agents itself', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    const { rerender } = render(
      <CoordinationPanel project="TaskFlow" capabilities={['read']} agents={[agent('working')]} />,
    );
    await flush();
    expect(screen.getByText('working')).toBeTruthy();
    expect(calls(fetchMock, '/api/coordination/agents')).toBe(0);

    // The parent pushes the next SSE state through props; nothing is polled.
    rerender(
      <CoordinationPanel project="TaskFlow" capabilities={['read']} agents={[agent('idle')]} />,
    );
    await flush();
    expect(screen.getByText('idle')).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(calls(fetchMock, '/api/coordination/agents')).toBe(0);
  });

  it('falls back to one roster fetch when rendered standalone and never polls', async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    render(<CoordinationPanel project="TaskFlow" capabilities={['read']} />);
    await flush();
    expect(screen.getByText('working')).toBeTruthy();
    expect(calls(fetchMock, '/api/coordination/agents')).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(calls(fetchMock, '/api/coordination/agents')).toBe(1);
  });
});
