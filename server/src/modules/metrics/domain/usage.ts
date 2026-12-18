// Metrics domain - token, cost, error-rate and date-window calculations
// (modules/metrics/domain/usage.ts). Pure functions over the port types; a
// null token counter (the port yields null for absent or wrong-typed fields)
// counts as zero - see spec 5.2.
import type { OpenCodeModelRates, OpenCodeTokenCounts } from '../../../integrations/opencode/index.js';

/** Headline tokens: input + output + reasoning. Cache read is excluded from
 *  every headline count (spec 5.2) and cache write is unused in v1. */
export function sumTokens(t: OpenCodeTokenCounts): number {
  return (t.input ?? 0) + (t.output ?? 0) + (t.reasoning ?? 0);
}

const zero = (n: number | null): number => n ?? 0;

/** List-price estimate (spec 5.3). Cache write is NOT in the formula - it is
 *  captured in the port type but unused in v1. */
export function costUsd(t: OpenCodeTokenCounts, rate: OpenCodeModelRates): number {
  return (
    (zero(t.input) / 1e6) * rate.rateIn +
    ((zero(t.output) + zero(t.reasoning)) / 1e6) * rate.rateOut +
    (zero(t.cacheRead) / 1e6) * rate.rateCacheRead
  );
}

/** UTC day bucket of an ISO instant (`YYYY-MM-DD`). */
export function utcDay(iso: string): string {
  return new Date(iso).toISOString().slice(0, 10);
}

/** Inclusive UTC-day window over `updated_at`. `since`/`until` are
 *  `YYYY-MM-DD`; unset (null) is unbounded on that side. All-time (both unset)
 *  includes everything; a null `updatedAt` is excluded from any bounded range
 *  and included all-time (spec 5.1). */
export function inDateRange(updatedAt: string | null, since: string | null, until: string | null): boolean {
  if (since === null && until === null) return true;
  if (updatedAt === null) return false;
  const day = utcDay(updatedAt);
  if (since !== null && day < since) return false;
  if (until !== null && day > until) return false;
  return true;
}

/** Per-field sums of one session list. A session whose `tokens` object is
 *  absent contributes zero to the token sums but still counts in `total` and
 *  in `by_outcome`. */
export interface SessionAggregate {
  total: number;
  input: number;
  output: number;
  reasoning: number;
  cache_read: number;
  headline: number;
  by_outcome: { succeeded: number; failed: number; interrupted: number; unknown: number };
}

/** Aggregate token sums and outcome counts over in-scope sessions. */
export function aggregateSessions(rows: readonly { tokens: OpenCodeTokenCounts | null; outcome?: string | null }[]): SessionAggregate {
  const out: SessionAggregate = {
    total: rows.length,
    input: 0,
    output: 0,
    reasoning: 0,
    cache_read: 0,
    headline: 0,
    by_outcome: { succeeded: 0, failed: 0, interrupted: 0, unknown: 0 },
  };
  for (const row of rows) {
    if (row.tokens !== null) {
      out.input += zero(row.tokens.input);
      out.output += zero(row.tokens.output);
      out.reasoning += zero(row.tokens.reasoning);
      out.cache_read += zero(row.tokens.cacheRead);
      out.headline += sumTokens(row.tokens);
    }
    switch (row.outcome) {
      case 'succeeded':
        out.by_outcome.succeeded += 1;
        break;
      case 'failed':
        out.by_outcome.failed += 1;
        break;
      case 'interrupted':
        out.by_outcome.interrupted += 1;
        break;
      default:
        out.by_outcome.unknown += 1;
    }
  }
  return out;
}

/** Error rate over sessions that have usage (a `tokens` object): sessions
 *  without usage are excluded from numerator and denominator; an unknown
 *  outcome counts only in the denominator (spec 4.5, boss ruling). */
export function errorRate(
  rows: readonly { tokens: OpenCodeTokenCounts | null; outcome?: string | null }[],
): { value: number | null; failed: number; interrupted: number; denominator: number } {
  let failed = 0;
  let interrupted = 0;
  let denominator = 0;
  for (const row of rows) {
    if (row.tokens === null) continue;
    denominator += 1;
    if (row.outcome === 'failed') failed += 1;
    else if (row.outcome === 'interrupted') interrupted += 1;
  }
  if (denominator === 0) return { value: null, failed, interrupted, denominator };
  // 4 decimals: the UI shows one decimal of a percent (e.g. 0.0556 -> 5.6%).
  return { value: Math.round(((failed + interrupted) / denominator) * 10_000) / 10_000, failed, interrupted, denominator };
}

/** A session row already mapped to its registered agent (`agent_name` is null
 *  when the session has no registered agent; spec 5.4). */
export interface MappedSession {
  agent_name: string | null;
  tokens: OpenCodeTokenCounts | null;
}

/** The registered agent with the largest headline-token sum over the mapped
 *  rows. Sessions without a registered agent do not contribute; ties break
 *  alphabetically by name. */
export function busiestAgent(rows: readonly MappedSession[]): { name: string; tokens: number } | null {
  const byName = new Map<string, number>();
  for (const row of rows) {
    if (row.agent_name === null) continue;
    byName.set(row.agent_name, (byName.get(row.agent_name) ?? 0) + (row.tokens === null ? 0 : sumTokens(row.tokens)));
  }
  let best: { name: string; tokens: number } | null = null;
  for (const name of [...byName.keys()].sort()) {
    const t = byName.get(name) ?? 0;
    if (best === null || t > best.tokens) best = { name, tokens: t };
  }
  return best;
}
