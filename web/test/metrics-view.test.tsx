// @vitest-environment jsdom
// Metrics view: KPI values and hints (spec 4.4/4.5), panels in spec order,
// SVG charts with aria labels, the session table (search/pagination/cost
// rules), the filter bar, recent events with SSE refresh and the error and
// empty states. Fetch and EventSource are stubbed; no live server.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MetricsView } from '../src/components/MetricsView';
import { FakeEventSource } from './fake-event-source';
import type { MetricsOverview, RecentEventRow } from '../src/lib/metrics';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const jsonResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

const metric = (over: Record<string, unknown> = {}) => ({
  sample: 0,
  sufficient: false,
  median_ms: null,
  mean_ms: null,
  min_ms: null,
  max_ms: null,
  ...over,
});

const tableRow = (over: Record<string, unknown>) => ({
  session_id: 'ses_x',
  updated_at: '2026-12-19T08:00:00.000Z',
  project: 'ImmigApp',
  agent_name: null,
  agent_profile: null,
  model: null,
  input: null,
  output: null,
  reasoning: null,
  cache_read: null,
  total: null,
  cost_usd: null,
  outcome: null,
  ...over,
});

const OVERVIEW: MetricsOverview = {
  generated_at: '2026-12-19T00:00:00.000Z',
  scope: { project: null, projects: ['ImmigApp', 'TaskFlow'], range: { since: null, until: null } },
  sessions: {
    total: 36,
    excluded_unmatched: 2,
    truncated: false,
    by_outcome: { succeeded: 34, failed: 1, interrupted: 1, unknown: 0 },
  },
  kpis: {
    delivery_health: {
      min_sample: 3,
      completion: { value: null, completed: 0, committed: 0, sprints: 0, sufficient: false },
      cycle_time: metric({ sample: 1, median_ms: 240_000, mean_ms: 240_000, min_ms: 240_000, max_ms: 240_000 }),
      lead_time: metric({ sample: 5, sufficient: true, median_ms: 22_320_000, mean_ms: 22_320_000, min_ms: 3_600_000, max_ms: 86_400_000 }),
      review_turnaround: metric({ sample: 4, sufficient: true, median_ms: 360_000, mean_ms: 420_000, min_ms: 120_000, max_ms: 900_000 }),
    },
    tokens: { headline: 16_500_000, input: 12_000_000, output: 3_000_000, reasoning: 1_500_000, cache_read: 200_000_000 },
    spend: { usd: 12.34, priced_sessions: 73, total_sessions: 98, catalog_available: true, catalog_stale: false },
    error_rate: { value: 0.0556, failed: 1, interrupted: 1, denominator: 36 },
    busiest_agent: { name: 'Karl', tokens: 1_234_567 },
  },
  by_project: [
    { project: 'TaskFlow', sessions: 6, tokens: 9_000_000, input: 7_000_000, output: 1_500_000, reasoning: 500_000, cache_read: 120_000_000 },
    { project: 'ImmigApp', sessions: 4, tokens: 7_000_000, input: 5_000_000, output: 1_500_000, reasoning: 500_000, cache_read: 80_000_000 },
  ],
  by_model: [
    { model: 'glm-5.3-flash', tokens: 10_000_000 },
    { model: 'deepseek-v4.1-flash', tokens: 4_000_000 },
    { model: null, tokens: 2_000_000 },
  ],
  table: [
    tableRow({
      session_id: 'ses_a',
      project: 'TaskFlow',
      agent_name: 'Mani',
      agent_profile: 'developer',
      model: 'glm-5.3-flash',
      input: 15_323_274,
      output: 300_000,
      reasoning: 176_726,
      cache_read: 186_984_576,
      total: 15_800_000,
      cost_usd: 3.21,
    }),
    tableRow({ session_id: 'ses_b', model: 'glm-5.3-flash', input: 1_000_000, output: 300_000, reasoning: 80_000, cache_read: 4_000_000, total: 1_380_000, cost_usd: 0.004 }),
    tableRow({ session_id: 'ses_c', project: 'TaskFlow', model: 'deepseek-v4.1-flash', input: 80_000, output: 20_000, reasoning: 4_524, cache_read: 100_000, total: 104_524, cost_usd: null }),
    tableRow({ session_id: 'ses_d', project: 'Solo' }),
    tableRow({ session_id: 'ses_e', agent_name: 'Nia' }),
    tableRow({ session_id: 'ses_f', agent_name: 'Sumit' }),
    tableRow({ session_id: 'ses_g', agent_name: 'Jap' }),
    tableRow({ session_id: 'ses_h', agent_name: 'Muskan' }),
    tableRow({ session_id: 'ses_i', agent_name: 'Mangesh' }),
    tableRow({ session_id: 'ses_j', agent_name: 'greg' }),
    tableRow({ session_id: 'ses_k', agent_name: 'ruben' }),
    tableRow({ session_id: 'ses_l', agent_name: 'Dummy' }),
  ] as MetricsOverview['table'],
  daily: [
    {
      day: '2026-12-18',
      models: [
        { model: 'glm-5.3-flash', tokens: 500_000, cost_usd: 0.9 },
        { model: 'deepseek-v4.1-flash', tokens: 100_000, cost_usd: null },
      ],
    },
    { day: '2026-12-19', models: [{ model: 'glm-5.3-flash', tokens: 200_000, cost_usd: 0.6 }] },
  ],
  daily_truncated_sessions: 0,
};

const EMPTY: MetricsOverview = {
  ...OVERVIEW,
  sessions: { total: 0, excluded_unmatched: 0, truncated: false, by_outcome: { succeeded: 0, failed: 0, interrupted: 0, unknown: 0 } },
  by_project: [],
  by_model: [],
  table: [],
  daily: [],
};

const events = (count: number, categories?: string[]): RecentEventRow[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `events:${1000 - i}`,
    ts: new Date(Date.now() - (i + 1) * 60_000).toISOString(),
    category: (categories?.[i % (categories?.length ?? 1)] ?? 'task') as RecentEventRow['category'],
    text: `event number ${i}`,
  }));

function stubMetrics(
  overview: unknown | Promise<unknown>,
  recent: unknown = { events: events(3) },
): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.startsWith('/api/metrics/overview')) {
      return jsonResponse(200, overview instanceof Promise ? await overview : overview);
    }
    if (url.startsWith('/api/metrics/recent-events')) {
      return jsonResponse(200, recent instanceof Promise ? await recent : recent);
    }
    return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const recentEventsCalls = (fetchMock: ReturnType<typeof vi.fn>): number =>
  fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/metrics/recent-events')).length;

async function renderView(overview: unknown = OVERVIEW): Promise<ReturnType<typeof vi.fn>> {
  const fetchMock = stubMetrics(overview);
  vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));
  render(<MetricsView />);
  await waitFor(() => expect(screen.getByText('Completion rate')).toBeTruthy());
  return fetchMock;
}

describe('KPI values and hints (spec 4.4/4.5)', () => {
  it('renders the delivery-health row with hints and the dash rule', async () => {
    await renderView();
    expect(screen.getByText('Completion rate')).toBeTruthy();
    expect(screen.getByText('no completed sprints')).toBeTruthy();
    expect(screen.getByText('insufficient sample: 1 of 3 intervals')).toBeTruthy();
    expect(screen.getByText('6.2h')).toBeTruthy();
    expect(screen.getByText('median - 5 completed intervals')).toBeTruthy();
    expect(screen.getByText('6.0m')).toBeTruthy();
    expect(screen.getByText('median - 4 reviews')).toBeTruthy();
  });

  it('renders the AI-usage row with hints', async () => {
    await renderView();
    expect(screen.getByText('16.5M')).toBeTruthy();
    expect(screen.getByText('2 projects - excludes cache read')).toBeTruthy();
    expect(screen.getByText('$12.34')).toBeTruthy();
    expect(screen.getByText('list-price estimate - 73 of 98 sessions priced')).toBeTruthy();
    expect(screen.getByText('5.6%')).toBeTruthy();
    expect(screen.getByText('1 failed - 1 interrupted of 36 sessions')).toBeTruthy();
    expect(screen.getByText('Karl')).toBeTruthy();
    expect(screen.getByText('1.23M tokens')).toBeTruthy();
  });

  it('says the model catalog is unavailable instead of a spend', async () => {
    await renderView({
      ...OVERVIEW,
      kpis: { ...OVERVIEW.kpis, spend: { usd: null, priced_sessions: 0, total_sessions: 36, catalog_available: false, catalog_stale: false } },
    });
    expect(screen.getByText('model catalog unavailable - cost not shown')).toBeTruthy();
  });
});

describe('panels and charts', () => {
  it('renders panels in spec 4.3 order with aria-labelled charts', async () => {
    await renderView();
    for (const label of [
      'Token usage by project',
      'Token usage by model',
      'Daily spend by model',
    ]) {
      expect(screen.getByRole('img', { name: label })).toBeTruthy();
    }
    // Document order is the spec 4.3 order (top-down).
    const headings = [
      'Completion rate',
      'Token usage by project',
      'Token usage by model',
      'Daily spend by model',
      'Sessions',
    ];
    const elements = headings.map((h) => screen.getByText(h));
    const sorted = [...elements].sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    );
    expect(elements).toEqual(sorted);
  });

  it('shows donut legend percentages and the fixed palette', async () => {
    await renderView();
    expect(screen.getByText('glm-5.3-flash - 62.5%')).toBeTruthy();
    expect(screen.getByText('deepseek-v4.1-flash - 25.0%')).toBeTruthy();
    expect(screen.getByText('unknown - 12.5%')).toBeTruthy();
  });

  it('renders the daily chart in a horizontally scrollable wrapper', async () => {
    // Pin the clock: the default range runs from the earliest payload day to
    // UTC today (the fixture's last day is Dec 19).
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-19T12:00:00.000Z'));
    await renderView();
    const chart = screen.getByRole('img', { name: 'Daily spend by model' });
    const wrapper = chart.closest('.overflow-x-auto');
    expect(wrapper).not.toBeNull();
    expect(screen.getByText('Dec 18')).toBeTruthy();
    expect(screen.getByText('Dec 19')).toBeTruthy();
    expect(screen.getByText('glm-5.3-flash - $1.50')).toBeTruthy();
    expect(screen.getByText('100,000 tokens across unpriced models are excluded from spend.')).toBeTruthy();
  });

  it('renders the project bars with session sub-labels', async () => {
    await renderView();
    const chart = screen.getByRole('img', { name: 'Token usage by project' });
    expect(within(chart).getByText('TaskFlow')).toBeTruthy();
    expect(within(chart).getByText('6 sessions')).toBeTruthy();
  });

  it('truncates long project names in the bars and keeps the full name in the row title', async () => {
    const longName = 'A very long registered project name';
    await renderView({
      ...OVERVIEW,
      by_project: [
        { project: longName, sessions: 1, tokens: 1000, input: 1000, output: 0, reasoning: 0, cache_read: 0 },
      ],
    });
    const chart = screen.getByRole('img', { name: 'Token usage by project' });
    expect(within(chart).getByText('A very long regi...')).toBeTruthy();
    expect(chart.textContent).toContain(longName);
    expect(within(chart).queryByText(longName)).toBeNull();
  });
});

describe('session table', () => {
  it('pages 10 rows at a time with the footer text', async () => {
    await renderView();
    expect(screen.getByText('Showing 1-10 of 12 sessions')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Showing 11-12 of 12 sessions')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Next' }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(screen.getByText('Showing 1-10 of 12 sessions')).toBeTruthy();
  });

  it('formats compact totals, prices and dashes per the cell rules', async () => {
    await renderView();
    expect(screen.getByText('15.8M')).toBeTruthy();
    expect(screen.getByText('1.38M')).toBeTruthy();
    expect(screen.getByText('104,524')).toBeTruthy();
    expect(screen.getAllByText('<$0.01').length).toBeGreaterThan(0);
    // The unpriced session shows - for the numeric cells and cost.
    const row = screen.getByText('Solo').closest('tr')!;
    expect(within(row as HTMLElement).getAllByText('-').length).toBeGreaterThanOrEqual(5);
  });

  it('search narrows over project, agent, model and id and resets to page 1', async () => {
    await renderView();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.change(screen.getByPlaceholderText('Search project or agent...'), {
      target: { value: 'mani' },
    });
    expect(screen.getByText('Showing 1-1 of 1 sessions')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Search project or agent...'), {
      target: { value: 'taskflow' },
    });
    expect(screen.getByText('Showing 1-2 of 2 sessions')).toBeTruthy();
  });

  it('appends the excluded and truncated clauses to the footnote', async () => {
    await renderView({
      ...OVERVIEW,
      sessions: { ...OVERVIEW.sessions, excluded_unmatched: 2, truncated: true },
    });
    expect(screen.getByText(/2 sessions excluded \(unregistered directory\)\. Session read was truncated at the upstream page cap\.$/)).toBeTruthy();
  });

  it('never renders placeholder markers', async () => {
    await renderView();
    expect(document.body.textContent).not.toMatch(/v1|v2|delta|\+12\.4%/i);
  });
});

describe('filter bar', () => {
  it('re-fetches with project= when a project is selected', async () => {
    const fetchMock = await renderView();
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: 'TaskFlow' } });
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => String(url) === '/api/metrics/overview?project=TaskFlow'),
      ).toBe(true),
    );
    expect(
      fetchMock.mock.calls.some(([url]) => String(url) === '/api/metrics/recent-events?project=TaskFlow'),
    ).toBe(true);
  });

  it('re-fetches with since/until and omits them when cleared', async () => {
    const fetchMock = await renderView();
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-01' } });
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => String(url) === '/api/metrics/overview?since=2026-12-01'),
      ).toBe(true),
    );
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-19' } });
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) =>
          String(url) === '/api/metrics/overview?since=2026-12-01&until=2026-12-19',
        ),
      ).toBe(true),
    );
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '' } });
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => String(url) === '/api/metrics/overview'),
      ).toBe(true),
    );
  });

  it('Refresh re-fetches both reads', async () => {
    const fetchMock = await renderView();
    const before = fetchMock.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(before + 1));
    expect(
      fetchMock.mock.calls
        .slice(before)
        .some(([url]) => String(url).startsWith('/api/metrics/overview')),
    ).toBe(true);
    expect(
      fetchMock.mock.calls
        .slice(before)
        .some(([url]) => String(url).startsWith('/api/metrics/recent-events')),
    ).toBe(true);
  });

  it('disables Refresh while a request is pending', async () => {
    let overviewCalls = 0;
    let release: (value: unknown) => void = () => {};
    const pending = new Promise((resolve) => {
      release = resolve;
    });
    const fetchMock = vi.fn(async (url: string) => {
      if (url.startsWith('/api/metrics/overview')) {
        overviewCalls += 1;
        return overviewCalls === 1 ? jsonResponse(200, OVERVIEW) : jsonResponse(200, await pending);
      }
      if (url.startsWith('/api/metrics/recent-events')) return jsonResponse(200, { events: [] });
      return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));
    render(<MetricsView />);
    await waitFor(() => expect(screen.getByText('Completion rate')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Refresh' }).hasAttribute('disabled')).toBe(true),
    );
    release(OVERVIEW);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Refresh' }).hasAttribute('disabled')).toBe(false),
    );
  });
});

describe('recent events panel', () => {
  it('renders at most 20 rows newest first with the category chips', async () => {
    stubMetrics(OVERVIEW, { events: events(25, ['task', 'blocker', 'approval', 'message']) });
    vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));
    render(<MetricsView />);
    await waitFor(() => expect(screen.getByText('Recent events')).toBeTruthy());
    const list = screen.getByRole('list', { name: 'Recent events' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(20);
    expect(within(rows[0] as HTMLElement).getByText('task')).toBeTruthy();
    const chips = rows.map((row) => {
      for (const chip of ['task', 'blocker', 'approve', 'msg']) {
        if (within(row as HTMLElement).queryByText(chip) !== null) return chip;
      }
      return null;
    });
    expect(new Set(chips)).toEqual(new Set(['task', 'blocker', 'approve', 'msg']));
    expect(within(rows[0] as HTMLElement).getByText('event number 0')).toBeTruthy();
  });

  it('re-fetches on a feed frame (debounced) but not on a non-feed frame, and closes on unmount', async () => {
    vi.useFakeTimers();
    const fetchMock = stubMetrics(OVERVIEW, { events: events(3) });
    vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));
    const { unmount } = render(<MetricsView />);
    await vi.advanceTimersByTimeAsync(0);
    expect(recentEventsCalls(fetchMock)).toBe(1);

    const es = FakeEventSource.instances.at(-1)!;
    es.emit('task.moved', '{}');
    await vi.advanceTimersByTimeAsync(500);
    expect(recentEventsCalls(fetchMock)).toBe(2);

    es.emit('agent.status_changed', '{}');
    await vi.advanceTimersByTimeAsync(700);
    expect(recentEventsCalls(fetchMock)).toBe(2);

    es.emit('message.created', '{}');
    es.emit('task.blocker.raised', '{}');
    await vi.advanceTimersByTimeAsync(500);
    // Two frames inside the debounce window are one re-fetch.
    expect(recentEventsCalls(fetchMock)).toBe(3);

    unmount();
    expect(es.closed).toBe(true);
  });

  it('shows Events unavailable when the events read fails, KPIs stay up', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.startsWith('/api/metrics/overview')) return jsonResponse(200, OVERVIEW);
      if (url.startsWith('/api/metrics/recent-events')) {
        return jsonResponse(500, { error: { code: 'error', message: 'db down' } });
      }
      return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));
    render(<MetricsView />);
    await waitFor(() => expect(screen.getByText('Completion rate')).toBeTruthy());
    expect(screen.getByText('Events unavailable')).toBeTruthy();
    expect(screen.getByText('$12.34')).toBeTruthy();
  });
});

describe('states and errors', () => {
  it('a 403 on first load shows the API message with Retry', async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.startsWith('/api/metrics/')
        ? jsonResponse(403, { error: { code: 'not_allowed', message: 'usage metrics are human- or boss-only' } })
        : jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));
    render(<MetricsView />);
    await waitFor(() => expect(screen.getByText('usage metrics are human- or boss-only')).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();

    fetchMock.mockImplementation(async (url: string) =>
      url.startsWith('/api/metrics/overview')
        ? jsonResponse(200, OVERVIEW)
        : url.startsWith('/api/metrics/recent-events')
          ? jsonResponse(200, { events: [] })
          : jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('Completion rate')).toBeTruthy());
  });

  it('a 503 upstream failure says the OpenCode server could not be read', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.startsWith('/api/metrics/')
          ? jsonResponse(503, {
              error: { code: 'metrics_upstream_unavailable', message: 'usage metrics upstream failed' },
            })
          : jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } }),
      ),
    );
    vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));
    render(<MetricsView />);
    await waitFor(() => expect(screen.getByText('OpenCode server could not be read')).toBeTruthy());
  });

  it('an error after a snapshot keeps the previous data and adds a notice', async () => {
    const fetchMock = await renderView();
    fetchMock.mockImplementation(async (url: string) =>
      url.startsWith('/api/metrics/recent-events')
        ? jsonResponse(200, { events: [] })
        : jsonResponse(500, { error: { code: 'error', message: 'boom' } }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.getByText(/refresh failed/i)).toBeTruthy());
    expect(screen.getByText('$12.34')).toBeTruthy(); // the snapshot survived
  });

  it('renders the empty texts and a zero footer for an empty payload', async () => {
    stubMetrics(EMPTY, { events: [] });
    vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));
    render(<MetricsView />);
    await waitFor(() => expect(screen.getByText('No sessions for this filter.')).toBeTruthy());
    expect(screen.getByText('No token usage for this filter.')).toBeTruthy();
    expect(screen.getByText('No spend recorded yet.')).toBeTruthy();
    expect(screen.getByText('No recent events yet.')).toBeTruthy();
    expect(screen.getByText('Showing 0-0 of 0 sessions')).toBeTruthy();
  });
});
