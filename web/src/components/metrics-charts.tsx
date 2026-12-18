'use client';

// Metrics charts and formatters (spec 4.6): pure functions of the payload,
// hand-rolled inline SVG, no chart dependency. No delta chips, no version
// markers - the only labels are the ones the spec defines.

export interface ProjectBarRow {
  project: string;
  sessions: number;
  tokens: number;
  input: number;
  output: number;
  reasoning: number;
  cache_read: number;
}

export interface ModelSlice {
  model: string | null;
  tokens: number;
}

export interface DailyModelRow {
  model: string;
  tokens: number;
  cost_usd: number | null;
}

export interface DailyRow {
  day: string;
  models: DailyModelRow[];
}

/** Compact token counts: 15.8M / 1.38M / 104,524 (spec 4.7). */
export const formatCompactTokens = (tokens: number | null): string => {
  if (tokens === null) return '-';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens >= 10_000_000 ? 1 : 2)}M`;
  return tokens.toLocaleString('en-US');
};

/** Durations: >= 1 day -> n.n d, then hour, minute, second; null -> '-' (spec 4.4). */
export const formatDuration = (ms: number | null): string => {
  if (ms === null) return '-';
  if (ms >= 86_400_000) return `${(ms / 86_400_000).toFixed(1)}d`;
  if (ms >= 3_600_000) return `${(ms / 3_600_000).toFixed(1)}h`;
  if (ms >= 60_000) return `${(ms / 60_000).toFixed(1)}m`;
  return `${(ms / 1_000).toFixed(1)}s`;
};

/** Cost cell: null (unpriced) is never 0; sub-cent shows <$0.01 (spec 4.7). */
export const formatCost = (usd: number | null): string => {
  if (usd === null) return '-';
  if (usd > 0 && usd < 0.01) return '<$0.01';
  return `$${usd.toFixed(2)}`;
};

/** Percent with fixed decimals; null -> '-' (never 0 as a stand-in). */
export const formatPercent = (rate: number | null, decimals = 0): string =>
  rate === null ? '-' : `${(rate * 100).toFixed(decimals)}%`;

/** Table age: 12m ago / 5h ago / 3d ago; null -> '-'. */
export const formatAge = (iso: string | null, now = Date.now()): string => {
  if (iso === null) return '-';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '-';
  const minutes = Math.max(0, Math.floor((now - t) / 60_000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
};

/** Event chip time: compact, no "ago" (2m / 18m / 1h / 3d). */
export const formatAgeCompact = (iso: string, now = Date.now()): string => {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '-';
  const minutes = Math.max(0, Math.floor((now - t) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
};

const PALETTE = ['#1d4ed8', '#10b981', '#f59e0b', '#8b5cf6'] as const;

/** Token usage by project: one row per project, widest bar = max (spec 4.6). */
export function ProjectBars({ rows }: { rows: readonly ProjectBarRow[] }) {
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">No sessions for this filter.</p>;
  const max = Math.max(...rows.map((row) => row.tokens), 1);
  return (
    <svg
      role="img"
      aria-label="Token usage by project"
      width="100%"
      viewBox={`0 0 420 ${rows.length * 44}`}
      className="text-foreground"
    >
      {rows.map((row, index) => {
        const y = index * 44;
        const split = `input ${row.input.toLocaleString('en-US')} - output+reasoning ${(
          row.output + row.reasoning
        ).toLocaleString('en-US')} - cache read ${row.cache_read.toLocaleString('en-US')}`;
        return (
          <g key={row.project}>
            <title>{`${row.project} - ${split}`}</title>
            <text x={0} y={y + 13} fontSize={12} fontWeight={600} fill="currentColor">
              {row.project.length > 16 ? `${row.project.slice(0, 16)}...` : row.project}
            </text>
            <text x={0} y={y + 28} fontSize={10} opacity={0.6} fill="currentColor">
              {`${row.sessions} sessions`}
            </text>
            <rect x={140} y={y + 6} width={Math.max(1, (row.tokens / max) * 190)} height={14} rx={3} fill={PALETTE[0]} />
            <text x={416} y={y + 18} textAnchor="end" fontSize={11} fill="currentColor">
              {formatCompactTokens(row.tokens)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

interface DonutSegment {
  name: string;
  tokens: number;
  color: string;
}

/** Token usage by model: top 3 buckets + other; the null-model bucket is
 *  "unknown" and ranks like any model (spec 4.6). */
export function ModelDonut({ rows }: { rows: readonly ModelSlice[] }) {
  const total = rows.reduce((sum, row) => sum + row.tokens, 0);
  if (total === 0) return <p className="text-sm text-muted-foreground">No token usage for this filter.</p>;
  const ranked = [...rows]
    .map((row) => ({ name: row.model ?? 'unknown', tokens: row.tokens }))
    .sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
  const segments: DonutSegment[] = ranked.slice(0, 3).map((bucket, index) => ({
    ...bucket,
    color: PALETTE[index],
  }));
  const rest = ranked.slice(3).reduce((sum, bucket) => sum + bucket.tokens, 0);
  if (rest > 0) segments.push({ name: 'other', tokens: rest, color: PALETTE[3] });

  const C = 2 * Math.PI * 45;
  let offset = 0;
  return (
    <div className="flex flex-wrap items-center gap-4">
      <svg role="img" aria-label="Token usage by model" viewBox="0 0 120 120" className="w-40 shrink-0">
        <circle cx={60} cy={60} r={45} fill="none" stroke="#e4e4e7" strokeWidth={14} />
        {segments.map((segment) => {
          const frac = segment.tokens / total;
          const dash = `${frac * C} ${C}`;
          const element = (
            <circle
              key={segment.name}
              cx={60}
              cy={60}
              r={45}
              fill="none"
              stroke={segment.color}
              strokeWidth={14}
              strokeDasharray={dash}
              strokeDashoffset={-offset * C}
              transform="rotate(-90 60 60)"
            >
              <title>{`${segment.name}: ${segment.tokens.toLocaleString('en-US')} tokens`}</title>
            </circle>
          );
          offset += frac;
          return element;
        })}
        <text x={60} y={57} textAnchor="middle" fontSize={15} fontWeight={700} fill="currentColor">
          {formatCompactTokens(total)}
        </text>
        <text x={60} y={73} textAnchor="middle" fontSize={9} opacity={0.6} fill="currentColor">
          tokens
        </text>
      </svg>
      <ul className="min-w-0 flex-1 space-y-1 text-sm">
        {segments.map((segment) => (
          <li key={segment.name} className="flex items-center gap-2">
            <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: segment.color }} />
            <span className="truncate">{`${segment.name} - ${formatPercent(segment.tokens / total, 1)}`}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const dayKey = (date: Date): string => date.toISOString().slice(0, 10);

const dayLabel = (day: string): string =>
  new Date(`${day}T00:00:00.000Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });

/** Daily spend by model: stacked bars from the earliest recorded day to today
 *  (bounded by since/until when set); horizontal scroll, never fewer days. */
export function DailySpendChart({
  rows,
  since,
  until,
}: {
  rows: readonly DailyRow[];
  since: string | null;
  until: string | null;
}) {
  const priced = rows
    .map((row) => ({
      day: row.day,
      total: row.models.reduce((sum, model) => sum + (model.cost_usd ?? 0), 0),
      unpriced: row.models.reduce((sum, model) => sum + (model.cost_usd === null ? model.tokens : 0), 0),
      costs: new Map(row.models.filter((m) => m.cost_usd !== null).map((m) => [m.model, m.cost_usd ?? 0])),
    }))
    .filter((row) => row.total > 0 || row.unpriced > 0);
  const unpricedTotal = priced.reduce((sum, row) => sum + row.unpriced, 0);
  const hasPriced = priced.some((row) => row.total > 0);
  if (!hasPriced) {
    return <p className="text-sm text-muted-foreground">No spend recorded yet.</p>;
  }

  // Effective range: since (or earliest recorded day) to until (or today).
  const recorded = priced.map((row) => row.day).sort();
  const start = since ?? recorded[0];
  const end = until ?? dayKey(new Date());
  const days: string[] = [];
  if (start <= end) {
    for (let cursor = new Date(`${start}T00:00:00.000Z`); dayKey(cursor) <= end; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
      days.push(dayKey(cursor));
    }
  }
  const byDay = new Map(priced.map((row) => [row.day, row]));

  // Legend: top 3 models by cost over the range, rest as "other".
  const costByModel = new Map<string, number>();
  for (const row of priced) {
    for (const [model, cost] of row.costs) {
      costByModel.set(model, (costByModel.get(model) ?? 0) + cost);
    }
  }
  const ranked = [...costByModel.entries()].sort((a, b) => b[1] - a[1]);
  const legendList = ranked
    .slice(0, 3)
    .map(([model, cost], index) => ({ model, cost, color: PALETTE[index] }));
  const otherCost = ranked.slice(3).reduce((sum, [, cost]) => sum + cost, 0);
  const legendRows = [
    ...legendList,
    ...(otherCost > 0 ? [{ model: 'other', cost: otherCost, color: PALETTE[3] }] : []),
  ];

  const max = Math.max(...priced.map((row) => row.total), 0.000001);
  const BAR = 14;
  const H = 120;
  return (
    <div>
      <div className="overflow-x-auto">
        <svg
          role="img"
          aria-label="Daily spend by model"
          width={days.length * BAR}
          height={H + 18}
          viewBox={`0 0 ${days.length * BAR} ${H + 18}`}
          className="block"
        >
          {days.map((day, index) => {
            const row = byDay.get(day);
            const total = row?.total ?? 0;
            const namedSum = legendList.reduce(
              (sum, entry) => sum + (row?.costs.get(entry.model) ?? 0),
              0,
            );
            let used = 0;
            return (
              <g key={day}>
                {legendList.map((entry) => {
                  const value = row?.costs.get(entry.model) ?? 0;
                  if (value <= 0) return null;
                  const height = (value / max) * 100;
                  const y = 100 - (used + height);
                  used += height;
                  return (
                    <rect
                      key={entry.model}
                      x={index * BAR + 2}
                      y={y}
                      width={BAR - 4}
                      height={Math.max(height, 0.5)}
                      fill={entry.color}
                    >
                      <title>{`${day}: ${entry.model} $${value.toFixed(2)}`}</title>
                    </rect>
                  );
                })}
                {(() => {
                  const other = total - namedSum;
                  if (other <= 0) return null;
                  const height = (other / max) * 100;
                  const y = 100 - (used + height);
                  return (
                    <rect
                      x={index * BAR + 2}
                      y={y}
                      width={BAR - 4}
                      height={Math.max(height, 0.5)}
                      fill={PALETTE[3]}
                    >
                      <title>{`${day}: other $${other.toFixed(2)}`}</title>
                    </rect>
                  );
                })()}
                {total === 0 && (
                  <rect x={index * BAR + 2} y={99} width={BAR - 4} height={1} fill="#e4e4e7" />
                )}
              </g>
            );
          })}
          {[0, Math.floor((days.length - 1) / 2), days.length - 1]
            .filter((index, position, list) => list.indexOf(index) === position)
            .map((index) => (
              <text
                key={days[index]}
                x={index === 0 ? 0 : index === days.length - 1 ? days.length * BAR : index * BAR + BAR / 2}
                y={H + 14}
                textAnchor={index === 0 ? 'start' : index === days.length - 1 ? 'end' : 'middle'}
                fontSize={9}
                fill="currentColor"
              >
                {dayLabel(days[index])}
              </text>
            ))}
        </svg>
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {legendRows.map((entry) => (
          <li key={entry.model} className="flex items-center gap-2">
            <span className="size-2.5 rounded-full" style={{ backgroundColor: entry.color }} />
            <span>{`${entry.model} - $${entry.cost.toFixed(2)}`}</span>
          </li>
        ))}
      </ul>
      {unpricedTotal > 0 && (
        <p className="mt-1 text-xs text-muted-foreground">
          {`${formatCompactTokens(unpricedTotal)} tokens across unpriced models are excluded from spend.`}
        </p>
      )}
    </div>
  );
}
