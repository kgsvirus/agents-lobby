// @vitest-environment jsdom
// Metrics rail entry: Metrics is the first module (before Chat room), clicking
// it opens the Metrics view, a fresh render still lands on Chat, the app
// sidebar content is not rendered while Metrics is active and the content bar
// trigger is hidden (there is no sidebar to toggle).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../src/App';
import { Rail } from '../src/components/Rail';
import { FakeEventSource } from './fake-event-source';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const jsonResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

const OVERVIEW = {
  generated_at: '2026-12-19T00:00:00.000Z',
  scope: { project: null, projects: ['TaskFlow'], range: { since: null, until: null } },
  sessions: {
    total: 0,
    excluded_unmatched: 0,
    truncated: false,
    by_outcome: { succeeded: 0, failed: 0, interrupted: 0, unknown: 0 },
  },
  kpis: {
    delivery_health: {
      min_sample: 3,
      completion: { value: null, completed: 0, committed: 0, sprints: 0, sufficient: false },
      cycle_time: { sample: 0, sufficient: false, median_ms: null, mean_ms: null, min_ms: null, max_ms: null },
      lead_time: { sample: 0, sufficient: false, median_ms: null, mean_ms: null, min_ms: null, max_ms: null },
      review_turnaround: { sample: 0, sufficient: false, median_ms: null, mean_ms: null, min_ms: null, max_ms: null },
    },
    tokens: { headline: 0, input: 0, output: 0, reasoning: 0, cache_read: 0 },
    spend: { usd: null, priced_sessions: 0, total_sessions: 0, catalog_available: true, catalog_stale: false },
    error_rate: { value: null, failed: 0, interrupted: 0, denominator: 0 },
    busiest_agent: null,
  },
  by_project: [],
  by_model: [],
  table: [],
  daily: [],
  daily_truncated_sessions: 0,
};

function stubAppFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/auth-mode') return jsonResponse(200, { mode: 'open' });
      if (url === '/api/agents') return jsonResponse(200, []);
      if (url === '/api/last-activity') return jsonResponse(200, {});
      if (url === '/api/projects') {
        return jsonResponse(200, [{ id: 1, name: 'TaskFlow', path: 'C:/x/TaskFlow' }]);
      }
      if (url.startsWith('/api/messages')) {
        return jsonResponse(200, { messages: [], hasMore: false });
      }
      if (url === '/api/tasks/meta') {
        return jsonResponse(200, {
          phases: [
            'Planning',
            'Requirements',
            'System Design',
            'Implementation plan',
            'Implementation',
            'Testing',
            'Deployment',
            'Maintenance',
          ],
          statuses: ['To do', 'On-going', 'Ready for testing', 'Testing', 'For approval', 'Done'],
          capabilities: [],
        });
      }
      if (url === '/api/tasks/counts') return jsonResponse(200, {});
      if (url.startsWith('/api/metrics/overview')) return jsonResponse(200, OVERVIEW);
      if (url.startsWith('/api/metrics/recent-events')) return jsonResponse(200, { events: [] });
      return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
    }),
  );
  vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));
}

describe('Rail module list', () => {
  it('lists Metrics first, before Chat room, Projects and Office', () => {
    const { container } = render(
      <Rail module="chat" onModule={() => {}} theme="dark" onTheme={() => {}} />,
    );
    const nav = within(container).getByRole('navigation');
    const all = within(nav).getAllByRole('button');
    const names = ['Metrics', 'Chat room', 'Projects', 'Office'];
    const indices = names.map((name) => all.findIndex((b) => b.getAttribute('aria-label') === name));
    expect(indices).not.toContain(-1);
    expect(indices).toEqual([...indices].sort((a, b) => a - b));
  });

  it('opens the Metrics module from the rail', () => {
    const onModule = vi.fn();
    render(<Rail module="chat" onModule={onModule} theme="dark" onTheme={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Metrics' }));
    expect(onModule).toHaveBeenCalledWith('metrics');
  });
});

describe('App metrics module (D54: Metrics is the default landing)', () => {
  it('a fresh render defaults to Metrics, not Chat', async () => {
    stubAppFetch();
    render(<App />);
    await waitFor(() => expect(screen.getByText('Completion rate')).toBeTruthy());
    expect(screen.queryByText('Conversations')).toBeNull(); // no chat sidebar
    expect(within(screen.getByRole('navigation', { name: 'breadcrumb' })).getByText('Metrics')).toBeTruthy();
    expect(document.querySelector('[data-slot="sidebar-trigger"]')).toBeNull();
    // The floating boss launcher is enabled in Metrics too (D54).
    expect(screen.getByRole('button', { name: 'Chat with Boss' })).toBeTruthy();
  });

  it('clicking Chat room still opens Chat', async () => {
    stubAppFetch();
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Chat room' }));
    await waitFor(() => expect(screen.getByText('Conversations')).toBeTruthy());
    expect(screen.queryByText('Completion rate')).toBeNull();
    expect(screen.getByText('Chat room')).toBeTruthy();
  });
});
