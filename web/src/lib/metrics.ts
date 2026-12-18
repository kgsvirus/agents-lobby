// Web metrics client (T8): the two human/boss-only metrics reads, adapted to
// the shared client transport (requestJson + withReconnect + writeHeaders, so
// the session cookie / pasted token ride along and a 401 reconnects once).
// Payload types mirror the metrics design spec 6.5 field for field; the
// overview deliberately carries NO recent-events rows - the panel reads those
// from the recent-events route, so an SSE-triggered refresh never re-reads
// OpenCode.
import { requestJson, withReconnect, writeHeaders } from './api';

export interface DurationMetric {
  sample: number;
  sufficient: boolean;
  median_ms: number | null;
  mean_ms: number | null;
  min_ms: number | null;
  max_ms: number | null;
}

export interface MetricsOverview {
  generated_at: string;
  scope: {
    project: string | null;
    projects: string[];
    range: { since: string | null; until: string | null };
  };
  sessions: {
    total: number;
    excluded_unmatched: number;
    truncated: boolean;
    by_outcome: { succeeded: number; failed: number; interrupted: number; unknown: number };
  };
  kpis: {
    delivery_health: {
      min_sample: number;
      completion: {
        value: number | null;
        completed: number;
        committed: number;
        sprints: number;
        sufficient: boolean;
      };
      cycle_time: DurationMetric;
      lead_time: DurationMetric;
      review_turnaround: DurationMetric;
    };
    tokens: { headline: number; input: number; output: number; reasoning: number; cache_read: number };
    spend: {
      usd: number | null;
      priced_sessions: number;
      total_sessions: number;
      catalog_available: boolean;
      catalog_stale: boolean;
    };
    error_rate: { value: number | null; failed: number; interrupted: number; denominator: number };
    busiest_agent: { name: string; tokens: number } | null;
  };
  by_project: Array<{
    project: string;
    sessions: number;
    tokens: number;
    input: number;
    output: number;
    reasoning: number;
    cache_read: number;
  }>;
  by_model: Array<{ model: string | null; tokens: number }>;
  table: Array<{
    session_id: string;
    updated_at: string | null;
    project: string;
    agent_name: string | null;
    agent_profile: string | null;
    model: string | null;
    input: number | null;
    output: number | null;
    reasoning: number | null;
    cache_read: number | null;
    total: number | null;
    cost_usd: number | null;
    outcome: string | null;
  }>;
  daily: Array<{ day: string; models: Array<{ model: string; tokens: number; cost_usd: number | null }> }>;
  daily_truncated_sessions: number;
}

/** One composed row of the recent-events feed (spec 6.4). */
export interface RecentEventRow {
  /** `<source>:<row id>` (e.g. `events:123`, `approval:45`, `message:900`). */
  id: string;
  ts: string;
  category: 'task' | 'blocker' | 'approval' | 'message';
  text: string;
}

/** Only non-empty params reach the query string; an unset value is all-time /
 *  all-projects on the server, so it stays off the URL. */
const query = (params: Record<string, string | number | undefined>): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === 'number') {
      search.set(key, String(value));
    } else if (typeof value === 'string' && value !== '') {
      search.set(key, value);
    }
  }
  const qs = search.toString();
  return qs === '' ? '' : `?${qs}`;
};

export const fetchMetricsOverview = (params: {
  project?: string;
  since?: string;
  until?: string;
} = {}): Promise<MetricsOverview> =>
  withReconnect(() =>
    requestJson<MetricsOverview>(
      `/api/metrics/overview${query({ project: params.project, since: params.since, until: params.until })}`,
      { headers: writeHeaders() },
    ),
  );

export const fetchRecentEvents = (params: {
  project?: string;
  /** Integer 1..50 on the server; default 20 when absent. */
  limit?: number;
} = {}): Promise<{ events: RecentEventRow[] }> =>
  withReconnect(() =>
    requestJson<{ events: RecentEventRow[] }>(
      `/api/metrics/recent-events${query({ project: params.project, limit: params.limit })}`,
      { headers: writeHeaders() },
    ),
  );
