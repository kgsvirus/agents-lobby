// Metrics domain - payload types (modules/metrics/domain/types.ts).
//
// These mirror the API contract in the metrics design spec 6.4/6.5 field for
// field; the overview deliberately carries NO recent-events rows (the panel
// reads those from the recent-events route, so an SSE-triggered refresh never
// re-reads OpenCode).
import type { DurationMetric } from '../../reporting/domain/report.js';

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
