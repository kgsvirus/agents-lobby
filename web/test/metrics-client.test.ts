// Web metrics client: URL construction (only non-empty params), envelope
// adaptation to ApiError, and header rules. Fetch is stubbed; no live server.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/lib/api';
import {
  fetchMetricsOverview,
  fetchRecentEvents,
  type MetricsOverview,
  type RecentEventRow,
} from '../src/lib/metrics';

const jsonResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

const overviewPayload = {
  generated_at: '2026-12-19T00:00:00.000Z',
  scope: { project: null, projects: ['Agents-Lobby'], range: { since: null, until: null } },
  sessions: {
    total: 1,
    excluded_unmatched: 0,
    truncated: false,
    by_outcome: { succeeded: 1, failed: 0, interrupted: 0, unknown: 0 },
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
    spend: { usd: null, priced_sessions: 0, total_sessions: 1, catalog_available: false, catalog_stale: false },
    error_rate: { value: null, failed: 0, interrupted: 0, denominator: 0 },
    busiest_agent: null,
  },
  by_project: [],
  by_model: [],
  table: [],
  daily: [],
  daily_truncated_sessions: 0,
} satisfies MetricsOverview;

const recentPayload = {
  events: [
    {
      id: 'events:1',
      ts: '2026-12-19T00:00:00.000Z',
      category: 'task',
      text: 'boss created "Task one" in Agents-Lobby',
    },
  ] satisfies RecentEventRow[],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchMetricsOverview', () => {
  it('sends project, since and when until is given', async () => {
    const fetchMock = vi.fn(async (_url: string | URL, _init?: RequestInit) => jsonResponse(200, overviewPayload));
    vi.stubGlobal('fetch', fetchMock);
    const overview = await fetchMetricsOverview({
      project: 'Agents-Lobby',
      since: '2026-12-01',
      until: '2026-12-19',
    });
    expect(overview).toEqual(overviewPayload);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      '/api/metrics/overview?project=Agents-Lobby&since=2026-12-01&until=2026-12-19',
    );
  });

  it('sends no query for the all-time, all-projects read and skips empty params', async () => {
    const fetchMock = vi.fn(async (_url: string | URL, _init?: RequestInit) => jsonResponse(200, overviewPayload));
    vi.stubGlobal('fetch', fetchMock);
    await fetchMetricsOverview({ project: '', since: '', until: '2026-12-19' });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/metrics/overview?until=2026-12-19');

    await fetchMetricsOverview({});
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/metrics/overview');
  });
});

describe('fetchRecentEvents', () => {
  it('sends project and limit', async () => {
    const fetchMock = vi.fn(async (_url: string | URL, _init?: RequestInit) => jsonResponse(200, recentPayload));
    vi.stubGlobal('fetch', fetchMock);
    const result = await fetchRecentEvents({ project: 'Agents-Lobby', limit: 50 });
    expect(result).toEqual(recentPayload);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/metrics/recent-events?project=Agents-Lobby&limit=50');
  });

  it('includes limit only when it is a number', async () => {
    const fetchMock = vi.fn(async (_url: string | URL, _init?: RequestInit) => jsonResponse(200, recentPayload));
    vi.stubGlobal('fetch', fetchMock);
    await fetchRecentEvents({ project: 'Agents-Lobby' });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/metrics/recent-events?project=Agents-Lobby');

    await fetchRecentEvents({ project: 'Agents-Lobby', limit: undefined });
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/metrics/recent-events?project=Agents-Lobby');

    await fetchRecentEvents({ limit: 20 });
    expect(fetchMock.mock.calls[2]?.[0]).toBe('/api/metrics/recent-events?limit=20');

    await fetchRecentEvents({});
    expect(fetchMock.mock.calls[3]?.[0]).toBe('/api/metrics/recent-events');
  });
});

describe('metrics client error and header rules', () => {
  it('maps the error envelope to ApiError with code and message', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(403, { error: { code: 'not_allowed', message: 'usage metrics are human- or boss-only' } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchMetricsOverview({ project: 'Agents-Lobby' })).rejects.toMatchObject({
      name: 'ApiError',
      status: 403,
      code: 'not_allowed',
      message: 'usage metrics are human- or boss-only',
    });
    await expect(fetchRecentEvents({ project: 'Agents-Lobby' })).rejects.toBeInstanceOf(ApiError);
  });

  it('forwards writeHeaders(): JSON content type, Authorization only with a stored token', async () => {
    const fetchMock = vi.fn(async (_url: string | URL, _init?: RequestInit) => jsonResponse(200, overviewPayload));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('window', {
      sessionStorage: { getItem: () => 'tok-human' },
    });
    await fetchMetricsOverview({ project: 'Agents-Lobby' });
    let init = fetchMock.mock.calls[0]![1]!;
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer tok-human',
    });

    vi.stubGlobal('window', {
      sessionStorage: { getItem: () => null },
    });
    await fetchRecentEvents({ project: 'Agents-Lobby' });
    init = fetchMock.mock.calls[1]![1]!;
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
  });
});
