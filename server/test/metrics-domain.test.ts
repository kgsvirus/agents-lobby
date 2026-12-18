// Metrics domain helpers: pure calculations only - cost, error rate, UTC day
// window, headline token sums, project path mapping and recent-event text.
// Expected values come from the spec (docs/superpowers/specs/
// 2026-12-19-metrics-module-design.md sections 4.5, 5.2-5.5, 6.4).
import { describe, expect, it } from 'vitest';
import type { OpenCodeTokenCounts, OpenCodeModelRates, OpenCodeUsageSession } from '../src/integrations/opencode/index.js';
import type { MetricsOverview, RecentEventRow } from '../src/modules/metrics/domain/types.js';
import {
  aggregateSessions,
  busiestAgent,
  costUsd,
  errorRate,
  inDateRange,
  sumTokens,
  utcDay,
} from '../src/modules/metrics/domain/usage.js';
import { normalizeProjectPath, projectPathIndex, resolveProject } from '../src/modules/metrics/domain/paths.js';
import { approvalText, messagePreview, taskEventText } from '../src/modules/metrics/domain/events.js';

const tokens = (o: Partial<OpenCodeTokenCounts>): OpenCodeTokenCounts => ({
  input: null,
  output: null,
  reasoning: null,
  cacheRead: null,
  cacheWrite: null,
  ...o,
});

const session = (o: Partial<OpenCodeUsageSession>): OpenCodeUsageSession => ({
  id: 's1',
  updatedAt: '2026-12-18T10:00:00Z',
  agent: null,
  model: null,
  directory: null,
  outcome: null,
  tokens: null,
  ...o,
});

const rates: OpenCodeModelRates = { model: 'glm-5.3-flash', rateIn: 3, rateOut: 12, rateCacheRead: 0.6 };

describe('costUsd', () => {
  it('prices input, output and reasoning at the output rate, cache read at the cache rate', () => {
    // 1e6 input at 3 + (0.5e6 output + 0.25e6 reasoning) at 12 + 2e6 cache read at 0.6
    expect(costUsd(tokens({ input: 1e6, output: 0.5e6, reasoning: 0.25e6, cacheRead: 2e6 }), rates)).toBeCloseTo(13.2, 10);
  });

  it('ignores cache write entirely', () => {
    const base = tokens({ input: 1e6, output: 0, reasoning: 0, cacheRead: 0 });
    expect(costUsd({ ...base, cacheWrite: 0 }, rates)).toBe(costUsd({ ...base, cacheWrite: 1e9 }, rates));
  });

  it('bills reasoning at the output rate', () => {
    const r: OpenCodeModelRates = { model: 'm', rateIn: 1, rateOut: 10, rateCacheRead: 1 };
    expect(costUsd(tokens({ input: 1e6, output: 0, reasoning: 1e6 }), r)).toBeCloseTo(11, 10);
  });

  it('treats missing counters as zero', () => {
    expect(costUsd(tokens({}), rates)).toBe(0);
  });
});

describe('errorRate', () => {
  const usage = (outcome: OpenCodeUsageSession['outcome']) => session({ outcome, tokens: tokens({ input: 1 }) });

  it('computes (failed + interrupted) / sessions with usage over 36 sessions', () => {
    const rows = [
      ...Array.from({ length: 34 }, (_, i) => usage('succeeded')),
      usage('failed'),
      usage('interrupted'),
    ];
    expect(errorRate(rows)).toEqual({ value: 0.0556, failed: 1, interrupted: 1, denominator: 36 });
  });

  it('excludes sessions without a tokens object from the denominator', () => {
    const rows = [...Array.from({ length: 34 }, () => usage('succeeded')), usage('failed'), usage('interrupted'), session({})];
    expect(errorRate(rows).denominator).toBe(36);
  });

  it('counts an unknown outcome only in the denominator', () => {
    const rows = [...Array.from({ length: 34 }, () => usage('succeeded')), usage('failed'), usage('interrupted'), usage(null)];
    expect(errorRate(rows)).toEqual({ value: 0.0541, failed: 1, interrupted: 1, denominator: 37 });
  });

  it('returns value null when no session has usage', () => {
    expect(errorRate([session({}), session({ outcome: 'failed' })])).toEqual({
      value: null,
      failed: 0,
      interrupted: 0,
      denominator: 0,
    });
  });
});

describe('utcDay and inDateRange', () => {
  it('buckets an ISO instant into its UTC day', () => {
    expect(utcDay('2026-12-18T23:30:00Z')).toBe('2026-12-18');
  });

  it('is inclusive on the boundary days', () => {
    expect(inDateRange('2026-12-18T00:00:00Z', '2026-12-18', '2026-12-18')).toBe(true);
    expect(inDateRange('2026-12-18T23:59:59Z', '2026-12-18', '2026-12-18')).toBe(true);
  });

  it('applies a since-only bound', () => {
    expect(inDateRange('2026-12-18T10:00:00Z', '2026-12-18', null)).toBe(true);
    expect(inDateRange('2026-12-17T10:00:00Z', '2026-12-18', null)).toBe(false);
  });

  it('applies an until-only bound', () => {
    expect(inDateRange('2026-12-18T10:00:00Z', null, '2026-12-18')).toBe(true);
    expect(inDateRange('2026-12-19T00:00:00Z', null, '2026-12-18')).toBe(false);
  });

  it('is all-time when both bounds are unset', () => {
    expect(inDateRange('2020-01-01T00:00:00Z', null, null)).toBe(true);
    expect(inDateRange(null, null, null)).toBe(true);
  });

  it('excludes a null updatedAt from a bounded range', () => {
    expect(inDateRange(null, '2026-12-18', null)).toBe(false);
    expect(inDateRange(null, null, '2026-12-18')).toBe(false);
  });
});

describe('sumTokens and aggregateSessions', () => {
  it('sums headline tokens (input + output + reasoning), nulls as zero', () => {
    expect(sumTokens(tokens({ input: 10, output: 5, reasoning: null, cacheRead: 1000, cacheWrite: 1 }))).toBe(15);
  });

  it('aggregates token sums and outcome counts over a session list', () => {
    const rows = [
      session({ outcome: 'succeeded', tokens: tokens({ input: 10, output: 5, reasoning: 1, cacheRead: 2 }) }),
      session({ outcome: 'failed', tokens: tokens({ input: 3 }) }),
      session({ outcome: null, tokens: tokens({ input: 1 }) }),
      session({}), // no usage: contributes nothing
      session({ outcome: 'interrupted', tokens: tokens({ input: 4 }) }),
    ];
    expect(aggregateSessions(rows)).toEqual({
      total: 5,
      input: 18,
      output: 5,
      reasoning: 1,
      cache_read: 2,
      headline: 24,
      by_outcome: { succeeded: 1, failed: 1, interrupted: 1, unknown: 2 },
    });
  });
});

describe('busiestAgent', () => {
  it('sums headline tokens per registered agent, cache read excluded', () => {
    const rows = [
      { agent_name: 'beta', tokens: tokens({ input: 10, cacheRead: 1000 }) },
      { agent_name: 'gamma', tokens: tokens({ input: 20 }) },
    ];
    expect(busiestAgent(rows)).toEqual({ name: 'gamma', tokens: 20 });
  });

  it('breaks ties alphabetically by name', () => {
    const rows = [
      { agent_name: 'zeta', tokens: tokens({ input: 60, output: 40 }) },
      { agent_name: 'alpha', tokens: tokens({ input: 100 }) },
    ];
    expect(busiestAgent(rows)).toEqual({ name: 'alpha', tokens: 100 });
  });

  it('ignores sessions without a registered agent', () => {
    const rows = [
      { agent_name: null, tokens: tokens({ input: 1e9 }) },
      { agent_name: 'solo', tokens: tokens({ input: 7 }) },
    ];
    expect(busiestAgent(rows)).toEqual({ name: 'solo', tokens: 7 });
    expect(busiestAgent([{ agent_name: null, tokens: tokens({ input: 1 }) }])).toBeNull();
    expect(busiestAgent([])).toBeNull();
  });
});

describe('project path mapping', () => {
  it('normalizes win32 paths case- and separator-insensitively, trailing slash stripped', () => {
    const a = normalizeProjectPath('E:\\Dev\\Proj\\', 'win32');
    const b = normalizeProjectPath('e:/dev/proj', 'win32');
    expect(a).not.toBeNull();
    expect(a).toBe(b);
    expect(a).toBe('e:\\dev\\proj');
  });

  it('keeps posix paths case-sensitive', () => {
    expect(normalizeProjectPath('/home/a/Proj', 'posix')).not.toBe(normalizeProjectPath('/home/a/proj', 'posix'));
    expect(normalizeProjectPath('/home/a/Proj/', 'posix')).toBe('/home/a/Proj');
  });

  it('rejects empty input', () => {
    expect(normalizeProjectPath('', 'win32')).toBeNull();
    expect(normalizeProjectPath('   ', 'win32')).toBeNull();
  });

  it('resolves registered projects by exact normalized path only', () => {
    const index = projectPathIndex(
      [
        { name: 'Proj', path: 'E:\\Dev\\Proj' },
        { name: 'Other', path: 'E:\\Dev\\Other' },
      ],
      'win32',
    );
    expect(resolveProject('E:\\Dev\\Proj\\', index)).toBe('Proj');
    expect(resolveProject('e:/dev/proj', index)).toBe('Proj');
    // No ancestor matching: worktrees and subdirectories match nothing.
    expect(resolveProject('E:\\Dev\\Proj\\.worktrees\\x', index)).toBeNull();
    expect(resolveProject('E:\\Dev\\Other\\sub', index)).toBeNull();
    expect(resolveProject('E:\\Dev\\Other', index)).toBe('Other');
    expect(resolveProject(null, index)).toBeNull();
  });

  it('maps nested registered projects each to its own name', () => {
    const index = projectPathIndex(
      [
        { name: 'Lobby', path: 'C:\\Lobby' },
        { name: 'TaskFlow', path: 'C:\\Lobby\\projects\\TaskFlow' },
      ],
      'win32',
    );
    expect(resolveProject('C:\\Lobby\\projects\\TaskFlow', index)).toBe('TaskFlow');
    expect(resolveProject('C:\\Lobby', index)).toBe('Lobby');
  });
});

describe('recent event text', () => {
  it('formats the seven task event types', () => {
    expect(taskEventText('task.created', { actor: 'Sumit', project: 'Agents-Lobby' }, 'T2')).toBe(
      'Sumit created "T2" in Agents-Lobby',
    );
    expect(taskEventText('task.moved', { actor: 'Anya', to: 'On-going' }, 'T2')).toBe('Anya moved "T2" to On-going');
    expect(taskEventText('task.commented', { actor: 'Nia' }, 'T2')).toBe('Nia commented on "T2"');
    expect(taskEventText('task.deleted', { actor: 'boss' }, 'T2')).toBe('boss deleted "T2"');
    expect(taskEventText('task.blocker.raised', { actor: 'Nia', severity: 'high' }, 'T2')).toBe(
      'Nia raised a blocker on "T2" (high)',
    );
    expect(taskEventText('task.blocker.resolved', { actor: 'Mani' }, 'T2')).toBe('Mani resolved a blocker on "T2"');
    expect(taskEventText('task.blocker.escalated', { actor: 'boss', project: 'Agents-Lobby', to: 'boss' }, 'T2')).toBe(
      'Agents-Lobby blocker on "T2" escalated to boss',
    );
    expect(taskEventText('task.blocker.escalated', { actor: 'boss', project: 'Agents-Lobby', to: 'project-head' }, 'T2')).toBe(
      'Agents-Lobby blocker on "T2" escalated to project head',
    );
  });

  it('formats approvals and rejects unknown event types', () => {
    expect(approvalText('approved', 'Nia', 'T2', 2)).toBe('Nia approved "T2" rev 2');
    expect(approvalText('rejected', 'boss', 'T2', 3)).toBe('boss rejected "T2" rev 3');
    expect(taskEventText('task.updated', { actor: 'x' }, 'T2')).toBeNull();
  });

  it('collapses whitespace and cuts the message preview at 100 characters', () => {
    expect(messagePreview('Anya', 'Sumit', '  hello   world \n\t again ')).toBe('Anya -> Sumit: hello world again');
    expect(messagePreview('Anya', null, 'to everyone')).toBe('Anya -> all: to everyone');
    const long = 'x'.repeat(120);
    const cut = messagePreview('boss', 'human', long);
    expect(cut.startsWith(`boss -> human: ${'x'.repeat(100)}`)).toBe(true);
    expect(cut.endsWith('...')).toBe(true);
    expect(cut.length).toBe('boss -> human: '.length + 100 + 3);
    expect(messagePreview('boss', 'human', 'x'.repeat(100))).not.toContain('...');
  });
});

describe('payload types', () => {
  it('type-checks a MetricsOverview without an events field and a RecentEventRow', () => {
    const overview: MetricsOverview = {
      generated_at: '2026-12-19T00:00:00Z',
      scope: { project: null, projects: [], range: { since: null, until: null } },
      sessions: {
        total: 0,
        excluded_unmatched: 0,
        truncated: false,
        by_outcome: { succeeded: 0, failed: 0, interrupted: 0, unknown: 0 },
      },
      kpis: {
        delivery_health: {
          min_sample: 5,
          completion: { value: null, completed: 0, committed: 0, sprints: 0, sufficient: false },
          cycle_time: { sample: 0, sufficient: false, median_ms: null, mean_ms: null, min_ms: null, max_ms: null },
          lead_time: { sample: 0, sufficient: false, median_ms: null, mean_ms: null, min_ms: null, max_ms: null },
          review_turnaround: { sample: 0, sufficient: false, median_ms: null, mean_ms: null, min_ms: null, max_ms: null },
        },
        tokens: { headline: 0, input: 0, output: 0, reasoning: 0, cache_read: 0 },
        spend: { usd: null, priced_sessions: 0, total_sessions: 0, catalog_available: false, catalog_stale: false },
        error_rate: { value: null, failed: 0, interrupted: 0, denominator: 0 },
        busiest_agent: null,
      },
      by_project: [],
      by_model: [],
      table: [],
      daily: [],
      daily_truncated_sessions: 0,
    };
    // Excess property check: an events field on the overview must not typecheck.
    const withEvents: MetricsOverview = { ...overview, events: [] };
    expect(withEvents.scope.range).toEqual({ since: null, until: null });
    const row: RecentEventRow = { id: 'events:1', ts: '2026-12-19T00:00:00Z', category: 'approval', text: 'x' };
    const cats: RecentEventRow['category'][] = ['task', 'blocker', 'approval', 'message'];
    expect(cats).toContain(row.category);
  });
});
