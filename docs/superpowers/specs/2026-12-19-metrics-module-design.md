# Metrics module and dashboard responsiveness - system design

Status: FINAL for implementation (2026-12-19). The design brief in task #108 is
human-approved (2026-12-19); this document turns it into a buildable contract and
resolves the twelve review findings recorded on the task. Boss rulings of 2026-12-19
(human-delegated, recorded on task #108, item #71) are applied throughout: additive
data only, no destructive clearing; date filter
default all-time; error rate = (failed + interrupted) / sessions-with-usage in the
selected window; recent events from the lobby event stream (stored activity + SSE);
usage/spend routes are human/boss-only. No production code here.
Owner: Jap (product-architect). Plan: `docs/superpowers/plans/2026-12-19-metrics-module-plan.md`.

Change note (human, 2026-12-19, task #164 / D54): the default landing is now the
dashboard (Metrics) on every fresh load/reload, the recent-events panel shows the
5 newest rows, and the floating boss chat launcher is enabled in Metrics as well
as Projects. This supersedes the task #108 ruling "default landing stays Chat" and
the earlier 20-row panel cap; the plan file is left as history.

Read the brief on task #108 and the mockup `web/public/mockups/metrics-module.html`
first. Mock-only parts (not requirements): the daily chart's bar heights and the two
delta chips (the chips do not exist in v1 - see section 4.8).

## 1. Intent and why

The lobby runs agents across several registered projects and pays for their tokens.
Nobody can currently see, in one screen, whether delivery is healthy and what the AI
usage costs. The Metrics module answers both, in that order (delivery health first,
the burn rate second), from data the lobby already has or can read from the local
OpenCode server. In the same change, the human directive that every live module must
work on PC, tablet and mobile - not just Metrics - becomes a checked requirement.

## 2. Goals

1. A Metrics module in the rail, position first (before Chat), showing: two KPI rows,
   per-project token usage, per-model tokens, daily spend by model, recent lobby
   events, and a searchable, paginated per-session table (section 4).
2. Every usage number is defined once, computed server-side from one OpenCode session
   read, and never invents a value: missing model or unpriced session -> `-`, never $0;
   a zero sample is shown as a sample, never an average (section 5).
3. Daily spend history is reconstructed from per-message usage into SQLite, so the
   chart covers the whole past from day one. The table is additive, never cleared, and
   the UI carries a since/range date filter (default all-time) so any window can be
   viewed without deleting anything (section 6.3).
4. Every live module works at 390x844, 768x1024 and 1366x900 (section 7).
5. No placeholder labels anywhere: no delta chips, no "v1"/"v2" markers (section 4.8).

## 3. Non-goals and anti-goals

- No delta chips or prior-window comparison in this version. The chip slot is simply
  not rendered; a later feature adds real prior-window deltas.
- No destructive clearing: no database row, no `usage_daily` of another session and no
  OpenCode data is deleted or truncated for metrics. Rows for one session are only
  replaced when that session is re-aggregated (section 6.3); sessions whose directory
  matches no registered project are excluded by matching at read, never deleted.
- No per-task cost attribution (SCRUM-OPERATIONS s12 keeps that an estimate and no
  per-item cost field exists here).
- No new npm dependency for charts, no UI framework change (section 8 item 4).
- No change to the presence window (300 sessions, 3 pages) or to the presence port's
  behaviour; the full metrics read is a separate port method (section 6.1).
- No change to Office: it is the excluded stub (SCRUM-OPERATIONS s13). It keeps its
  rail entry and "Coming soon" panel and is not part of the responsive audit.
- The default landing module is not changed by this spec's original ruling either
  way; D54 (2026-12-19, task #164) sets it to Metrics (see the change note and
  section 4.1).
- No open loopback read for usage/spend: both metrics routes are human/boss-only
  authenticated routes (section 6.5).
- No edits to SCRUM-OPERATIONS.md by this feature (boss-maintained; s12 already
  corrected, see section 10).

## 4. Requirements

### 4.1 Rail and shell

- `Module` becomes `'metrics' | 'chat' | 'projects' | 'office'`. Rail order: Metrics,
  Chat room, Projects, Office (settings stays pinned at the bottom).
- Metrics takes the first position with its own icon (lucide-react, already a
  dependency) and accessible label `Metrics`.
- Default landing module is Metrics (D54, human change 2026-12-19: superseded by task
  #164; previously "default stays Chat"): `useState<Module>('metrics')`. Metrics
  sits first in the rail for reach; every fresh load/reload lands on it.
- While the Metrics module is active the left app sidebar is not rendered (it is the
  Chat/Projects navigation and Metrics has none): the content area is full width, the
  ContentBar breadcrumb is `Metrics`, and the ContentBar's sidebar trigger is hidden
  for Metrics. Chat and Projects keep the sidebar exactly as today.
- Metrics may unmount when another module is selected (only Chat is kept mounted for
  draft/scroll reasons); switching back reloads the overview.

### 4.2 Filter bar

At the top of the Metrics content, next to the heading:
- Project select: `All projects` plus the registered project names the caller can see
  (from the payload's `scope.projects`, ordered by name). Selecting one re-fetches
  with `project=<name>` and scopes every panel on the page.
- Date range: `From` and `To` date inputs (`type="date"`, YYYY-MM-DD), both empty by
  default = all time. Setting one or both re-fetches with `since` / `until`; clearing
  both returns to all time. There is no preset range in this version.
- Refresh button: re-fetches the overview (and the recent-events feed) for the current
  filter. Disabled while a request is in flight.
- Effect of the date range: it scopes the AI-usage KPI row (tokens, spend, error rate,
  busiest agent), both token charts, the daily spend chart, the table and the session
  counts by UTC day (sessions: `updated_at` day; daily rows: `day`). Delivery health
  is project-scoped lifetime data and is not date-filtered. Recent events are not
  date-filtered.

### 4.3 Layout (top-down, importance order)

1. KPI row - delivery health: Completion rate, Cycle time, Lead time, Review
   turnaround.
2. KPI row - AI usage: Total tokens, Spend (est.), Error rate, Busiest agent.
3. Token usage by project (wide panel) | Token usage by model donut (narrow panel).
4. Daily spend by model (wide panel) | Recent events from the lobby event stream
   (narrow panel).
5. Detailed data table, full width: per OpenCode session (Updated, Project, Agent,
   Model, Input, Out+reason, Cache read, Total, Cost), search + pagination, footnote.

Responsive grid rules for these rows are in section 7.3.

### 4.4 KPI row - delivery health

Source: the existing Scrum metrics computed by the reporting module (section 6.2),
for the selected project, or pooled across all registered projects when `All
projects` is selected. Not date-filtered.

- **Completion rate**: `commitment.completion_rate` as a whole percent
  (`Math.round(rate * 100) + '%'`). Hint: `<completed> of <committed> committed across
  <sprints> sprints`. When `sufficient` is false or the rate is null: value `-`, hint
  `insufficient sample: <sprints> of <min_sample> sprints` (or `no completed sprints`
  when sprints is 0).
- **Cycle time**: `cycle_time.median_ms`. Hint: `median - <sample> completed intervals`
  when `sufficient`; otherwise the value is `-` and the hint is
  `insufficient sample: <sample> of <min_sample> intervals`.
- **Lead time**: `lead_time.median_ms`, same rule and wording (`completed intervals`).
- **Review turnaround**: `review_turnaround.median_ms`. Hint:
  `median - <sample> reviews` when `sufficient`; otherwise the value is `-` and the
  hint `insufficient sample: <sample> of <min_sample> reviews`.
- Duration format: `>= 1 day` -> `<n.n>d`; `>= 1 hour` -> `<n.n>h`; `>= 1 minute` ->
  `<n.n>m`; else `<n.n>s` (one decimal, e.g. `2.4d`, `6.2h`). Null -> `-`.
- The minimum is `delivery_health.min_sample` from the payload, not a hard-coded 3
  in the UI (the wording above renders that number).

### 4.5 KPI row - AI usage

All figures come from the in-scope session set (section 5.1), after project mapping,
the project filter and the date range (section 4.2).

- **Total tokens**: headline tokens = `input + output + reasoning` summed over
  in-scope sessions. Cache-read is excluded (section 5.2). Compact format (section
  4.7). Hint: `<n> project(s) - excludes cache read` where n is the number of distinct
  projects represented (singular/plural as written).
- **Spend (est.)**: sum of `cost_usd` over in-scope sessions (null costs excluded from
  the sum, never counted as 0). Value `$` + two decimals; `-` when no priced session
  or the model catalog is unavailable. Hint:
  - catalog available: `list-price estimate - <priced> of <total> sessions priced`
    (example: `list-price estimate - 73 of 98 sessions priced`);
  - catalog unavailable: `model catalog unavailable - cost not shown`.
- **Error rate** (boss ruling 2026-12-19): `(failed + interrupted) / denominator`
  where `denominator` = in-scope sessions that have usage (a `tokens` object;
  sessions with no token usage are excluded from numerator and denominator). Value:
  percent to one decimal (`(rate * 100).toFixed(1) + '%'`) or `-` when the denominator
  is 0. Hint: `<failed> failed - <interrupted> interrupted of <denominator> sessions`.
  A session with usage and an unknown outcome counts in the denominator only. (The
  mockup's 2.1% figure is illustrative; the formula above is the requirement.)
- **Busiest agent**: the registered agent name with the largest sum of headline
  tokens over in-scope sessions that map to a registered agent (section 5.4). Ties
  break alphabetically by name. Value: the name, or `-` when no in-scope session maps
  to a registered agent. Hint: `<compact tokens> tokens`.

### 4.6 Charts (hand-rolled SVG, no chart dependency)

All three charts are pure functions of the payload rendered as inline SVG (the
mockup is inline SVG; section 8 item 4). Each has `role="img"` and an `aria-label`.

- **Token usage by project**: horizontal bars, one row per project present in the
  in-scope sessions, sorted by headline tokens descending. Row: project name, a sub-
  label `<n> sessions`, bar width `tokens / max * 100%` (linear scale), right-aligned
  compact token count. Hover/`title` on a row gives the split:
  `input <n> - output+reasoning <n> - cache read <n>`. Empty set -> panel text
  `No sessions for this filter.`
- **Token usage by model donut**: segments by headline tokens for the top 3 models;
  when more than 3 models exist, the rest are one `other` segment; sessions with no
  model are their own `unknown` bucket and count toward the top-3/other ranking like
  any model (so `unknown` can appear as a legend row). Center label: total headline
  tokens (compact) and the word `tokens`. Legend rows: color dot, model name (`unknown`
  for the null bucket), `- <pct>%` (one decimal). Total 0 -> panel text
  `No token usage for this filter.` Use the fixed palette: primary `#1d4ed8`, green
  `#10b981`, amber `#f59e0b`, then violet `#8b5cf6` for `other`/`unknown`.
- **Daily spend by model**: stacked vertical bars, one bar per UTC day in the
  effective date range (default all-time: from the earliest recorded day to today;
  with `since` and/or `until`: from `since` (or earliest recorded day) to `until` (or
  today)), from the SQLite-backed `daily` series (section 6.3). Bar height = that
  day's total cost across priced models; y-axis max = largest day total (no tick
  labels needed; x-axis labels first day, middle day, last day as `Mon D`, e.g.
  `Dec 6`). Legend: top 3 models by cost over the range plus `other` for the
  remainder, each `- $<x.xx>`. Only priced models contribute to bar heights and
  legend; unpriced token rows are excluded and, when any exist in the range, a
  one-line note reads `<n> tokens across unpriced models are excluded from spend.`
  No priced rows -> panel text `No spend recorded yet.` When the range has more days
  than bars fit, keep one bar per day (the chart scrolls horizontally inside its
  panel on narrow screens rather than dropping days).
- Charts are not interactive beyond native `title` tooltips. No animation.

### 4.7 Detailed data table

- Columns in order: `Updated`, `Project`, `Agent`, `Model`, `Input`, `Out+reason`,
  `Cache read`, `Total`, `Cost`. Numeric columns are right-aligned and use
  `font-variant-numeric: tabular-nums`.
- Rows: every in-scope session (section 5.1), newest first by `updated_at` with nulls
  last, then by `session_id` ascending. All rows come in the overview payload; search
  and pagination are client-side.
- Cell rules:
  - `Updated`: relative age from `updated_at` (`<n>m ago`, `<n>h ago`, `<n>d ago`;
    `-` when null); `title` carries the exact ISO timestamp.
  - `Project`: registered project name (in-scope sessions always have one).
  - `Agent`: registered agent name (section 5.4) or `-`; `title` carries the session
    `agent_profile` when there is one.
  - `Model`: model id or `-`.
  - `Input`, `Out+reason`, `Cache read`: integers with `toLocaleString('en-US')`
    (e.g. `15,323,274`); `Out+reason` = `output + reasoning`; `-` for all three when
    the session has no token usage.
  - `Total`: headline tokens per session (input + output + reasoning), compact format:
    `n >= 1,000,000` -> `<n/1e6>.toFixed(n >= 1e7 ? 1 : 2) + 'M'` (15.8M, 1.38M);
    otherwise `n.toLocaleString('en-US')` (104,524, 329). `-` when no token usage. The
    cell `title` shows `+ <cache read> cache read (excluded)` with the formatted cache
    read count.
  - `Cost`: `-` when `cost_usd` is null (no model, model not in catalog, or catalog
    unavailable); `<$0.01` when `0 < cost_usd < 0.01`; else `$` + `cost_usd.toFixed(2)`.
    A priced session that genuinely costs zero (e.g. zero tokens) renders `$0.00`.
- Toolbar: `Search project or agent...` input (case-insensitive substring over
  project, agent name, agent profile, model and session id) and nothing else.
- Pagination: 10 rows per page. Footer: `Showing <a>-<b> of <n> sessions` and
  Previous/Next buttons (disabled at bounds). Search resets to page 1.
- Footnote text: `Cost is a list-price estimate computed lobby-side from the model
  catalog (the gateway reports no cost of its own); sessions without a model or an
  unmatched model show "-". Totals exclude cache read. Sessions from directories that
  match no registered project are excluded.` When the payload has
  `sessions.excluded_unmatched > 0`, append ` <n> session(s) excluded (unregistered
  directory).` When the payload has `sessions.truncated`, append ` Session read was
  truncated at the upstream page cap.`

### 4.8 No placeholder labels

No delta chips, no "+12.4%", no "v1"/"v2"/"beta"/"coming soon" markers inside the
Metrics module. The only static labels are the ones defined above, the panel titles
and the event chips of section 4.9.

### 4.9 Recent events panel

- Source: the lobby's own event stream - stored activity composed by the server (the
  durable `events` rows, approvals and the chat store; section 6.4) for the initial
  read, plus live updates over the existing SSE channel `GET /api/events`. The server
  composes rows; the client renders `{ category, text, ts }` with no client-side
  label logic beyond the chip.
- Rows: newest first, capped at 5 (D54, human change 2026-12-19: the mockup shows 5;
  the earlier ~20 was drift; the client renders at most 5 even if more arrive). Chip
  label per category as in the mockup: `task` -> `task`,
  `blocker` -> `blocker`, `approval` -> `approve`, `message` -> `msg`. Time: relative
  age on the right (`2m`, `18m`, `1h`, `3h`, `5h`; compact form without "ago").
- Live updates: while the Metrics module is mounted, the client subscribes to
  `/api/events` (same EventSource mechanism the chat uses). On any frame that can
  change the feed (`task.created`, `task.moved`, `task.deleted`, `task.commented`,
  `task.blocker.*`, `message.created`, `project.updated`), it debounces (about 500 ms)
  and re-fetches the recent-events read; it closes the stream on unmount. Approvals
  publish no bus event today, so an approval appears on the next SSE-triggered
  re-fetch or on Refresh (stated in the task comment; no new event type is added).
- Project filter: task/blocker/approval rows are kept to the selected project; chat
  messages have no project and appear only when no project filter is selected.
- Empty: `No recent events yet.` Error on the events read alone: keep the last rows
  (or empty) and show a one-line `Events unavailable` note; the rest of the page is
  unaffected.

### 4.10 States and errors

- First load: loading text/skeleton in each panel; the Refresh button is disabled.
- Error on load with no prior snapshot: a single error panel with the API message and
  a Retry button. A 403 from the metrics routes says the caller is not allowed to
  view usage metrics; a 503 `metrics_upstream_unavailable` says the OpenCode server
  could not be read.
- Error after a snapshot exists: keep showing the last snapshot and add a one-line
  error notice above the panels with Retry.
- Refresh, filter or date change replaces the snapshot on success.
- Empty data is never an error: zero sessions renders the empty texts in section 4.6
  and the table footer `Showing 0-0 of 0 sessions`.

## 5. Definitions (the numbers)

### 5.1 In-scope session set

One OpenCode `GET /api/session` full read (all pages, section 6.1) yields the session
list. A session is in scope when:

1. its normalized `location.directory` equals the normalized path of a registered
   project (section 5.5); sessions with no directory or no match are excluded from
   every session-derived number and from the table, and counted as
   `sessions.excluded_unmatched` (excluded by matching, never deleted); and
2. when a project filter is selected, that project equals the filter; and
3. when the date range is bounded, the UTC day of `updated_at` lies within
   [since, until]; a session with null `updated_at` is excluded from a bounded range
   and included in all-time.

Every in-scope session is counted once: KPI row 2, project bars, model donut, table
rows, and the session totals in `sessions` all use the same set. The daily chart uses
the `usage_daily` table with the same project matching and the `day` within
[since, until] (no `updated_at` windowing there; a message's day is its timestamp).

### 5.2 Tokens

- Headline tokens = `input + output + reasoning`. This is the `Total` column, the
  `Total tokens` KPI, the project bars, the model donut and the busiest-agent ranking.
- Cache read is excluded from every headline count; it is shown in the `Cache read`
  column and in hover/`title` breakdowns, and it is still billed (section 5.3).
- Cache write is captured (stored in `usage_daily`, present in the port type) but is
  not used in any v1 formula and has no column.
- A session whose upstream `tokens` object is absent has no token usage: its numeric
  cells and `Total` are `-` and it contributes 0 to sums. A missing sub-field inside a
  present `tokens` object counts as 0 (the object says the session used tokens; an
  absent counter is not a negative).
- The payload also carries the exact `input`, `output`, `reasoning`, `cache_read`
  sums so the tooltips/tests do not re-derive them from formatted strings.

### 5.3 Cost (list-price estimate)

- The gateway reports no cost (`session.cost` is 0). Cost is computed lobby-side from
  the model catalog (`GET /api/model`, section 6.1):
  `cost_usd = input/1e6 * rate_in + (output + reasoning)/1e6 * rate_out + cache_read/1e6 * rate_cache_read`.
  `rate_*` are the catalog's USD-per-million-token prices (the catalog fixture pins
  the unit; the expected values are derived from it). Per-session message cost and
  catalog prices agree on the unit; the daily series applies the same formula.
- Cache write is NOT in the formula (state this in the code comment on the formula).
- A session's `cost_usd` is null when it has no model, its model is not in the
  catalog, or the catalog is unavailable. Never 0 as a stand-in. A session with a
  matched model and genuinely zero usage costs 0.
- Aggregates: spend = sum of non-null costs; `priced_sessions` counts non-null costs;
  `total_sessions` is the in-scope count.
- Label is always `Spend (est.)` / `list-price estimate`; never "cost" as a fact.
- Catalog cache: held in memory by the metrics service for 60 minutes (TTL). An
  upstream failure keeps the previous catalog and marks `catalog_stale: true`; with no
  previous catalog, all costs are null and `catalog_available: false`.

### 5.4 Agent name

- A session maps to its registered agent by the same rule as `createSessionResolver`
  (reused, not re-implemented): the registry `boss.session` id maps to `boss`; an
  agent entry whose `session` equals the id maps to that agent's `name`; anything
  else has no registered agent (`agent_name: null`).
- The OpenCode session `agent` field (the agent file, e.g. `developer`) is a profile,
  not an identity; it is carried as `agent_profile` and shown only in the Agent cell's
  `title`, never as the Agent value.
- The busiest-agent KPI ranks registered `agent_name`s only; sessions without one do
  not contribute to it (they still count everywhere else).

### 5.5 Project path mapping

- Registered side: `registered_projects.path` (already absolute). Session side:
  `location.directory` (raw string).
- Normalization, both sides: `trim`; reject empty; `path.resolve(p)`; strip trailing
  separators (except a filesystem root). On Windows (`process.platform === 'win32'`,
  injectable for tests) also lowercase the whole path: drive letters and directory
  names compare case-insensitively and `/` and `\` both resolve to the platform
  separator. On POSIX, keep case (case-sensitive).
- Match is exact equality of normalized paths. No prefix/ancestor matching: a session
  in a worktree or subdirectory of a project, or an old `F:\...` machine path, matches
  nothing and is excluded. If such a directory should count, the human registers it
  as its own project.
- Registered project names are unique (existing registry constraint); a path matches
  at most one project.

### 5.6 Time

- Session `updated_at` is ISO from `time.updated` (epoch ms). Daily buckets are UTC
  days (`YYYY-MM-DD` of the message's `time.created` in UTC). `since` and `until` are
  inclusive UTC days; unset means unbounded on that side (both unset = all-time).
- The effective range is echoed in `scope.range`. The invalid case `since > until`
  and malformed dates are a 400 from the route schema.

## 6. System design

### 6.1 OpenCode usage port (new, separate from presence)

Finding 1: the current `integrations/opencode/sessions.ts` keeps only id/updatedAt/
agent and caps at 300 sessions for presence; presence is unchanged. A second port is
added in a new file `server/src/integrations/opencode/usage.ts`, created by
`createUsagePort(client)` from the existing `OpenCodeHttpClient`, exposed on
`OpenCodeIntegration` as optional `usage?: OpenCodeUsagePort` (optional so test doubles
stay constructible) and built by `createOpenCodeIntegration` in `index.ts`. All
protocol knowledge stays in `integrations/opencode`, exported through `index.ts` only.

```ts
export interface OpenCodeTokenCounts {
  input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number;
}
export interface OpenCodeUsageSession {
  id: string;
  updatedAt: string | null;      // ISO from time.updated
  agent: string | null;          // session agent FILE (profile), not an identity
  model: string | null;          // catalog model id (normalized from the captured shape)
  directory: string | null;      // location.directory
  outcome: 'succeeded' | 'failed' | 'interrupted' | null;
  tokens: OpenCodeTokenCounts | null;  // null = no tokens object on the session
}
export interface OpenCodeUsageSessionWindow {
  sessions: OpenCodeUsageSession[];
  truncated: boolean;            // safety cap ended the read before cursor.next was null
  limit: number;                 // 50 pages * 100 = 5000
}
export interface OpenCodeMessageUsage {
  id: string;
  createdMs: number | null;      // message time.created (epoch ms)
  model: string | null;
  tokens: OpenCodeTokenCounts | null;  // null for messages without usage (user msgs)
}
export interface OpenCodeModelRates {
  model: string;                 // catalog id (the id cost lookups use)
  rateIn: number; rateOut: number; rateCacheRead: number;  // USD per 1M tokens
}
export interface OpenCodeUsagePort {
  listAllSessions(): Promise<OpenCodeUsageSessionWindow>;
  listModels(): Promise<OpenCodeModelRates[]>;
  listSessionMessages(sessionId: string): Promise<{ messages: OpenCodeMessageUsage[]; truncated: boolean }>;
}
```

- Paging: `GET /api/session?limit=100[&cursor=...]`, follow `cursor.next` until null/
  empty; safety cap 50 pages; hitting the cap returns `truncated: true` (caller shows
  the note and continues with what it read). `GET /api/session/{id}/message` pages the
  same way if the captured shape carries a cursor; cap 20 pages (2000 messages) ->
  `truncated: true`.
- Loose parsing: envelopes and items are `z.looseObject` (unknown fields ignored);
  `data` must be an array of objects each with a non-empty string `id`, otherwise the
  whole call rejects as `PortError('invalid-response')` (same as presence). Known
  fields keep their value only when they match the expected type; a wrong-typed or
  absent field becomes null (one odd counter never blanks the panel). Token sub-fields
  are non-negative finite numbers, otherwise absent (present object -> absent counter
  counts as 0 downstream). `outcome` is kept only when it is one of the three known
  strings, else null. `model` is normalized to the catalog-style id string from the
  captured shape (plain string or nested object per the fixture).
- Captured fixtures: `server/test/fixtures/opencode/session-page.json` (one page
  envelope with two sessions, real nesting preserved), `model-list.json` (two models)
  and `session-messages.json` (a short mixed user/assistant list), captured from the
  live local OpenCode server on 2026-12-19 and trimmed (content text removed, ids and
  paths shortened). A `README.md` in that folder records the capture commands, date
  and that the nesting/keys are verbatim. The port unit test
  (`server/test/opencode-usage-port.test.ts`) parses the fixtures, proves paging past
  3 pages, the cap, loose fields -> null, malformed pages reject, message paging, and
  that the existing presence port (`server/test/opencode-sessions-port.test.ts`) is
  unchanged.
- The implementer confirms each field path against the captured fixture and the live
  server before writing the parser; the fixture is the contract afterwards.

### 6.2 Delivery health (reporting reuse, pooled)

- `ReportingRepository`'s existing per-project metrics builder is refactored so its
  SQL takes a list of registered project names (`rp.name IN (...)`) instead of one
  name; one project is the existing behaviour. `ReportingService` gains
  `metricsFor(projects: readonly string[]): MetricsReport` (no capability check
  inside; the metrics service enforces the caller's access before calling). An empty
  list returns null metrics with sample 0 and `sufficient: false`, never an error.
- Definitions and exclusions are the existing reporting strings; the UI shows the
  numbers with the wording of section 4.4.

### 6.3 Daily usage storage (migration 0024)

Finding 3 and boss ruling 2. Additive migration only (new tables, no row rewrites),
generated with `drizzle-kit` from `server/src/infrastructure/database/schema.ts` as
migration 0024; safe for the startup runner to apply on any restart. Nothing is
cleared: the tables start empty, are filled from the upstream per-message usage (which
carries real timestamps, so the whole past is reconstructed on the first backfill),
and are only ever replaced per session when that session is re-aggregated.

```sql
CREATE TABLE `usage_daily` (
  `session_id` text NOT NULL,
  `day` text NOT NULL,            -- UTC YYYY-MM-DD
  `model` text NOT NULL,          -- catalog model id; '' when the message has no model
  `input` integer NOT NULL DEFAULT 0,
  `output` integer NOT NULL DEFAULT 0,
  `reasoning` integer NOT NULL DEFAULT 0,
  `cache_read` integer NOT NULL DEFAULT 0,
  `cache_write` integer NOT NULL DEFAULT 0,
  PRIMARY KEY (`session_id`, `day`, `model`)
);
CREATE TABLE `usage_session_state` (
  `session_id` text PRIMARY KEY NOT NULL,
  `directory` text,               -- session location.directory, raw; mapped to a project at read
  `watermark_updated` text,       -- session time.updated (ISO) last processed; null = never
  `status` text NOT NULL,         -- 'ok' | 'truncated'
  `error` text,                   -- last fetch error text (null when none)
  `refreshed_at` text NOT NULL
);
```

- No index on `day`: the table is small (sessions x days x models, thousands of rows);
  add one if it passes ~100k rows (one-line comment in the migration/repository).
- Refresh (`usage-refresh-service.ts`): owned by the metrics module, driven by an
  unref'd interval every 60 s (`METRICS_USAGE_TICK_MS`, injected in tests) plus one
  tick shortly after startup. Each tick reads the live session list once, selects
  candidates (no state row, or state `watermark_updated` differs from the session's
  `updatedAt`) ordered by oldest `refreshed_at` first, and processes at most 10
  sessions per tick (`METRICS_USAGE_BATCH`). Every session with no state row is a
  backfill candidate, so the whole past is built in the first ticks (about 10 sessions
  per minute). Per session, sequentially: fetch its messages; aggregate in memory by
  (UTC day of `createdMs`, model or '') over messages with tokens; then in ONE short
  synchronous transaction replace that session's `usage_daily` rows (DELETE that
  session's rows then INSERT) and upsert `usage_session_state` (`directory`,
  `watermark_updated = session.updatedAt`, `status`, `error = null`, `refreshed_at`).
  Fetch errors: record state with `error` text and keep the watermark unchanged, so
  the session is retried on a later tick; previous usage rows are kept. Message paging
  truncation: record `status = 'truncated'`, advance the watermark, keep what was
  read; the chart note counts non-`ok` sessions. A session with no `updatedAt` is only
  processed while it has no state row.
- Coalescing: one run at a time; a tick that fires while a run is active is skipped.
  The HTTP calls for one session are awaited outside any transaction; no transaction
  is open across an await. The overview GET may ask the worker to run a tick when the
  last finished tick is older than 60 s, fire-and-forget (the request never awaits
  it).
- The daily series read joins `usage_daily` rows with `usage_session_state.directory`
  in memory, maps directory -> registered project (section 5.5) and excludes sessions
  whose directory matches no registered project (same matching rule as sessions, never
  a delete; a session excluded today is included as soon as its directory is
  registered). For a project filter only that project's sessions count. Rows are
  filtered by `day` within [since, until] (unset = unbounded). Rows are aggregated per
  (day, model): headline tokens and cost by the section 5.3 formula applied to the
  summed counters. Sessions in state `truncated` are excluded from the daily series
  and counted in `daily_truncated_sessions`.

### 6.4 Recent events reader

Finding 4 and boss ruling 3. The panel's rows are composed by the server from stored
activity, and the client keeps them fresh over the lobby's SSE channel (section 4.9).
No new event type and no client SSE subscription, no message-content logic client-side
beyond rendering the composed row.

Read: `GET /api/metrics/recent-events?project=<name>&limit=<1..50>` (default 20).
Output: `{ events: RecentEventRow[] }` with `RecentEventRow = { id: string; ts: string;
category: 'task' | 'blocker' | 'approval' | 'message'; text: string }`, newest first.

Sources (each capped at the 100 newest matching rows before merging, merge sorted by
`ts` descending then `id` descending, slice to `limit`):

- `events` table (the lobby event stream), types `task.created`, `task.moved`,
  `task.deleted`, `task.blocker.raised`, `task.blocker.resolved`,
  `task.blocker.escalated`, plus `task.commented`: text
  `<actor> commented on "<title>"`. Project filter: the payload's `project` when it
  has one, otherwise the task's registered project looked up by `payload.taskId` (a
  moved task whose row is gone is excluded from a project-filtered list). Text formats
  (human-readable labels as in the mockup):
  - created: `<actor> created "<title>" in <project>`;
  - moved: `<actor> moved "<title>" to <to>`;
  - commented: `<actor> commented on "<title>"`;
  - deleted: `<actor> deleted "<title>"`;
  - blocker raised: `<actor> raised a blocker on "<title>" (<severity>)`;
  - blocker resolved: `<actor> resolved a blocker on "<title>"`;
  - blocker escalated: `<project> blocker on "<title>" escalated to <boss|project head>`;
  - `<title>` comes from the `tasks` row by taskId (`#<taskId>` when the row is gone).
- `task_approvals` joined to `tasks` and `registered_projects`: decisions `approved`
  and `rejected` only (bypass stays out of the feed). Text: `<actor> approved
  "<title>" rev <revision>` / `<actor> rejected "<title>" rev <revision>`.
  Category `approval`.
- `messages` (the chat store), only when no project filter is selected (messages have
  no project) and only for human/boss callers (agents never receive message previews
  from this route): `<sender> -> <receiver or 'all'>: <body>` with body whitespace
  collapsed and cut to 100 characters (plus `...` when cut). Category `message`.
- `id` is `<source>:<row id>` (e.g. `events:123`, `approval:45`, `message:900`).
- The SSE live path uses the existing `GET /api/events` stream on the client; no
  server change to the stream is needed.

### 6.5 API routes (human/boss-only)

Boss ruling 4: the metrics routes are authenticated routes and MUST NOT join the open
loopback reads (`/api/events`, `/api/agents`, `/api/local-projects`, `/board.md`,
`/api/health`, `/api/ready`, `/api/auth-mode`). Both routes:
- use the tasks `callerHook` (identity / shared-token / open mode like every work
  route; in open mode the local operator is the human caller, as for the other work
  reads) and answer an agent caller (or any non-human/boss kind) with
  `AppError(403, 'not_allowed', 'usage metrics are human- or boss-only')`;
- are global for human/boss (no membership filter); `project` must be a registered
  project name -> `404 project_not_found` when unknown; names are `scope.projects`
  (all registered projects, sorted);
- keep capability checking as defense in depth: `requireCapability(caller, roles(),
  'read')` first, then the human/boss kind check.

**`GET /api/metrics/overview`** - query `project?` (non-empty registered project
name), `since?` and `until?` (YYYY-MM-DD, inclusive, both optional = all-time; both
present with `since > until` -> 400). One read replaces the page. Every field is
authoritative for the UI; null means "not available", never zero.

```ts
interface MetricsOverview {
  generated_at: string;                     // ISO
  scope: { project: string | null; projects: string[];
           range: { since: string | null; until: string | null } };   // effective echo
  sessions: {
    total: number; excluded_unmatched: number; truncated: boolean;
    by_outcome: { succeeded: number; failed: number; interrupted: number; unknown: number };
  };
  kpis: {
    delivery_health: {
      min_sample: number;
      completion: { value: number | null; completed: number; committed: number; sprints: number; sufficient: boolean };
      cycle_time: DurationMetric;           // { sample, sufficient, median_ms, mean_ms, min_ms, max_ms }
      lead_time: DurationMetric;
      review_turnaround: DurationMetric;
    };
    tokens: { headline: number; input: number; output: number; reasoning: number; cache_read: number };
    spend: { usd: number | null; priced_sessions: number; total_sessions: number; catalog_available: boolean; catalog_stale: boolean };
    error_rate: { value: number | null; failed: number; interrupted: number; denominator: number };
    busiest_agent: { name: string; tokens: number } | null;
  };
  by_project: Array<{ project: string; sessions: number; tokens: number;
                      input: number; output: number; reasoning: number; cache_read: number }>;
  by_model: Array<{ model: string | null; tokens: number }>;      // desc; null = no model
  table: Array<{ session_id: string; updated_at: string | null; project: string;
                 agent_name: string | null; agent_profile: string | null; model: string | null;
                 input: number | null; output: number | null; reasoning: number | null;
                 cache_read: number | null; total: number | null; cost_usd: number | null;
                 outcome: string | null }>;                       // newest first, nulls last
  daily: Array<{ day: string; models: Array<{ model: string; tokens: number; cost_usd: number | null }> }>;
  daily_truncated_sessions: number;
}
```

- The overview does NOT carry the recent-events rows; the panel reads them from the
  route below (so an SSE-triggered refresh never re-reads OpenCode).
- `sessions.excluded_unmatched` counts the sessions dropped by the project mapping
  from the fetched list and applies to all-time reads (with a bounded range it still
  counts every unmatched session in the fetched list; state it in a comment).
- Session list read failure -> `AppError(503, 'metrics_upstream_unavailable', ...)`.
  Model catalog failure -> 200 with costs null (section 5.3). Daily table read
  failures are DB errors and surface as 500 through the error handler.
- No API for refresh: the daily series is at most one tick (60 s) behind; Refresh
  re-reads the overview. The KPI row and table are live from the session read.

**`GET /api/metrics/recent-events`** - query `project?` (non-empty registered project
name), `limit?` (integer 1..50, default 20). Returns `{ events: RecentEventRow[] }`
per section 6.4. Same auth and `project` validation as the overview. Re-fetches on
SSE frames and on Refresh replace the rendered list (the API default 20 and the
limit range are unchanged; the client renders at most 5, D54).

### 6.6 Server module layout and wiring

- `server/src/modules/metrics/domain/` - pure helpers: token/cost/error-rate
  aggregation, date-window filtering (`inDateRange(updatedAt, since, until)`), project
  path normalization (`normalizeProjectPath(p, platform)`), recent-event text
  formatting, overview payload types.
- `server/src/modules/metrics/application/metrics-service.ts` - orchestration: port
  read, mapping, catalog cache, delivery health source, calls into repositories.
- `server/src/modules/metrics/application/usage-refresh-service.ts` - section 6.3.
- `server/src/modules/metrics/infrastructure/usage-repository.ts` - prepared
  statements for `usage_daily` / `usage_session_state`.
- `server/src/modules/metrics/infrastructure/events-repository.ts` - section 6.4
  queries.
- `server/src/modules/metrics/presentation/routes.ts` - `GET /api/metrics/overview`
  and `GET /api/metrics/recent-events`, both with `callerHook`.
- `server/src/app.ts` - construct the usage port from the OpenCode integration (when
  present; absent in a test double means session read fails -> 503), `UsageRefresh`,
  `MetricsService` (deps: usage port, `loadRegistry` reader, `() => projectRegistry.all()`,
  reporting metrics source, repositories, `onClose` cleanup of the tick timer) and
  register the routes. Tests may inject a usage port through `BuildAppOptions` (new
  optional `usage` field, test-only like `opencode`).
- `OpenCodeIntegration` gains optional `usage`; `compose` builds it in
  `createOpenCodeIntegration`. Presence code paths are untouched.

### 6.7 Web module structure

- `web/src/lib/metrics.ts` - payload types and `fetchMetricsOverview({ project, since,
  until })` + `fetchRecentEvents({ project, limit? })` using `requestJson` +
  `withReconnect` + `writeHeaders()` like `lib/reporting.ts`; paths
  `/api/metrics/overview` and `/api/metrics/recent-events` (omit unset params).
- `web/src/components/MetricsView.tsx` - heading, filter bar (project select, From/To
  date inputs, Refresh), KPI rows, panels, recent-events panel with the EventSource
  subscription (spec 4.9), states (loading/error/empty), table with search and
  pagination.
- `web/src/components/metrics-charts.tsx` - the three SVG chart components and the
  token/duration/cost formatters shared with the table (`formatCompactTokens`,
  `formatDuration`, `formatCost`, `formatPercent`).
- `web/src/App.tsx` - module type extension, Metrics render branch (no sidebar),
  breadcrumb `Metrics`, ContentBar trigger hidden for Metrics, pass a trigger prop to
  ContentBar.
- `web/src/components/Rail.tsx` - `Module` union, `MODULES` order (metrics first),
  icon import.
- `web/public/mockups/metrics-module.html` - commit the mockup as reference (finding
  12); it is design input, not shipped UI, and lives beside the existing tracked
  `kanban-board-mockup.html`.

## 7. Responsive directive (all live modules)

Finding 10. The human directive: every live module must work on PC, tablet and mobile,
not just Metrics. Office is the excluded stub (SCRUM-OPERATIONS s13): it is left
unchanged and out of the audit.

### 7.1 Breakpoints and test viewports

Tailwind defaults, matching the existing `useIsMobile` 768 boundary:
- mobile: `< 768px` - test at **390x844**;
- tablet: `768px .. 1023px` - test at **768x1024**;
- desktop: `>= 1024px` - test at **1366x900**.

### 7.2 Pass rules (every audited surface, every viewport)

1. No horizontal page scroll: `document.documentElement.scrollWidth <= window.innerWidth`.
   A region designed to scroll sideways (the Flowboard lanes, a data-table wrapper)
   scrolls inside itself and does not widen the page.
2. No clipped, overlapping or off-screen controls: every button, input, select and
   link is visible, or reachable by scrolling the container it lives in; nothing
   overlaps text or another control.
3. Dialogs and overlays fit inside the viewport: width `<= viewport - 2rem`, height
   bounded with internal scroll; the full dialog body and its actions are reachable.
4. Content uses the width it has: grids collapse as specified, long titles wrap or
   truncate instead of pushing layout, tables with many columns scroll horizontally
   inside their panel.
5. Touch: interactive controls keep their existing hit size or larger (never smaller
   than the current 36px rail buttons); no action is hover-only (hover may add
   `title` detail, never the only way to read a value or act).
6. Existing tests still pass; no shared component used by another module regresses
   at another viewport.

### 7.3 Metrics layout at each breakpoint

- KPI rows: 4 columns desktop, 2 columns tablet, 1 column mobile.
- Wide|narrow panel rows (project bars | donut; daily spend | events): two columns
  from `lg` (desktop: wide `1.4fr`, narrow `1fr`), one stacked column on tablet and
  mobile.
- Table: wrapper `overflow-x-auto`; the table keeps a min-width so columns stay
  legible and scrolls sideways inside the panel on tablet and mobile.
- Heading + filter bar: wrap onto two lines on mobile (project select, From/To date
  inputs, Refresh all reachable); the select may take the full row.
- Charts: fill their panel width (`width: 100%` SVG with a viewBox); the daily chart
  scrolls horizontally inside its panel when the range has many days; donut legend is
  one line per model and may wrap.

### 7.4 Audited surfaces (inventory)

1. Shell: Rail (48px mobile / 60px >= md), ContentBar (trigger + breadcrumb), offline
   banner, Sidebar (offcanvas sheet below 768, fixed left offset from 768), scrolled
   content regions.
2. Chat: ChatFeed, Composer, typing line, ChatNav (sidebar content in the sheet on
   mobile).
3. Projects: Flowboard (lane columns scroll horizontally inside the board), project
   view tabs, Backlog, Sprints, Sprint review, Approvals, Coordination, Reports, ALL
   portfolio.
4. Metrics (new - rules in 7.3).
5. Dialogs: Settings (Tags/Roles), Connection, Add project.
6. Floating chat launcher and its overlay panel (button and panel already viewport-
   bounded; verify at 390x844).
7. Office: excluded (unchanged stub).

### 7.5 Verification procedure (used by every responsive task and by QA)

Build the static export (`npm run build -w web`) and open the lobby dashboard at
`http://127.0.0.1:3005/ui/` (or `npm run dev -w web`). In a browser set the viewport
to each of 390x844, 768x1024 and 1366x900 and, for every surface of section 7.4 that
the task owns:
1. navigate to the surface (each module, each project view tab, each dialog, the
   launcher open);
2. run `({sw: document.documentElement.scrollWidth, iw: window.innerWidth})` and
   confirm `sw <= iw`;
3. check rules 2-5 of 7.2 by inspection (controls reachable, no overlap, dialog fits,
   table scrolls inside its panel);
4. record the result in the task comment (viewport, surface, pass/fail and what was
   fixed). A failure is fixed in the same task.

## 8. Trade-offs considered

1. **Daily history storage.** (a) `usage_daily` aggregated per session-day-model with a
   per-session watermark (chosen: small table, idempotent replace-per-session, one
   fetch per changed session, additive and never cleared). (b) One row per message
   (exact but unbounded growth, needs message-level dedup for no benefit). (c)
   Recompute from OpenCode messages on each request (rejected: many upstream calls per
   page view, slow, blocks the event loop), (d) Collecting history from launch day
   only (rejected by the ruling: the whole past must render).
2. **Cost.** Computed at read from a cached catalog (chosen: rates stay current, no
   stored cost to invalidate); gateway `session.cost` is 0 and unusable; storing cost
   per row would go stale when rates change.
3. **Recent events.** A small server-composed read of stored activity (chosen:
   labels are composed once server-side; approvals are not on the event bus, so a
   client SSE subscriber would still need a history query) plus the existing SSE
   channel as a refresh trigger on the client; the panel does not re-read OpenCode on
   an SSE frame because events have their own route. SSE push of composed rows was
   rejected (needs a second stream or new event types).
4. **Charts.** Hand-rolled inline SVG (chosen: three simple shapes, no dependency,
   the mockup is inline SVG, trivial to test with aria labels); a chart library
   rejected as unnecessary.
5. **Full session read.** A separate `usage` port (chosen) rather than widening the
   presence read: presence keeps its 300-session window and tests untouched; metrics
   gets full paging and full fields with its own loose parser and fixtures.
6. **Catalog cache.** In-memory 60-minute TTL with stale fallback (chosen) over
   persisting the catalog in SQLite (no table, no migration).
7. **Metrics API shape.** One overview endpoint plus one lightweight events endpoint
   (chosen) over separate endpoints per panel: one payload, one project/date filter,
   one scope decision, one auth check, while SSE refreshes touch only events.
8. **Auth.** callerHook + human/boss kind check (chosen) over adding the routes to the
   open reads: ruling 4 forbids open loopback reads for usage/spend; the same hook
   keeps identity, shared-token and open-mode behavior consistent with the rest of
   the work routes.

## 9. Calls made in this spec (check these)

1. Error rate = `(failed + interrupted) / sessions-with-usage` in the project and
   date window (ruling 3); sessions-with-usage = sessions having a `tokens` object;
   unknown outcome counts only in the denominator; the mockup's 2.1% is illustrative.
2. Agent column and busiest agent use the registered agent name (boss/registry by
   session id, same rule as `createSessionResolver`); the session agent file is only a
   tooltip profile.
3. Project mapping is exact normalized-path equality (case-insensitive and separator-
   normalized on Windows); no ancestor/worktree matching; unmatched sessions are
   excluded by matching at read, never deleted.
4. Delivery health is pooled across the registered projects when All projects is
   selected, and single-project when filtered (reporting metrics builder takes a
   project list); it is not date-filtered.
5. Default landing module is Metrics (D54, 2026-12-19: supersedes the earlier
   "stays Chat"); Metrics is first in the rail and renders without the left sidebar.
6. Cost uses `input*rate_in + (output+reasoning)*rate_out + cache_read*rate_cache_read`
   from the catalog at read time; cache write excluded; unpriced is `-`, never $0; the
   catalog is cached 60 minutes with stale fallback.
7. Daily history is `usage_daily` + `usage_session_state` (migration 0024, additive),
   backfilled for the whole past from per-message timestamps, refreshed by a 60 s tick
   that processes at most 10 changed sessions per tick, one short transaction per
   session, no transaction across an await; truncated sessions are excluded from the
   chart and counted.
8. Recent events are composed by the server from `events`, `task_approvals` and
   `messages` (newest first, 20 default / 50 max), refreshed live by the client on
   `/api/events` SSE frames, with mockup chip labels; messages appear only without a
   project filter and only for human/boss callers; approvals have no bus event and
   appear on the next refresh.
9. The date range (From/To, default all-time) scopes the AI-usage KPI row, both token
   charts, the daily chart, the table and the session counts by UTC day; delivery
   health and recent events are not date-filtered.
10. Charts are hand-rolled SVG; table search and pagination are client-side (10 rows a
    page) over the payload; the table does not page server-side.
11. Both metrics routes are human/boss-only authenticated routes (not open loopback
    reads); an agent caller is refused `403 not_allowed`.
12. The mockup file is committed as a reference beside the existing kanban mockup.
13. Daily buckets, the date bounds and the window comparisons are UTC.

## 10. Documentation status

- **SCRUM-OPERATIONS s12 is corrected at commit `8ebcaba`** (boss-maintained, 2026-12-19):
  message items carry per-message token usage; per-message cost is provider-dependent
  (0 on this gateway) and computed lobby-side from catalog rates. No further doc
  change is requested by this feature. Finding 9 is resolved by that commit.
- **s13 Presence:** unchanged behaviour (300 sessions, three pages). A future s13 edit
  may note that the presence window is separate from the Metrics module's full session
  read (safety cap 5000 sessions); this is a note for boss, not a blocker.
- Findings 5, 8, 9 and 10 from the task description are resolved by the rulings and
  the corrected doc (error rate formula in section 4.5, default landing Chat in 4.1,
  correction committed at `8ebcaba`, responsive directive in section 7).

## 11. What is left to the builder

- Exact field nesting of the OpenCode session, message and model payloads: pinned by
  the captured fixtures (section 6.1) before the parser is written; the fixture is the
  contract after that.
- The exact migration file name generated by drizzle-kit (0024 prefix) and the
  snapshot/journal entries; the DDL in section 6.3 is the contract.
- Visual polish inside the stated layout (spacing, colors) consistent with the
  existing Tailwind/shadcn tokens and the mockup.
- The responsive fixes each surface needs; the rules, viewports and procedure in
  section 7 are the acceptance contract.
