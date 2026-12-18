'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { API_BASE, ApiError } from '../lib/api';
import {
  fetchMetricsOverview,
  fetchRecentEvents,
  type MetricsOverview,
  type RecentEventRow,
} from '../lib/metrics';
import {
  DailySpendChart,
  ModelDonut,
  ProjectBars,
  formatAge,
  formatAgeCompact,
  formatCompactTokens,
  formatCost,
  formatDuration,
  formatPercent,
} from './metrics-charts';
import { Button } from './ui/button';
import { Input } from './ui/input';

// Recent-events feed: the lobby event stream frames that can change the feed
// (spec 4.9). Approvals publish no bus event today, so an approval appears on
// the next SSE-triggered re-fetch or on Refresh.
const FEED_EVENT_TYPES = [
  'task.created',
  'task.moved',
  'task.deleted',
  'task.commented',
  'task.blocker.raised',
  'task.blocker.resolved',
  'task.blocker.escalated',
  'message.created',
  'project.updated',
] as const;

const EVENT_DEBOUNCE_MS = 500;
const EVENTS_CAP = 20;
const TABLE_PAGE_SIZE = 10;

const CHIP_LABEL: Record<RecentEventRow['category'], string> = {
  task: 'task',
  blocker: 'blocker',
  approval: 'approve',
  message: 'msg',
};

/** Spec 4.10: a 503 metrics_upstream_unavailable says the OpenCode server
 *  could not be read; every other error shows its API message. */
const errorText = (err: ApiError): string =>
  err.code === 'metrics_upstream_unavailable' ? 'OpenCode server could not be read' : err.message;

function Panel({
  title,
  children,
  className = '',
}: {
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-xl border border-border bg-card p-4 ${className}`}>
      <h2 className="mb-2 text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Kpi({
  label,
  value,
  hint,
  loading,
}: {
  label: string;
  value: string;
  hint: string;
  loading: boolean;
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-3">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums">{loading ? '...' : value}</p>
      <p className="mt-0.5 text-xs text-muted-foreground">{loading ? '...' : hint}</p>
    </div>
  );
}

function DeliveryHealthKpis({ overview, loading }: { overview: MetricsOverview | null; loading: boolean }) {
  const health = overview?.kpis.delivery_health;
  const completion = health?.completion;
  const minSample = health?.min_sample ?? 3;
  const completionHint =
    completion === undefined
      ? ''
      : completion.sprints === 0
        ? 'no completed sprints'
        : completion.sufficient && completion.value !== null
          ? `${completion.completed} of ${completion.committed} committed across ${completion.sprints} sprints`
          : `insufficient sample: ${completion.sprints} of ${minSample} sprints`;
  const durationKpi = (
    metric: { sample: number; sufficient: boolean; median_ms: number | null } | undefined,
    kind: 'interval' | 'review',
  ): { value: string; hint: string } => {
    const plural = kind === 'review' ? 'reviews' : 'intervals';
    if (metric === undefined) return { value: '-', hint: '' };
    if (metric.sufficient && metric.median_ms !== null) {
      return {
        value: formatDuration(metric.median_ms),
        hint: `median - ${metric.sample} ${kind === 'review' ? 'reviews' : 'completed intervals'}`,
      };
    }
    return {
      value: '-',
      hint: `insufficient sample: ${metric.sample} of ${minSample} ${plural}`,
    };
  };
  const cycle = durationKpi(health?.cycle_time, 'interval');
  const lead = durationKpi(health?.lead_time, 'interval');
  const review = durationKpi(health?.review_turnaround, 'review');
  return (
    <div data-panel-row className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
      <Kpi
        label="Completion rate"
        value={completion !== undefined && completion.sufficient && completion.value !== null ? formatPercent(completion.value) : '-'}
        hint={completionHint}
        loading={loading}
      />
      <Kpi label="Cycle time" value={cycle.value} hint={cycle.hint} loading={loading} />
      <Kpi label="Lead time" value={lead.value} hint={lead.hint} loading={loading} />
      <Kpi label="Review turnaround" value={review.value} hint={review.hint} loading={loading} />
    </div>
  );
}

function UsageKpis({ overview, loading }: { overview: MetricsOverview | null; loading: boolean }) {
  const kpis = overview?.kpis;
  const projects = overview?.by_project.length ?? 0;
  const spend = kpis?.spend;
  const spendValue =
    spend === undefined
      ? '-'
      : spend.usd === null || !spend.catalog_available
        ? '-'
        : `$${spend.usd.toFixed(2)}`;
  const spendHint =
    spend === undefined
      ? ''
      : spend.catalog_available
        ? `list-price estimate - ${spend.priced_sessions} of ${spend.total_sessions} sessions priced`
        : 'model catalog unavailable - cost not shown';
  const errorRate = kpis?.error_rate;
  return (
    <div data-panel-row className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
      <Kpi
        label="Total tokens"
        value={kpis === undefined ? '-' : formatCompactTokens(kpis.tokens.headline)}
        hint={`${projects} ${projects === 1 ? 'project' : 'projects'} - excludes cache read`}
        loading={loading}
      />
      <Kpi label="Spend (est.)" value={spendValue} hint={spendHint} loading={loading} />
      <Kpi
        label="Error rate"
        value={errorRate === undefined || errorRate.denominator === 0 ? '-' : formatPercent(errorRate.value, 1)}
        hint={
          errorRate === undefined
            ? ''
            : `${errorRate.failed} failed - ${errorRate.interrupted} interrupted of ${errorRate.denominator} sessions`
        }
        loading={loading}
      />
      <Kpi
        label="Busiest agent"
        value={kpis?.busiest_agent?.name ?? '-'}
        hint={kpis?.busiest_agent === null || kpis?.busiest_agent === undefined ? '' : `${formatCompactTokens(kpis.busiest_agent.tokens)} tokens`}
        loading={loading}
      />
    </div>
  );
}

function SessionsTable({
  rows,
  excludedUnmatched,
  truncated,
}: {
  rows: MetricsOverview['table'];
  excludedUnmatched: number;
  truncated: boolean;
}) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const footnote =
    'Cost is a list-price estimate computed lobby-side from the model catalog (the gateway reports no cost of its own); sessions without a model or an unmatched model show "-". Totals exclude cache read. Sessions from directories that match no registered project are excluded.' +
    (excludedUnmatched > 0
      ? ` ${excludedUnmatched} session${excludedUnmatched === 1 ? '' : 's'} excluded (unregistered directory).`
      : '') +
    (truncated ? ' Session read was truncated at the upstream page cap.' : '');
  const query = search.trim().toLowerCase();
  const filtered = query
    ? rows.filter((row) =>
        [row.project, row.agent_name, row.agent_profile, row.model, row.session_id].some(
          (value) => value !== null && value.toLowerCase().includes(query),
        ),
      )
    : rows;
  const pageCount = Math.max(1, Math.ceil(filtered.length / TABLE_PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const start = safePage * TABLE_PAGE_SIZE;
  const visible = filtered.slice(start, start + TABLE_PAGE_SIZE);
  const shownFrom = filtered.length === 0 ? 0 : start + 1;
  const shownTo = Math.min(start + TABLE_PAGE_SIZE, filtered.length);

  const num = (value: number | null): string => (value === null ? '-' : value.toLocaleString('en-US'));

  return (
    <section data-panel-row className="rounded-xl border border-border bg-card p-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">Sessions</h2>
        <Input
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(0);
          }}
          placeholder="Search project or agent..."
          aria-label="Search sessions"
          className="ml-auto w-64"
        />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[880px] text-sm" style={{ fontVariantNumeric: 'tabular-nums' }}>
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted-foreground">
              <th className="py-1.5 pr-3 font-medium">Updated</th>
              <th className="py-1.5 pr-3 font-medium">Project</th>
              <th className="py-1.5 pr-3 font-medium">Agent</th>
              <th className="py-1.5 pr-3 font-medium">Model</th>
              <th className="py-1.5 pr-3 text-right font-medium">Input</th>
              <th className="py-1.5 pr-3 text-right font-medium">Out+reason</th>
              <th className="py-1.5 pr-3 text-right font-medium">Cache read</th>
              <th className="py-1.5 pr-3 text-right font-medium">Total</th>
              <th className="py-1.5 text-right font-medium">Cost</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const outReason = row.output === null || row.reasoning === null ? null : row.output + row.reasoning;
              return (
                <tr key={row.session_id} className="border-b border-border/60">
                  <td className="py-1.5 pr-3" title={row.updated_at ?? undefined}>
                    {formatAge(row.updated_at)}
                  </td>
                  <td className="py-1.5 pr-3">{row.project}</td>
                  <td className="py-1.5 pr-3" title={row.agent_profile ?? undefined}>
                    {row.agent_name ?? '-'}
                  </td>
                  <td className="py-1.5 pr-3">{row.model ?? '-'}</td>
                  <td className="py-1.5 pr-3 text-right">{num(row.input)}</td>
                  <td className="py-1.5 pr-3 text-right">{num(outReason)}</td>
                  <td className="py-1.5 pr-3 text-right">{num(row.cache_read)}</td>
                  <td className="py-1.5 pr-3 text-right" title={row.total === null ? undefined : `+ ${(row.cache_read ?? 0).toLocaleString('en-US')} cache read (excluded)`}>
                    {formatCompactTokens(row.total)}
                  </td>
                  <td className="py-1.5 text-right">{formatCost(row.cost_usd)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex items-center justify-between gap-2 text-sm">
        <p className="text-muted-foreground">{`Showing ${shownFrom}-${shownTo} of ${filtered.length} sessions`}</p>
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={safePage === 0}
            onClick={() => setPage(safePage - 1)}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={safePage >= pageCount - 1}
            onClick={() => setPage(safePage + 1)}
          >
            Next
          </Button>
        </div>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{footnote}</p>
    </section>
  );
}

export function MetricsView() {
  const [project, setProject] = useState('');
  const [since, setSince] = useState('');
  const [until, setUntil] = useState('');
  const [overview, setOverview] = useState<MetricsOverview | null>(null);
  const [events, setEvents] = useState<RecentEventRow[]>([]);
  const [firstLoad, setFirstLoad] = useState(true);
  const [pending, setPending] = useState(false);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [eventsError, setEventsError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const fetchEvents = useCallback(
    async (filter: { project: string }) => {
      try {
        const payload = await fetchRecentEvents({ project: filter.project || undefined });
        setEvents(payload.events);
        setEventsError(false);
      } catch {
        setEventsError(true); // keep the last rows (or empty); the page stays up
      }
    },
    [],
  );

  useEffect(() => {
    let live = true;
    const filter = { project, since, until, reloadKey };
    const isFirst = firstLoad;
    if (isFirst) setFirstLoad(false);
    setPending(true);
    (async () => {
      try {
        const payload = await fetchMetricsOverview({
          project: filter.project || undefined,
          since: filter.since || undefined,
          until: filter.until || undefined,
        });
        if (!live) return;
        setOverview(payload);
        setLoadError(null);
        setRefreshError(null);
        setPending(false);
      } catch (err) {
        if (!live) return;
        setPending(false);
        const apiError = err instanceof ApiError ? err : new ApiError(0, 'error', 'Request failed');
        if (isFirst || overview === null) setLoadError(apiError);
        else setRefreshError(apiError.message);
      }
    })();
    void fetchEvents(filter);
    return () => {
      live = false;
    };
    // overview/read of the snapshot is intentional: a later failure keeps it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, since, until, reloadKey, fetchEvents]);

  // Live feed: subscribe once; any feed frame re-fetches (debounced ~500 ms).
  const fetchEventsRef = useRef(fetchEvents);
  fetchEventsRef.current = fetchEvents;
  const filterRef = useRef({ project });
  filterRef.current = { project };
  useEffect(() => {
    const es = new EventSource(`${API_BASE}/api/events`);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const bump = (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void fetchEventsRef.current(filterRef.current);
      }, EVENT_DEBOUNCE_MS);
    };
    for (const type of FEED_EVENT_TYPES) es.addEventListener(type, bump);
    return () => {
      for (const type of FEED_EVENT_TYPES) {
        (es as unknown as { removeEventListener?: (t: string, h: () => void) => void })
          .removeEventListener?.(type, bump);
      }
      if (timer !== null) clearTimeout(timer);
      es.close();
    };
  }, []);

  const loading = overview === null && loadError === null;
  const filtered = project === '' ? null : project;

  if (loadError !== null) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 text-center">
          <p className="text-sm">{errorText(loadError)}</p>
          <Button
            className="mt-4 w-full"
            onClick={() => {
              setLoadError(null);
              setFirstLoad(true);
              setReloadKey((k) => k + 1);
            }}
          >
            Retry
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-base font-semibold">Metrics</h1>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <label htmlFor="metrics-project" className="text-sm text-muted-foreground">
            Project
          </label>
          <select
            id="metrics-project"
            value={project}
            onChange={(e) => setProject(e.target.value)}
            className="h-8 rounded-md border border-border bg-background px-2 text-sm"
          >
            <option value="">All projects</option>
            {(overview?.scope.projects ?? []).map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <label htmlFor="metrics-since" className="text-sm text-muted-foreground">
            From
          </label>
          <Input
            id="metrics-since"
            type="date"
            value={since}
            onChange={(e) => setSince(e.target.value)}
            className="h-8 w-36"
          />
          <label htmlFor="metrics-until" className="text-sm text-muted-foreground">
            To
          </label>
          <Input
            id="metrics-until"
            type="date"
            value={until}
            onChange={(e) => setUntil(e.target.value)}
            className="h-8 w-36"
          />
          <Button size="sm" disabled={pending} onClick={() => setReloadKey((k) => k + 1)}>
            Refresh
          </Button>
        </div>
      </div>

      {refreshError !== null && (
        <div className="flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
          <span>{`Metrics refresh failed - ${refreshError}. Showing the last snapshot.`}</span>
          <Button variant="outline" size="sm" onClick={() => setReloadKey((k) => k + 1)}>
            Retry
          </Button>
        </div>
      )}

      <DeliveryHealthKpis overview={overview} loading={loading} />
      <UsageKpis overview={overview} loading={loading} />

      <div data-panel-row className="grid grid-cols-1 gap-3 lg:grid-cols-[1.4fr_1fr]">
        <Panel title="Token usage by project">
          {overview === null ? <p className="text-sm text-muted-foreground">...</p> : <ProjectBars rows={overview.by_project} />}
        </Panel>
        <Panel title="Token usage by model">
          {overview === null ? <p className="text-sm text-muted-foreground">...</p> : <ModelDonut rows={overview.by_model} />}
        </Panel>
      </div>

      <div data-panel-row className="grid grid-cols-1 gap-3 lg:grid-cols-[1.4fr_1fr]">
        <Panel title="Daily spend by model">
          {overview === null ? (
            <p className="text-sm text-muted-foreground">...</p>
          ) : (
            <DailySpendChart rows={overview.daily} since={overview.scope.range.since} until={overview.scope.range.until} />
          )}
        </Panel>
        <Panel title="Recent events">
          {eventsError && <p className="mb-1 text-xs text-destructive">Events unavailable</p>}
          {events.length === 0 ? (
            <p className="text-sm text-muted-foreground">No recent events yet.</p>
          ) : (
            <ul aria-label="Recent events" className="space-y-1.5 text-sm">
              {events.slice(0, EVENTS_CAP).map((event) => (
                <li key={event.id} className="flex items-start gap-2">
                  <span className="mt-0.5 shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase">
                    {CHIP_LABEL[event.category]}
                  </span>
                  <span className="min-w-0 flex-1 break-words">{event.text}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{formatAgeCompact(event.ts)}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {overview === null ? (
        <p className="text-sm text-muted-foreground">...</p>
      ) : (
        <SessionsTable
          rows={overview.table}
          excludedUnmatched={overview.sessions.excluded_unmatched}
          truncated={overview.sessions.truncated}
        />
      )}

      {overview !== null && (
        <p className="text-xs text-muted-foreground">
          {'Sessions without a registered project are excluded from every number on this page.'}
          {filtered !== null ? ` Filtered to ${filtered}.` : ''}
        </p>
      )}
    </div>
  );
}
