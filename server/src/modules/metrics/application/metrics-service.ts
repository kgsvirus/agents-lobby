// Metrics application - overview and recent-events assembly (spec 6.5/6.4).
// One listAllSessions() per overview request; the model catalog is cached in
// memory for the TTL and kept (marked stale) across upstream failures.
import { AppError } from '../../../shared/errors/index.js';
import type { OpenCodeModelRates, OpenCodeUsagePort, OpenCodeUsageSession } from '../../../integrations/opencode/index.js';
import { requireCapability, type Caller } from '../../tasks/application/caller.js';
import type { Capability } from '../../tasks/domain/capabilities.js';
import type { MetricsReport } from '../../reporting/domain/report.js';
import { costUsd, errorRate, inDateRange, sumTokens, aggregateSessions, busiestAgent } from '../domain/usage.js';
import { projectPathIndex, resolveProject } from '../domain/paths.js';
import type { MetricsOverview, RecentEventRow } from '../domain/types.js';
import type { UsageRepository, UsageSessionStateRow } from '../infrastructure/usage-repository.js';
import type { MetricsEventsRepository } from '../infrastructure/events-repository.js';

const ZERO_TOKENS = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };

export interface MetricsServiceOptions {
  /** Null = the OpenCode integration has no usage port: reads fail with 503. */
  readonly usage: OpenCodeUsagePort | null;
  /** Registry session id -> registered agent name (spec 5.4). */
  readonly resolveAgent: (sessionId: string) => string | null;
  /** The capability matrix (task store roles), read per call. */
  readonly roles: () => Record<string, readonly Capability[]>;
  readonly listProjects: () => Promise<readonly { id: number; name: string; path: string }[]>;
  /** Reporting metrics pooled across a project list (not windowed). */
  readonly deliveryHealth: (projects: readonly string[]) => MetricsReport;
  readonly usageRepo: UsageRepository;
  readonly events: MetricsEventsRepository;
  readonly now?: () => Date;
  readonly catalogTtlMs?: number;
}

interface Catalog {
  rates: Map<string, OpenCodeModelRates>;
  at: number;
}

export class MetricsService {
  readonly #usage: OpenCodeUsagePort | null;
  readonly #resolveAgent: MetricsServiceOptions['resolveAgent'];
  readonly #roles: MetricsServiceOptions['roles'];
  readonly #listProjects: MetricsServiceOptions['listProjects'];
  readonly #deliveryHealth: MetricsServiceOptions['deliveryHealth'];
  readonly #usageRepo: UsageRepository;
  readonly #events: MetricsEventsRepository;
  readonly #now: () => Date;
  readonly #catalogTtlMs: number;
  #catalog: Catalog | undefined;

  constructor(options: MetricsServiceOptions) {
    this.#usage = options.usage;
    this.#resolveAgent = options.resolveAgent;
    this.#roles = options.roles;
    this.#listProjects = options.listProjects;
    this.#deliveryHealth = options.deliveryHealth;
    this.#usageRepo = options.usageRepo;
    this.#events = options.events;
    this.#now = options.now ?? (() => new Date());
    this.#catalogTtlMs = options.catalogTtlMs ?? 3_600_000;
  }

  #guard(caller: Caller): void {
    requireCapability(caller, this.#roles(), 'read');
    if (caller.kind !== 'human' && caller.kind !== 'boss') {
      throw new AppError(403, 'not_allowed', 'usage metrics are human- or boss-only');
    }
  }

  async #projects(): Promise<readonly { id: number; name: string; path: string }[]> {
    return this.#listProjects();
  }

  /** Validates the optional project filter against the registered projects. */
  #checkProject(project: string | undefined, names: readonly string[]): void {
    if (project !== undefined && !names.includes(project)) {
      throw new AppError(404, 'project_not_found', `project ${project} is not registered`);
    }
  }

  /** The catalog rates for this request: a fresh cache wins; otherwise the
   *  upstream is read; on failure a previous catalog is kept and marked stale
   *  (spec 5.3) - with no previous catalog every cost is null. */
  async #catalogRates(): Promise<{ rates: Map<string, OpenCodeModelRates> | null; available: boolean; stale: boolean }> {
    const nowMs = this.#now().getTime();
    if (this.#catalog !== undefined && nowMs - this.#catalog.at < this.#catalogTtlMs) {
      return { rates: this.#catalog.rates, available: true, stale: false };
    }
    if (this.#usage === null) {
      return { rates: this.#catalog?.rates ?? null, available: this.#catalog !== undefined, stale: this.#catalog !== undefined };
    }
    try {
      const models = await this.#usage.listModels();
      const rates = new Map(models.map((model) => [model.model, model]));
      this.#catalog = { rates, at: nowMs };
      return { rates, available: true, stale: false };
    } catch {
      if (this.#catalog !== undefined) return { rates: this.#catalog.rates, available: true, stale: true };
      return { rates: null, available: false, stale: false };
    }
  }

  async overview(caller: Caller, query: { project?: string; since?: string; until?: string }): Promise<MetricsOverview> {
    this.#guard(caller);
    const project = query.project;
    const since = query.since ?? null;
    const until = query.until ?? null;
    const projects = await this.#projects();
    const names = projects.map((p) => p.name).sort();
    this.#checkProject(project, names);

    if (this.#usage === null) {
      throw new AppError(503, 'metrics_upstream_unavailable', 'the OpenCode usage port is unavailable');
    }
    let window: Awaited<ReturnType<OpenCodeUsagePort['listAllSessions']>>;
    try {
      window = await this.#usage.listAllSessions();
    } catch {
      throw new AppError(503, 'metrics_upstream_unavailable', 'the OpenCode session read failed');
    }

    const index = projectPathIndex(projects);
    // excluded_unmatched counts every unmatched session in the fetched list,
    // even for a bounded range or a project filter (spec 6.5) - excluded by
    // matching, never deleted.
    let excludedUnmatched = 0;
    const inScope: Array<{ session: OpenCodeUsageSession; project: string }> = [];
    for (const session of window.sessions) {
      const matched = resolveProject(session.directory, index);
      if (matched === null) {
        excludedUnmatched += 1;
        continue;
      }
      if (project !== undefined && matched !== project) continue;
      if (!inDateRange(session.updatedAt, since, until)) continue;
      inScope.push({ session, project: matched });
    }

    const { rates, available: catalogAvailable, stale: catalogStale } = await this.#catalogRates();
    const costOf = (session: OpenCodeUsageSession): number | null => {
      if (session.model === null || rates === null) return null;
      const rate = rates.get(session.model);
      if (rate === undefined) return null;
      return costUsd(session.tokens ?? ZERO_TOKENS, rate);
    };

    const aggregate = aggregateSessions(inScope.map((row) => row.session));
    const costs = inScope.map((row) => costOf(row.session));
    const priced = costs.filter((cost): cost is number => cost !== null);
    const report = this.#deliveryHealth(project !== undefined ? [project] : names);

    // by_project / by_model groups (headline tokens; cache read excluded).
    const byProject = new Map<string, { sessions: number; tokens: number; input: number; output: number; reasoning: number; cache_read: number }>();
    const byModel = new Map<string | null, number>();
    for (const { session, project: name } of inScope) {
      const bucket = byProject.get(name) ?? { sessions: 0, tokens: 0, input: 0, output: 0, reasoning: 0, cache_read: 0 };
      bucket.sessions += 1;
      if (session.tokens !== null) {
        bucket.tokens += sumTokens(session.tokens);
        bucket.input += session.tokens.input ?? 0;
        bucket.output += session.tokens.output ?? 0;
        bucket.reasoning += session.tokens.reasoning ?? 0;
        bucket.cache_read += session.tokens.cacheRead ?? 0;
      }
      byProject.set(name, bucket);
      const headline = session.tokens === null ? 0 : sumTokens(session.tokens);
      byModel.set(session.model, (byModel.get(session.model) ?? 0) + headline);
    }

    // Table: newest first by updated_at, nulls last, then session_id ascending.
    const tableRows = [...inScope].sort((a, b) => {
      const ua = a.session.updatedAt;
      const ub = b.session.updatedAt;
      if (ua === null || ub === null) {
        if (ua === null && ub === null) return a.session.id < b.session.id ? -1 : 1;
        return ua === null ? 1 : -1;
      }
      if (ua !== ub) return ua < ub ? 1 : -1;
      return a.session.id < b.session.id ? -1 : 1;
    });

    // Daily series: the SQLite-backed usage_daily table, same project matching,
    // rows filtered by day within [since, until] (spec 6.3/6.5).
    const states = new Map<string, UsageSessionStateRow>(
      this.#usageRepo.listStates().map((state) => [state.sessionId, state]),
    );
    let dailyTruncated = 0;
    for (const state of states.values()) {
      if (state.status !== 'truncated') continue;
      const matched = resolveProject(state.directory, index);
      if (matched === null) continue;
      if (project !== undefined && matched !== project) continue;
      dailyTruncated += 1;
    }
    const dailyMap = new Map<string, Map<string, { model: string; tokens: number; cost_usd: number | null; input: number; output: number; reasoning: number; cacheRead: number }>>();
    for (const row of this.#usageRepo.readDailySince(since)) {
      if (until !== null && row.day > until) continue;
      const state = states.get(row.sessionId);
      if (state === undefined) continue; // no state row: unknown directory -> unmatched
      const matched = resolveProject(state.directory, index);
      if (matched === null) continue;
      if (project !== undefined && matched !== project) continue;
      if (state.status === 'truncated') continue; // excluded from the daily series
      const day = dailyMap.get(row.day) ?? new Map();
      const headline = row.input + row.output + row.reasoning;
      const rate = rates?.get(row.model) ?? null;
      const cost = rate === null ? null : costUsd({ input: row.input, output: row.output, reasoning: row.reasoning, cacheRead: row.cacheRead, cacheWrite: row.cacheWrite }, rate);
      const existing = day.get(row.model);
      if (existing === undefined) {
        day.set(row.model, { model: row.model, tokens: headline, cost_usd: cost, input: row.input, output: row.output, reasoning: row.reasoning, cacheRead: row.cacheRead });
      } else {
        existing.tokens += headline;
        existing.input += row.input;
        existing.output += row.output;
        existing.reasoning += row.reasoning;
        existing.cacheRead += row.cacheRead;
        existing.cost_usd = rate === null ? null : costUsd({ input: existing.input, output: existing.output, reasoning: existing.reasoning, cacheRead: existing.cacheRead, cacheWrite: 0 }, rate);
      }
      dailyMap.set(row.day, day);
    }
    const daily = [...dailyMap.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([day, models]) => ({
        day,
        models: [...models.values()]
          .sort((a, b) => b.tokens - a.tokens || (a.model < b.model ? -1 : 1))
          .map(({ model, tokens, cost_usd }) => ({ model, tokens, cost_usd })),
      }));

    return {
      generated_at: this.#now().toISOString(),
      scope: { project: project ?? null, projects: names, range: { since, until } },
      sessions: {
        total: inScope.length,
        excluded_unmatched: excludedUnmatched,
        truncated: window.truncated,
        by_outcome: aggregate.by_outcome,
      },
      kpis: {
        delivery_health: {
          min_sample: report.min_sample,
          completion: {
            value: report.commitment.completion_rate,
            completed: report.commitment.completed,
            committed: report.commitment.committed,
            sprints: report.commitment.sprints,
            sufficient: report.commitment.sufficient,
          },
          cycle_time: report.cycle_time,
          lead_time: report.lead_time,
          review_turnaround: report.review_turnaround,
        },
        tokens: {
          headline: aggregate.headline,
          input: aggregate.input,
          output: aggregate.output,
          reasoning: aggregate.reasoning,
          cache_read: aggregate.cache_read,
        },
        spend: {
          usd: priced.length > 0 ? priced.reduce((sum, cost) => sum + cost, 0) : null,
          priced_sessions: priced.length,
          total_sessions: inScope.length,
          catalog_available: catalogAvailable,
          catalog_stale: catalogStale,
        },
        error_rate: errorRate(inScope.map((row) => row.session)),
        busiest_agent: busiestAgent(
          inScope.map((row) => ({ agent_name: this.#resolveAgent(row.session.id), tokens: row.session.tokens })),
        ),
      },
      by_project: [...byProject.entries()]
        .map(([name, bucket]) => ({ project: name, ...bucket }))
        .sort((a, b) => b.tokens - a.tokens || (a.project < b.project ? -1 : 1)),
      by_model: [...byModel.entries()]
        .map(([model, tokens]) => ({ model, tokens }))
        .sort((a, b) => (b.tokens - a.tokens) || ((a.model ?? '') < (b.model ?? '') ? -1 : 1)),
      table: tableRows.map(({ session, project: name }) => {
        const t = session.tokens;
        // A present tokens object counts a missing counter as 0 (spec 5.2);
        // only a fully absent tokens object renders null cells.
        return {
          session_id: session.id,
          updated_at: session.updatedAt,
          project: name,
          agent_name: this.#resolveAgent(session.id),
          agent_profile: session.agent,
          model: session.model,
          input: t === null ? null : (t.input ?? 0),
          output: t === null ? null : (t.output ?? 0),
          reasoning: t === null ? null : (t.reasoning ?? 0),
          cache_read: t === null ? null : (t.cacheRead ?? 0),
          total: t === null ? null : sumTokens(t),
          cost_usd: costOf(session),
          outcome: session.outcome,
        };
      }),
      daily,
      daily_truncated_sessions: dailyTruncated,
    };
  }

  async recentEvents(caller: Caller, query: { project?: string; limit?: number }): Promise<{ events: RecentEventRow[] }> {
    this.#guard(caller);
    const projects = await this.#projects();
    this.#checkProject(query.project, projects.map((p) => p.name).sort());
    return {
      events: this.#events.recentEvents({
        project: query.project ?? null,
        limit: query.limit ?? 20,
        includeMessages: caller.kind !== 'agent',
      }),
    };
  }
}
