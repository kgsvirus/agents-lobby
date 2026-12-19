# Metrics Module and Dashboard Responsiveness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Metrics module (rail first, before Chat; default landing stays Chat) built from one full OpenCode session read, a catalog-priced cost estimate, an additive SQLite daily-usage history backfilled for the whole past, a recent-events panel from the lobby event stream (stored activity + SSE), human/boss-only metrics routes, a searchable session table with a since/range date filter (default all-time) - plus every live dashboard module working at 390x844, 768x1024 and 1366x900.

**Architecture:** A new `server/src/modules/metrics` module owns the domain calculations, an added `usage` port on the OpenCode integration (separate from the 300-session presence port), a `usage_daily`/`usage_session_state` migration (0024, additive) with a batched refresh worker, a recent-events reader and two human/boss-only routes: `GET /api/metrics/overview` (reusing the reporting metrics builder, now pooled across a project list, plus the new error-rate and date-window rules) and `GET /api/metrics/recent-events` (the client refreshes it on `/api/events` SSE frames). The web adds `MetricsView` + SVG charts + a client, wired into `Rail`/`App`; then shell, Chat and Projects surfaces are made responsive against the spec's viewport rules.

**Tech Stack:** Node 24, Fastify 5, better-sqlite3 + drizzle migrations, zod 4, vitest; Next 15 static export, React 19, Tailwind v4, shadcn/ui, lucide-react. No new npm dependency.

**Spec:** `docs/superpowers/specs/2026-12-19-metrics-module-design.md`

## Global Constraints

- ASCII only in documents, code and web copy (no em/en dashes, curly quotes, ellipses).
- Boss rulings (2026-12-19, task #108): default landing stays Chat, Metrics is first in the rail only; no destructive clearing - `usage_daily` is additive (migration 0024), full-past backfill from per-message timestamps, UI date filter (since/range, default all-time), unmatched sessions excluded by matching and never deleted; error rate = (failed + interrupted) / sessions-with-usage in the selected window; usage/spend routes are human/boss-only and must not join the open loopback reads; SCRUM-OPERATIONS s12 was corrected at `8ebcaba`.
- No placeholder labels in the Metrics module: no delta chips, no `v1`/`v2`/`beta` text. Cost is always a `list-price estimate`; unpriced is `-`, never `$0`.
- No new npm dependency (charts are hand-rolled inline SVG).
- Every implementation task runs in its own worktree branch; the canonical checkout stays on `main`.
- Migrations are additive DDL only (new tables) and safe for the startup runner to apply on any restart; `npm run db:generate -w server` reports no diff after the migration is applied.
- Never put an `await` inside a SQLite transaction; never run a per-message synchronous loop over an unbounded list.
- Presence behaviour is unchanged: `listSessions()` keeps its 300-session / 3-page cap and `server/test/opencode-sessions-port.test.ts` keeps passing unmodified.
- Rail order is Metrics, Chat room, Projects, Office; `useState<Module>('chat')` stays the landing default.
- Server tests never contact a live OpenCode server (inject `fetchImpl` or fake ports).
- Verification commands from the repo root unless prefixed: `npx vitest run <test files>`, `npx tsc -p server/tsconfig.json --noEmit`, `npx tsc -p web/tsconfig.json --noEmit`, `npm run build -w web`, `npm run db:generate -w server`.

## Review Focus

1. **An odd OpenCode payload** (unknown extra field, wrong-typed counter, 6000 sessions, cursor that never ends) must not blank the panel or hang: per-field wrong type -> null, whole page invalid -> port error, paging capped at 50 pages with `truncated: true` (Task 1).
2. **A directory that only nearly matches a project** (drive-letter case, `/` vs `\`, trailing slash, a worktree or nested folder under a project root, an old `F:\` path) must map only on exact normalized equality and otherwise be excluded, never attributed to the parent project and never deleted (Tasks 2, 7).
3. **An unpriced session** (no model, model not in catalog, catalog down) must cost `null` -> `-` and stay out of the spend sum, never count as $0; a priced zero-usage session may cost $0.00 (Tasks 2, 7, 9).
4. **A refresh sweep meeting a failing or truncated session** must not double-count or lose rows: one short transaction per session, fetch error keeps previous rows and the watermark so it retries, truncation marks the session excluded from the chart and counted, and another session's rows are never touched (Task 4).
5. **A non-human caller or an unauthenticated browser** must be refused the metrics routes (`403 not_allowed` / `401` in identity mode) rather than receiving usage or chat content; the routes are not on the open-read list (Task 7).
6. **A 390x844 viewport with the session table, a dialog, the Flowboard or the top bar** must not widen the page: `document.documentElement.scrollWidth <= window.innerWidth`, the region scrolls inside itself, and controls stay reachable (Tasks 9, 10, 11, 12, 13 browser checks).

## Task dependency map

| Task | Title | Complexity | Depends on |
|---|---|---|---|
| 1 | OpenCode usage port with captured fixtures | medium | none |
| 2 | Metrics domain calculations, date window, path mapping, event text | medium | Task 1 |
| 3 | Migration 0024 - usage_daily and usage_session_state | complex | none |
| 4 | Usage refresh worker and repository | complex | Tasks 1, 3 |
| 5 | Reporting metrics pooled across a project list | medium | none |
| 6 | Recent events repository | medium | Task 2 |
| 7 | `GET /api/metrics/overview` and `GET /api/metrics/recent-events` (human/boss-only) | complex | Tasks 1, 2, 3, 4, 5, 6 |
| 8 | Web metrics client | simple | Task 7 |
| 9 | Metrics view, rail entry, recent-events SSE panel, mockup commit (responsive at three viewports) | complex | Task 8 |
| 10 | Responsive shell, dialogs and floating launcher | medium | Task 9 |
| 11 | Responsive Chat module | medium | Task 10 |
| 12 | Responsive Projects views - Flowboard, view tabs, ALL portfolio | medium | Task 10 |
| 13 | Responsive Projects panels - Backlog, Sprints, Review, Approvals, Coordination, Reports | medium | Task 10 |

Every task below carries the six required fields: Deliverable, Acceptance criteria, Verification, Dependencies, Complexity, Escalation. The complexity label is also in the task heading line.

---

### Task 1: OpenCode usage port with captured fixtures (medium)

**Deliverable:** `createUsagePort(client)` in `server/src/integrations/opencode/usage.ts` (full-paging session read, model catalog read, session message read) with captured fixtures and its unit test, exposed on `OpenCodeIntegration.usage` through `index.ts`.

**Acceptance criteria:**
1. Fixtures `server/test/fixtures/opencode/session-page.json`, `model-list.json`, `session-messages.json` and `README.md` exist; the README records the capture date (2026-12-19), the three URLs and "nesting and keys verbatim, content trimmed".
2. `listAllSessions()` parses the fixture into `OpenCodeUsageSession` (id, updatedAt ISO, agent, model, directory, outcome, five token counts), follows `cursor.next` past 3 pages, stops at 50 pages with `truncated: true` and `limit: 5000`.
3. Loose parsing: a wrong-typed or absent known field becomes null without failing the page; an unknown extra field is ignored; `data` not an array or an item without a string `id` rejects with `PortError` code `invalid-response`.
4. `listModels()` maps the fixture to `OpenCodeModelRates` with the captured concrete prices; a malformed list rejects.
5. `listSessionMessages()` maps the fixture (user message -> `tokens: null`; assistant -> counts, model, createdMs) and caps at 20 pages with `truncated: true`.
6. `OpenCodeIntegration.usage?: OpenCodeUsagePort` is built by `createOpenCodeIntegration`; `createUsagePort` is not exported from `index.ts`; `server/test/opencode-sessions-port.test.ts` passes unmodified.

**Verification:** `npx vitest run server/test/opencode-usage-port.test.ts server/test/opencode-sessions-port.test.ts server/test/opencode-client.test.ts` passes; `npx tsc -p server/tsconfig.json --noEmit` clean.

**Dependencies:** none.

**Complexity:** medium.

**Escalation:** none.

**Files:**
- Create: `server/src/integrations/opencode/usage.ts`
- Create: `server/test/fixtures/opencode/session-page.json`, `model-list.json`, `session-messages.json`, `README.md`
- Modify: `server/src/integrations/opencode/index.ts` (types, optional `usage` on `OpenCodeIntegration`, build it in `createOpenCodeIntegration`)
- Test: `server/test/opencode-usage-port.test.ts`

**Interfaces:**
- Produces: `createUsagePort(client: OpenCodeHttpClient): OpenCodeUsagePort` in `usage.ts`; exported types `OpenCodeUsagePort`, `OpenCodeUsageSession`, `OpenCodeUsageSessionWindow`, `OpenCodeTokenCounts`, `OpenCodeMessageUsage`, `OpenCodeModelRates` from `index.ts`; `OpenCodeIntegration.usage?: OpenCodeUsagePort`.
- `OpenCodeUsagePort` methods and shapes are exactly spec 6.1: `listAllSessions()`, `listModels()`, `listSessionMessages(sessionId)`.
- Consumes: existing `OpenCodeHttpClient.request`, `toPortError` (`integrations/opencode/errors.ts`), `createOpenCodeClient` (tests).

- [ ] **Step 1: Capture the fixtures (before the parser).** Run against the live local OpenCode server (credentials via `~/.config/opencode/service.json` as `client.ts` does, or `opencode service status` URL) with `curl`/fetch: `GET /api/session?limit=2`, `GET /api/model`, and `GET /api/session/{id}/message` for one session with both user and assistant messages (add `?limit=5` only if the endpoint supports it). Save one trimmed copy of each under `server/test/fixtures/opencode/`: keep the real envelope, keys and nesting verbatim; shorten ids/paths; drop message text/parts. Write `README.md` with the capture date (2026-12-19), the three URLs and "nesting and keys verbatim, content trimmed". Confirm the session item really carries `tokens.{input,output,reasoning,cache.read,cache.write}`, `location.directory`, `agent`, `model`, `time.updated`, `outcome`; the model list really carries the id and input/output/cache-read prices per 1M tokens; the message item really carries per-message tokens, model and `time.created`.
- [ ] **Step 2: Write the failing test** - `opencode-usage-port.test.ts` (fetch injected through `createOpenCodeClient` as in `opencode-sessions-port.test.ts`):
  - parses `session-page.json` into the full record shape (id, updatedAt ISO, agent, model, directory, outcome, all five token counts); model id is the catalog-style id string;
  - pages past 3 pages (4 pages of one item -> all 4 read, `truncated: false`, second URL carries `cursor=`); 51 pages of cursor `more` -> stops at 50, `truncated: true`, `limit: 5000`;
  - loose parse: an item with `tokens.input: "oops"` and an unknown extra field still parses, `tokens.input` is null (downstream 0), unknown field ignored; `outcome: "weird"` -> null; a page with `data: "nope"` or an item without a string `id` rejects with `PortError` code `invalid-response`;
  - `listModels()` maps `model-list.json` to `{ model, rateIn, rateOut, rateCacheRead }` and preserves the captured price unit (assert the concrete numbers from the fixture); malformed list rejects;
  - `listSessionMessages()` maps `session-messages.json`: user message -> `tokens: null`, assistant -> token counts, `model`, `createdMs`; cap of 20 pages sets `truncated: true`.
- [ ] **Step 3: Run it** - `npx vitest run server/test/opencode-usage-port.test.ts`; expect FAIL (module missing).
- [ ] **Step 4: Implement** `usage.ts` with `z.looseObject` page schemas (id required; known fields narrowed by type, wrong type -> null; token sub-fields non-negative finite numbers else absent), cursor paging with the caps (50 pages sessions / 20 pages messages), `toPortError('usage ...', err)` wrapping; add the types and the optional `usage` port to `index.ts` composition.
- [ ] **Step 5: Verify** - `npx vitest run server/test/opencode-usage-port.test.ts server/test/opencode-sessions-port.test.ts server/test/opencode-client.test.ts`; `npx tsc -p server/tsconfig.json --noEmit`. The sessions-port test must pass unchanged; the client AST surface guard in `opencode-client.test.ts` must pass (types are exported from `index.ts`, `createUsagePort` is not).
- [ ] **Step 6: Commit** - `feat: OpenCode usage port with full paging and captured fixtures`

---

### Task 2: Metrics domain calculations, date window, path mapping, event text (medium)

**Deliverable:** the pure domain helpers in `server/src/modules/metrics/domain/` (`types.ts`, `usage.ts`, `paths.ts`, `events.ts`) and their unit test.

**Acceptance criteria:**
1. `types.ts` mirrors `MetricsOverview` (no `events` field; `scope.range`) and `RecentEventRow` field for field from spec 6.4/6.5.
2. `costUsd` = `input/1e6*rateIn + (output+reasoning)/1e6*rateOut + cache_read/1e6*rateCacheRead`; cache write is ignored; reasoning bills at the output rate; the fixture-rate expected value passes.
3. `errorRate` = `(failed + interrupted) / denominator` over sessions whose `tokens !== null` (tokens-null sessions excluded from the denominator; unknown outcome counts only in the denominator; zero denominator -> `value: null`); a 1 failed + 1 interrupted of 36 result gives 0.0556.
4. `utcDay`/`inDateRange`: inclusive UTC-day compare for since-only, until-only, both, and all-time; a null `updatedAt` returns false when any bound is set and true all-time.
5. `busiestAgent` sums headline tokens (cache read excluded), ignores null `agent_name`, breaks ties alphabetically.
6. `paths`: win32 case-insensitive and separator-insensitive, posix case-sensitive, trailing slash stripped, empty -> null, no ancestor/worktree match, nested registered projects map to their own names.
7. `events`: the seven task-event templates (including `commented`), the approved/rejected approval wording, and the message preview (whitespace collapsed, cut at 100 chars with `...`) match spec 6.4.

**Verification:** `npx vitest run server/test/metrics-domain.test.ts` passes; `npx tsc -p server/tsconfig.json --noEmit` clean.

**Dependencies:** Task 1 (imports `OpenCodeUsageSession`, `OpenCodeTokenCounts`, `OpenCodeModelRates`).

**Complexity:** medium.

**Escalation:** none.

**Files:**
- Create: `server/src/modules/metrics/domain/types.ts`, `usage.ts`, `paths.ts`, `events.ts`
- Test: `server/test/metrics-domain.test.ts`

**Interfaces:**
- Produces: `costUsd(tokens: OpenCodeTokenCounts, rate: OpenCodeModelRates): number`; `utcDay(iso: string): string`; `inDateRange(updatedAt: string | null, since: string | null, until: string | null): boolean`; `normalizeProjectPath(p: string, platform?: NodeJS.Platform): string | null`; `projectPathIndex(projects: readonly { name: string; path: string }[], platform?): Map<string, string>`; `resolveProject(directory: string | null, index: Map<string, string>): string | null`; `errorRate(sessions)` returning `{ value, failed, interrupted, denominator }`; `sumTokens(tokens: OpenCodeTokenCounts)`; `aggregateSessions(rows)`; `busiestAgent(rows)`; `taskEventText(type, payload, title)`, `approvalText(decision, actor, title, revision)`, `messagePreview(sender, receiver, body)`.
- Consumes: `OpenCodeUsageSession`, `OpenCodeTokenCounts`, `OpenCodeModelRates` from `integrations/opencode/index.js` (Task 1).

- [ ] **Step 1: Write the failing test** - `metrics-domain.test.ts`:
  - `costUsd`: fixture rates; cache_write ignored (same tokens with cacheWrite 0 vs 1e9 -> same cost); reasoning billed at the output rate; expected value from the fixture's own numbers.
  - `errorRate`: 36 sessions with a `tokens` object: 34 succeeded, 1 failed, 1 interrupted -> `value: 0.0556` (2/36 rounded to 4 decimals), `failed: 1`, `interrupted: 1`, `denominator: 36`; a session with `tokens: null` is excluded from the denominator; a session with tokens and unknown outcome counts only in the denominator; zero usage sessions -> `value: null`.
  - `inDateRange` / `utcDay`: `2026-12-18T23:30:00Z` is day `2026-12-18`; inclusive bounds match on the boundary days; `since` only / `until` only / both null (all-time) behave; null `updatedAt` gives false in a bounded range and true all-time.
  - `busiestAgent`: sums headline tokens (cache read excluded), ignores `agent_name: null`, tie -> alphabetical.
  - `paths`: on `'win32'`, `E:\Dev\Proj\` and `e:/dev/proj` normalize equal; `E:\Dev\Proj\.worktrees\x` and `E:\Dev\Other` do not match `E:\Dev\Proj`; on `'posix'`, `/home/a/Proj` and `/home/a/proj` are different; trailing slash, empty string -> null; a nested registered project (`C:\Lobby` and `C:\Lobby\projects\TaskFlow`) maps each exact path to its own name.
  - `events`: each of the seven task-event templates (including `commented`), approval approved/rejected wording (`<actor> approved "<title>" rev <n>`), message preview collapses whitespace and cuts at 100 chars with `...`.
- [ ] **Step 2: Run it** - `npx vitest run server/test/metrics-domain.test.ts`; expect FAIL.
- [ ] **Step 3: Implement** the four domain files; the overview types mirror spec 6.5 field for field (no `events` field on the overview; `scope.range` included).
- [ ] **Step 4: Verify** - `npx vitest run server/test/metrics-domain.test.ts`; `npx tsc -p server/tsconfig.json --noEmit`.
- [ ] **Step 5: Commit** - `feat: metrics domain calculations, date window, path mapping and event text`

---

### Task 3: Migration 0024 - usage_daily and usage_session_state (complex)

**Deliverable:** the drizzle definitions and generated migration 0024 adding the two `usage_*` tables exactly as spec 6.3, with a migration test.

**Acceptance criteria:**
1. `schema.ts` declares both tables: `usage_daily (session_id, day, model, input, output, reasoning, cache_read, cache_write, PK(session_id, day, model))` and `usage_session_state (session_id PK, directory, watermark_updated, status, error, refreshed_at)`.
2. Generated `0024_*.sql` is additive CREATE TABLE only (no ALTER/DROP of existing tables); the snapshot and `_journal.json` entry exist.
3. A fresh migrated DB has both tables, the planned columns and composite primary key; a duplicate `(session_id, day, model)` insert fails.
4. A DB migrated to 0023 with existing rows upgrades to 0024 with all pre-existing rows unchanged and clean foreign-key/integrity checks.
5. `npm run db:generate -w server` reports no diff after the migration.

**Verification:** `npx vitest run server/test/migration-0024-usage-tables.test.ts server/test/migration.test.ts` passes; `npm run db:generate -w server` reports no schema changes; `npx tsc -p server/tsconfig.json --noEmit` clean.

**Dependencies:** none.

**Complexity:** complex (touches migrations).

**Escalation:** needs a senior when the drizzle-generated SQL differs from the planned DDL or the journal/snapshot needs a manual edit.

**Files:**
- Modify: `server/src/infrastructure/database/schema.ts` (drizzle `sqliteTable` definitions for both tables)
- Create: `server/src/infrastructure/database/migrations/0024_*.sql` + `meta/0024_snapshot.json` + `meta/_journal.json` entry (via `npm run db:generate -w server`)
- Test: `server/test/migration-0024-usage-tables.test.ts`

**Interfaces:**
- Produces: tables `usage_daily` and `usage_session_state` exactly as spec 6.3; testable through better-sqlite3.

- [ ] **Step 1: Write the failing test** - `migration-0024-usage-tables.test.ts`: open a fresh temp DB through `openDatabase` + `runMigrations`; both tables exist with the planned columns (PRAGMA table_info) and the composite primary key; inserting a duplicate `(session_id, day, model)` fails; a DB migrated to 0023 with sample rows in existing tables (use the test helper pattern in `server/test/migration.test.ts`) applies 0024 with every pre-existing row unchanged and foreign-key/integrity checks clean.
- [ ] **Step 2: Run it** - `npx vitest run server/test/migration-0024-usage-tables.test.ts`; expect FAIL (no such table).
- [ ] **Step 3: Generate the migration** - add both tables to `schema.ts`, run `npm run db:generate -w server`; confirm the generated SQL matches the spec DDL (additive CREATE TABLE only) and the journal/snapshot landed. Do not hand-edit the generated SQL unless the generator diverges from the DDL (then fix `schema.ts` and regenerate).
- [ ] **Step 4: Verify** - `npx vitest run server/test/migration-0024-usage-tables.test.ts server/test/migration.test.ts`; `npm run db:generate -w server` reports no schema changes; `npx tsc -p server/tsconfig.json --noEmit`.
- [ ] **Step 5: Commit** - `feat: usage_daily and usage_session_state tables (migration 0024)`

---

### Task 4: Usage refresh worker and repository (complex)

**Deliverable:** `UsageRepository` and `UsageRefreshService` (additive per-session backfill and incremental watermark refresh, batched, coalesced) with their test.

**Acceptance criteria:**
1. `UsageRepository` provides `listStates()`, `writeSession(sessionId, rows, state)` (one transaction: delete only that session's rows, insert rows, upsert state), `recordFetchError(sessionId, state)` (state only) and `readDailySince(firstDay | null)`.
2. `UsageRefreshService` backfills every session with no state row from its per-message timestamps: a 40-day history session writes all 40 days in one tick; user messages (tokens null) are skipped; state stores directory, watermark = updatedAt, status `ok`, refreshedAt.
3. No clearing: writing session B never alters session A's rows; unchanged `updatedAt` sessions are not fetched again on the next tick.
4. A changed session (`updatedAt` moved) is the only one fetched; its rows are replaced and its watermark updated.
5. Batch: 15 candidates -> tick 1 processes 10 (oldest `refreshedAt` first), tick 2 the rest.
6. Fetch error: state `error` set, watermark unchanged, previous rows kept, retried next tick. Truncated message paging: state `status: 'truncated'`, watermark advanced, no retry while `updatedAt` is unchanged.
7. `tick()` is coalesced (concurrent call returns without a second run); `requestTick()` is rate-limited; no port fetch ever runs while `db.inTransaction` is true.

**Verification:** `npx vitest run server/test/metrics-usage-refresh.test.ts` passes; `npx tsc -p server/tsconfig.json --noEmit` clean.

**Dependencies:** Task 1 (port types), Task 3 (tables).

**Complexity:** complex (concurrency and event-loop safety).

**Escalation:** needs a senior when a live sweep produces an OPS-06 event-loop lag line above 500 ms or a per-session write cannot stay in one synchronous transaction.

**Files:**
- Create: `server/src/modules/metrics/infrastructure/usage-repository.ts`, `server/src/modules/metrics/application/usage-refresh-service.ts`
- Test: `server/test/metrics-usage-refresh.test.ts`

**Interfaces:**
- Produces: `UsageSessionStateRow { sessionId, directory: string | null, watermarkUpdated: string | null, status: 'ok' | 'truncated', error: string | null, refreshedAt: string }`; `UsageDailyRow { sessionId, day, model, input, output, reasoning, cacheRead, cacheWrite }`; `UsageRepository(db)` methods above; `UsageRefreshService({ port: Pick<OpenCodeUsagePort, 'listAllSessions' | 'listSessionMessages'>, repo, now: () => Date, batch?: number (10), tickMs?: number (60000), requestMinIntervalMs?: number (60000) })` with `start()`, `stop()`, `tick()`, `requestTick()`.
- Consumes: Task 1 port types, Task 3 tables.

- [ ] **Step 1: Write the failing test** - `metrics-usage-refresh.test.ts` (temp DB via `openDatabase` + `runMigrations`, fake port):
  - backfill: 3 sessions, each with messages across 2 UTC days and 2 models -> rows per (day, model) summed; user messages (tokens null) skipped; state row has directory, watermark = updatedAt, status `ok`, refreshedAt; a long-history session (messages spanning 40 days) writes all 40 days in one tick (full-past backfill from message timestamps);
  - no clearing: writing session B never removes or alters session A's existing rows; a second tick with unchanged `updatedAt` does not fetch either session again (fetch count stays 0);
  - changed session: `updatedAt` moved -> only that session is fetched, its rows replaced, watermark updated;
  - batch: 15 candidates -> tick 1 processes 10 (oldest `refreshedAt` first), tick 2 the rest;
  - fetch error: state `error` set, `watermark_updated` unchanged, previous usage rows still present; next tick retries it;
  - truncated messages: state `status: 'truncated'`, watermark advanced, no retry while `updatedAt` unchanged;
  - coalescing: calling `tick()` twice without awaiting the first runs the port once;
  - no await inside a transaction: the fake port's fetch asserts `db.inTransaction === false`.
- [ ] **Step 2: Run it** - `npx vitest run server/test/metrics-usage-refresh.test.ts`; expect FAIL.
- [ ] **Step 3: Implement** the repository (prepared statements, one `db.transaction` in `writeSession`; one-line comment that there is no `day` index until the table nears ~100k rows) and the service (candidate selection per spec 6.3, sequential per-session fetch/aggregate/write, day = UTC `toISOString().slice(0,10)`, model '' when absent).
- [ ] **Step 4: Verify** - `npx vitest run server/test/metrics-usage-refresh.test.ts`; `npx tsc -p server/tsconfig.json --noEmit`.
- [ ] **Step 5: Commit** - `feat: incremental usage_daily refresh worker with per-session watermark`

---

### Task 5: Reporting metrics pooled across a project list (medium)

**Deliverable:** `metricsFor(projects: readonly string[]): MetricsReport` on the reporting service (repository `#metrics` refactored to a placeholder `IN` list), with its test; single-project behaviour unchanged.

**Acceptance criteria:**
1. `ReportStore` and `ReportingService` expose `metricsFor(projects: readonly string[])`.
2. `metricsFor(['B'])` equals the previous `scrums('B').metrics` exactly.
3. `metricsFor(['A','B'])` pools samples (sample = sum), sums commitment totals, computes `completion_rate` = completed/committed across both, and takes the pooled median of the union of intervals.
4. `metricsFor([])` returns zero samples, `sufficient: false` and null statistics (no error).
5. The SQL uses placeholders only (no interpolated project names); existing reporting and metrics tests pass.

**Verification:** `npx vitest run server/test/reporting-metrics-pooled.test.ts server/test/reporting.test.ts server/test/metrics.test.ts` passes; `npx tsc -p server/tsconfig.json --noEmit` clean.

**Dependencies:** none.

**Complexity:** medium.

**Escalation:** none.

**Files:**
- Modify: `server/src/modules/reporting/infrastructure/reporting-repository.ts` (`#metrics` takes `projects: readonly string[]`; each `rp.name = ?` predicate becomes `rp.name IN (?, ?, ...)`; `scrums(project)` calls it with `[project]`)
- Modify: `server/src/modules/reporting/application/ports.ts` (`ReportStore.metricsFor(projects: readonly string[]): MetricsReport`)
- Modify: `server/src/modules/reporting/application/reporting-service.ts` (public `metricsFor(projects: readonly string[]): MetricsReport`)
- Test: `server/test/reporting-metrics-pooled.test.ts`

**Interfaces:**
- Produces: `metricsFor(projects: readonly string[]): MetricsReport` on the reporting service.
- Consumes: existing `MetricsReport`/`DurationMetric` types.

- [ ] **Step 1: Write the failing test** - `reporting-metrics-pooled.test.ts`: seed two projects with tasks/approvals/sprints via existing test fixtures; assert `metricsFor(['B'])` equals the previous `scrums('B').metrics`; `metricsFor(['A','B'])` pools samples (sample = sum), commitment totals are summed (`committed`, `completed`, `carried`, `dropped`), `completion_rate` is completed/committed across both, and pooled median is the median of the union of intervals; `metricsFor([])` returns zero samples and nulls.
- [ ] **Step 2: Run it** - `npx vitest run server/test/reporting-metrics-pooled.test.ts`; expect FAIL.
- [ ] **Step 3: Implement** the list-based predicates (keep the single-project SQL results identical; never interpolate names into SQL - placeholders only).
- [ ] **Step 4: Verify** - `npx vitest run server/test/reporting-metrics-pooled.test.ts server/test/reporting.test.ts server/test/metrics.test.ts`; `npx tsc -p server/tsconfig.json --noEmit`.
- [ ] **Step 5: Commit** - `feat: reporting metrics pooled across registered projects`

---

### Task 6: Recent events repository (medium)

**Deliverable:** `MetricsEventsRepository.recentEvents` composing the recent-events feed from stored activity (`events`, `task_approvals`, `messages`) per spec 6.4, with its test.

**Acceptance criteria:**
1. Returns `RecentEventRow[]` newest first by ts then id desc, `limit` default 20 / max 50, each source capped at its 100 newest matching rows.
2. Project filter keeps only that project's task/blocker/approval rows and drops messages; `includeMessages` controls message rows (false drops them even without a filter); messages also drop when a project filter is set.
3. Includes the seven task/blocker event types (including `task.commented` -> `<actor> commented on "<title>"`), approved/rejected approvals (bypass excluded), and message previews (collapsed, cut at 100 chars with `...`).
4. A `task.moved` event whose task row was deleted is dropped under a project filter and shown with `#<taskId>` under All.
5. `id` is `<source>:<row id>`; titles are resolved with one lookup map per call (no query per row).

**Verification:** `npx vitest run server/test/metrics-recent-events.test.ts` passes; `npx tsc -p server/tsconfig.json --noEmit` clean.

**Dependencies:** Task 2 (event text helpers and `RecentEventRow`).

**Complexity:** medium.

**Escalation:** none.

**Files:**
- Create: `server/src/modules/metrics/infrastructure/events-repository.ts`
- Test: `server/test/metrics-recent-events.test.ts`

**Interfaces:**
- Produces: `MetricsEventsRepository(db)`: `recentEvents(input: { project: string | null; limit: number; includeMessages: boolean }): RecentEventRow[]`.
- Consumes: Task 2 `events.ts`; the existing tables `events`, `tasks`, `registered_projects`, `task_approvals`, `messages`.

- [ ] **Step 1: Write the failing test** - `metrics-recent-events.test.ts` (temp DB with migrations; seed rows directly):
  - project filter keeps only that project's task/blocker/approval rows and drops messages; no filter with `includeMessages: true` keeps messages too; `includeMessages: false` drops messages even without a filter;
  - merged order is newest first by ts, limited to 20; `limit=100` clamps to 50;
  - a `task.moved` event whose task row was deleted is dropped under a project filter and shown with `#<id>` title under All;
  - `task.commented` rows are included with `<actor> commented on "<title>"`;
  - bypass approvals are excluded; a message body with newlines/collapse is cut at 100 chars.
- [ ] **Step 2: Run it** - `npx vitest run server/test/metrics-recent-events.test.ts`; expect FAIL.
- [ ] **Step 3: Implement** prepared selects with `LIMIT 100` per source; resolve task titles/projects with one lookup map per call; merge and slice.
- [ ] **Step 4: Verify** - `npx vitest run server/test/metrics-recent-events.test.ts`; `npx tsc -p server/tsconfig.json --noEmit`.
- [ ] **Step 5: Commit** - `feat: recent-events reader for the Metrics panel`

---

### Task 7: `GET /api/metrics/overview` and `GET /api/metrics/recent-events` (human/boss-only) (complex)

**Deliverable:** `MetricsService`, the two human/boss-only metrics routes in `presentation/routes.ts`, their `app.ts` wiring, and the route/service tests.

**Acceptance criteria:**
1. Both routes use `callerHook` and are not added to any open-read list: in identity mode no credential -> 401; an agent token with `read` (e.g. qa-reviewer) -> 403 `not_allowed`; human and boss -> 200; open mode -> 200.
2. `overview` returns every `MetricsOverview` field of spec 6.5 and NO `events` key; `scope.range` echoes `since`/`until` (nulls when unset); `sessions.excluded_unmatched` counts unmatched fetched sessions; unmatched sessions are absent from every aggregate (never deleted).
3. Date window: sessions outside `since`/`until` by `updated_at` UTC day are absent from KPIs/table/bars; null `updated_at` sessions are present all-time and absent when bounded; `daily` rows outside the day bounds are absent; malformed dates or `since > until` -> 400.
4. `?project=<name>` scopes every panel; an unknown project -> 404; human/boss see all registered projects when unfiltered.
5. Error rate = `(failed + interrupted) / sessions-with-tokens`; spend sums only priced sessions; delivery health comes from `deliveryHealth(project ? [project] : allRegisteredNames)` and is not windowed.
6. Session read failure or absent usage port -> 503 `metrics_upstream_unavailable`; catalog failure with no cache -> 200 with `cost_usd: null`, `catalog_available: false`, spend `usd: null`; with a cached catalog -> rates used, and after TTL with failure `catalog_stale: true`; truncated session paging -> `sessions.truncated: true` with figures from what was read.
7. Recent-events route returns `{ events }` newest first, default 20, `limit` 1..50 (101 -> 400); `?project=` drops message rows.
8. `app.ts` starts the refresh worker only when the usage port exists and stops it on close.

**Verification:** `npx vitest run server/test/metrics-overview.test.ts server/test/app-wiring.test.ts server/test/projects-routes.test.ts` passes; `npx tsc -p server/tsconfig.json --noEmit` clean.

**Dependencies:** Tasks 1, 2, 3, 4, 5, 6.

**Complexity:** complex (cross-module composition and authorization rules).

**Escalation:** needs a senior when the human/boss-only check or the date-window rules must diverge from spec 6.5, or when the endpoint changes another module's payload.

**Files:**
- Create: `server/src/modules/metrics/application/metrics-service.ts`, `server/src/modules/metrics/presentation/routes.ts`
- Modify: `server/src/app.ts` (construct usage port/refresh service/metrics service, register both routes, stop the refresh timer on close; `BuildAppOptions` gains test-only optional `usage?: OpenCodeUsagePort`)
- Test: `server/test/metrics-overview.test.ts`

**Interfaces:**
- Produces: `MetricsService({ usage: OpenCodeUsagePort | null, resolveAgent: (sessionId: string) => string | null, roles: () => Record<string, readonly Capability[]>, listProjects: () => Promise<readonly { id: number; name: string; path: string }[]>, deliveryHealth: (projects: readonly string[]) => MetricsReport, usageRepo: UsageRepository, events: MetricsEventsRepository, now?: () => Date, catalogTtlMs?: number (3_600_000) }): { overview(caller, query: { project?: string; since?: string; until?: string }): Promise<MetricsOverview>; recentEvents(caller, query: { project?: string; limit?: number }): Promise<{ events: RecentEventRow[] }> }`; route schemas: overview `{ project?: non-empty, since?: /^\d{4}-\d{2}-\d{2}$/, until?: same }` with `since <= until` refine; recent-events `{ project?: non-empty, limit?: int 1..50 }`; invalid input -> 400.
- Access on BOTH methods: `requireCapability(caller, roles(), 'read')`, then human/boss only - `caller.kind === 'human' || caller.kind === 'boss'` else `AppError(403, 'not_allowed', 'usage metrics are human- or boss-only')`; no membership filter; unknown `project` -> `404 project_not_found`.
- `recentEvents` calls `events.recentEvents({ project: query.project ?? null, limit: query.limit ?? 20, includeMessages: caller.kind !== 'agent' })`.
- Consumes: Tasks 1-6 (`createUsagePort` types, domain helpers, `UsageRefreshService`/`UsageRepository`, `metricsFor`, `MetricsEventsRepository`), `createSessionResolver` and `registry.loadSync()` from `app.ts`, `reportingService.metricsFor`.

- [ ] **Step 1: Write the failing test** - `metrics-overview.test.ts` (build the app through `buildApp` with a fake `usage` port or inject a fake port into the service; register projects with `registerProject`; identity-mode tokens as in existing route tests):
  - access: no credential in identity mode -> 401 on both routes; agent token (even a role with `read`, e.g. qa-reviewer) -> 403 `not_allowed` on both routes; human and boss -> 200; open-mode config (no auth files) -> 200 for the local caller;
  - payload shape: every top-level key of spec 6.5 present and NO `events` key; a fixture session set with 2 projects, 1 unmatched `F:\old` directory, 1 no-model session, 1 interrupted session with usage, 1 session without tokens -> `sessions.excluded_unmatched: 1`, `error_rate` = (failed+interrupted)/sessions-with-tokens, spend sums only priced sessions, `by_project` excludes the unmatched session, table newest first with `agent_name` = registered name (`boss` for the boss session, registry name by session id) and `agent_profile` = agent file, unpriced session `cost_usd: null`;
  - date window: sessions outside `since`/`until` (by `updated_at` UTC day) are absent from KPIs/table/bars; a null `updated_at` session is present all-time and absent with a bound; `daily` rows outside the day bounds are excluded; `scope.range` echoes the bounds; `since`/`until` malformed or `since > until` -> 400;
  - `?project=<name>` scopes KPIs/table/bars/daily; an unknown project -> 404; a different project's data absent when filtered; unfiltered shows both projects;
  - session read throws -> 503 `metrics_upstream_unavailable`; model catalog throws (no cache) -> 200, all `cost_usd: null`, `catalog_available: false`, spend `usd: null`; catalog throws after a prior success within TTL -> cached rates used; after TTL with failure -> previous catalog rates still used with `catalog_stale: true`;
  - truncated session paging (`truncated: true` from port) -> `sessions.truncated: true` and figures computed from what was read;
  - recent-events route: returns `{ events }` newest first, default 20, `limit=100` -> 400; `?project=` drops message rows; human gets message rows in All; agent 403 as above.
- [ ] **Step 2: Run it** - `npx vitest run server/test/metrics-overview.test.ts`; expect FAIL.
- [ ] **Step 3: Implement** the service (one `listAllSessions()` per overview request; catalog cache holds a rates map keyed by model id; assembly calls the domain helpers), the two routes, and the `app.ts` wiring (usage port from `opencode.usage`; refresh worker `start()` only when the port exists; `stop()` in `onClose`; routes registered with the same `principals/sessions/authToken/agentAccess` and `roles: () => taskStore.roles()`).
- [ ] **Step 4: Verify** - `npx vitest run server/test/metrics-overview.test.ts server/test/app-wiring.test.ts server/test/projects-routes.test.ts`; `npx tsc -p server/tsconfig.json --noEmit`.
- [ ] **Step 5: Commit** - `feat: human/boss-only metrics overview and recent-events routes with catalog pricing`

---

### Task 8: Web metrics client (simple)

**Deliverable:** `web/src/lib/metrics.ts` with the payload types and the two fetchers (`fetchMetricsOverview`, `fetchRecentEvents`), with its test.

**Acceptance criteria:**
1. `fetchMetricsOverview({ project, since, until })` calls `/api/metrics/overview` including only non-empty params; `fetchRecentEvents({ project, limit })` calls `/api/metrics/recent-events`, `limit` included only when a number.
2. Both use `requestJson` + `withReconnect` + `writeHeaders()` from `web/src/lib/api.ts`; an error envelope becomes `ApiError` with code/message (e.g. 403 `not_allowed`).
3. Exported types mirror spec 6.5 (`MetricsOverview`, `DurationMetric`, row types) and `RecentEventRow`; no `events` field on `MetricsOverview`.
4. Existing `web/test/api-client.test.ts` still passes.

**Verification:** `npx vitest run web/test/metrics-client.test.ts web/test/api-client.test.ts` passes; `npx tsc -p web/tsconfig.json --noEmit` clean.

**Dependencies:** Task 7 (endpoint query contract).

**Complexity:** simple.

**Escalation:** none.

**Files:**
- Create: `web/src/lib/metrics.ts`
- Test: `web/test/metrics-client.test.ts`

**Interfaces:**
- Produces: `fetchMetricsOverview`, `fetchRecentEvents`, and types `MetricsOverview`, `RecentEventRow`, `DurationMetric` and row types.
- Consumes: `requestJson`, `withReconnect`, `writeHeaders` from `web/src/lib/api.ts`.

- [ ] **Step 1: Write the failing test** - `metrics-client.test.ts` (fetch stub as in `web/test/api-client.test.ts`): overview URL with project + since + until; overview URL with no params for all-time All projects; recent-events URL with `limit`; error envelope -> `ApiError` with code/message (e.g. 403 `not_allowed`); no `Authorization` header added when no token is stored, `writeHeaders()` result forwarded.
- [ ] **Step 2: Run it** - `npx vitest run web/test/metrics-client.test.ts`; expect FAIL.
- [ ] **Step 3: Implement** `web/src/lib/metrics.ts`.
- [ ] **Step 4: Verify** - `npx vitest run web/test/metrics-client.test.ts web/test/api-client.test.ts`; `npx tsc -p web/tsconfig.json --noEmit`.
- [ ] **Step 5: Commit** - `feat: web metrics client and payload types`

---

### Task 9: Metrics view, rail entry, recent-events SSE panel, mockup commit (responsive at three viewports) (complex)

**Deliverable:** `MetricsView` + SVG charts + formatters, the Metrics rail entry wired first and the Metrics render branch in `App` (default landing stays Chat, no sidebar for Metrics), the recent-events panel with SSE refresh, and the mockup committed as reference; verified at three viewports.

**Acceptance criteria:**
1. Rail lists `Metrics` first (before `Chat room`); clicking it shows the view; a fresh render defaults to Chat; with Metrics active the app sidebar content is not rendered and the crumb is `Metrics`.
2. Panels render in spec 4.3 order; KPI values/hints follow spec 4.4/4.5 including `-` with `insufficient sample: N of <min_sample> ...` when `sufficient` is false, error rate `5.6%` (`1 failed - 1 interrupted of 36 sessions`) for 1 failed + 1 interrupted of 36, spend hint `list-price estimate - 73 of 98 sessions priced`, and `model catalog unavailable - cost not shown` when the catalog is down.
3. Charts are inline SVG with `role="img"` + aria-label; donut legend shows percentages; the daily chart wrapper scrolls horizontally and spans from earliest payload day to today by default.
4. Table: 10 rows per page, `Showing 1-10 of N sessions`, Next advances, search narrows and resets to page 1, unpriced cost `-`, `< $0.01` row shows `<$0.01`, compact formats 15.8M/1.38M/104,524; no rendered text matches `/v1|v2|delta|\+12\.4%/i`.
5. Filter bar: project select re-fetches with `project=`; From/To date inputs re-fetch with `since=`/`until=`; clearing both omits them; Refresh re-fetches overview and recent events; Refresh is disabled while pending.
6. Recent events: rows render newest first with chips `task`, `blocker`, `approve`, `msg`; an SSE `task.moved` frame triggers a second recent-events fetch, a non-feed frame does not; unmount closes the EventSource; target 20 rows rendered when 25 arrive; an events-read failure shows `Events unavailable` while KPIs still render.
7. States: 403 first load shows the API message with Retry; 503 shows `OpenCode server could not be read`; a later error keeps the previous snapshot; empty payload shows the empty texts and `Showing 0-0 of 0 sessions`.
8. `web/public/mockups/metrics-module.html` is committed as reference in this task's commit.
9. Browser check passes (spec 7.5) at 390x844, 768x1024, 1366x900: `document.documentElement.scrollWidth <= window.innerWidth` on the Metrics view, table scrolls inside its panel on mobile, filter bar wraps with all controls reachable, no overlapping controls; the 403 view is recorded with an agent identity.

**Verification:** `npx vitest run web/test/rail-metrics.test.tsx web/test/metrics-view.test.tsx` then `npx vitest run web` pass; `npx tsc -p web/tsconfig.json --noEmit` clean; `npm run build -w web` succeeds; the spec 7.5 browser check at the three viewports passes and is recorded in the task comment.

**Dependencies:** Task 8 (fetchers and types); Task 7 (endpoint contract).

**Complexity:** complex (large UI surface plus live SSE panel and three-viewport layout).

**Escalation:** needs a senior when the module must change shared shell/sidebar behaviour other modules rely on, or when the SSE subscription would need a server stream change.

**Files:**
- Create: `web/src/components/MetricsView.tsx`, `web/src/components/metrics-charts.tsx`
- Modify: `web/src/components/Rail.tsx` (`Module` union, `MODULES` with metrics first, icon), `web/src/App.tsx` (metrics branch, no sidebar while metrics is active, crumb `Metrics`, ContentBar trigger prop), `web/src/components/ContentBar.tsx` (optional `showTrigger?: boolean` default true)
- Commit (already on disk, untracked): `web/public/mockups/metrics-module.html`
- Test: `web/test/metrics-view.test.tsx`, `web/test/rail-metrics.test.tsx`

**Interfaces:**
- Produces: `MetricsView()` (no props); formatters `formatCompactTokens`, `formatDuration`, `formatCost`, `formatPercent` exported from `metrics-charts.tsx`; chart components `ProjectBars`, `ModelDonut`, `DailySpendChart`.
- Consumes: `fetchMetricsOverview`, `fetchRecentEvents`, payload types (Task 8); `web/test/fake-event-source.ts` for the SSE test.

- [ ] **Step 1: Write the failing tests** covering acceptance criteria 1-7 (assertions as named above; fixture payload + fake fetch + fake EventSource).
- [ ] **Step 2: Run them** - `npx vitest run web/test/rail-metrics.test.tsx web/test/metrics-view.test.tsx`; expect FAIL.
- [ ] **Step 3: Implement** the view (layout order spec 4.3; responsive grid classes spec 7.3: KPI rows `grid-cols-1 md:grid-cols-2 lg:grid-cols-4`; panel rows `grid grid-cols-1 lg:grid-cols-[1.4fr_1fr]`; filter bar wraps; table wrapper `overflow-x-auto` with a min-width table; daily chart horizontal scroll wrapper), the SVG charts and formatters, the EventSource subscription with ~500 ms debounce and cleanup, Rail/App/ContentBar changes, and commit the mockup as reference.
- [ ] **Step 4: Verify** - the full `Verification` block above (tests, typecheck, build, three-viewport browser check).
- [ ] **Step 5: Commit** - `feat: Metrics module view, charts, rail entry, SSE events panel and responsive layout`

---

### Task 10: Responsive shell, dialogs and floating launcher (medium)

**Deliverable:** the shell surfaces (Rail, ContentBar, Settings Tags/Roles dialog, Connection dialog, Add project dialog, floating chat launcher button and panel) fixed for all three viewports per spec 7.2, with their audit record and tests.

**Acceptance criteria:**
1. The three-viewport audit of spec 7.4 items 1, 5 and 6 is recorded in the task comment with pass/fail per surface and each fix named.
2. For every audited surface at 390x844, 768x1024 and 1366x900: `document.documentElement.scrollWidth <= window.innerWidth`; no clipped, overlapping or off-screen controls; dialogs fit with internal scroll; launcher panel viewport-bounded; touch controls not shrunk; no hover-only action.
3. Any discovered defect has a test asserting the changed class/behaviour; all existing web tests pass.
4. No redesign: the existing look, labels and behaviour are preserved at desktop 1366x900.

**Verification:** `npx vitest run web` passes; `npx tsc -p web/tsconfig.json --noEmit` clean; `npm run build -w web` succeeds; the spec 7.5 browser check passes at the three viewports and is recorded in the task comment.

**Dependencies:** Task 9 (Metrics rail entry and ContentBar trigger prop).

**Complexity:** medium.

**Escalation:** none.

**Files:**
- Modify: `web/src/App.tsx`, `web/src/components/Rail.tsx`, `web/src/components/ContentBar.tsx`, `web/src/components/SettingsDialog.tsx`, `web/src/components/AddProjectDialog.tsx`, `web/src/components/FloatingChatLauncher.tsx` (fix what the audit finds)
- Test: `web/test/shell-responsive.test.tsx` (class/behaviour assertions only: no layout maths in jsdom)

**Interfaces:**
- Consumes: Task 9 shell changes.
- Produces: shell surfaces passing spec 7.2 at the three viewports.

- [ ] **Step 1: Audit first.** Run the dashboard (built export at `/ui/` or `npm run dev -w web`) at the three viewports; for each surface run the spec 7.5 check and list every failure (overflow, clipped/overlapping control, dialog taller/wider than the viewport, unreachable action).
- [ ] **Step 2: Write a failing test** for any discovered behaviour (for example: breadcrumb text truncates/wraps with a class assertion; dialog content has `max-h-` and `overflow-y-auto`; the launcher panel width class is viewport-bounded).
- [ ] **Step 3: Fix** the listed failures in the six files; keep existing tests passing.
- [ ] **Step 4: Verify** - the full `Verification` block above.
- [ ] **Step 5: Commit** - `fix: shell, dialogs and floating launcher work at mobile and tablet widths`

---

### Task 11: Responsive Chat module (medium)

**Deliverable:** the Chat surfaces (ChatFeed, Composer, MessageBubble, chat nav in the mobile sheet, typing line) fixed for all three viewports per spec 7.2, with their audit record and tests.

**Acceptance criteria:**
1. The three-viewport audit of spec 7.4 item 2 is recorded in the task comment with pass/fail per surface and each fix named (Boss and project conversations, chat nav opened via the ContentBar trigger on mobile, a long unbroken string in the composer).
2. For every Chat surface at 390x844, 768x1024 and 1366x900: no horizontal page scroll; no clipped/overlapping controls; long strings wrap inside the bubble without widening the feed; the composer and its actions stay reachable.
3. Any discovered defect has a test asserting the changed class/behaviour; all existing chat tests pass; desktop 1366x900 behaviour is unchanged.

**Verification:** `npx vitest run web` passes; `npx tsc -p web/tsconfig.json --noEmit` clean; `npm run build -w web` succeeds; the spec 7.5 browser check passes at the three viewports and is recorded in the task comment.

**Dependencies:** Task 10 (responsive shell).

**Complexity:** medium.

**Escalation:** none.

**Files:**
- Modify: `web/src/components/ChatFeed.tsx`, `web/src/components/Composer.tsx`, `web/src/components/MessageBubble.tsx`, `web/src/components/Sidebar.tsx`, `web/src/components/TypingIndicator.tsx` (fix what the audit finds)
- Test: `web/test/chat-responsive.test.tsx`

**Interfaces:**
- Consumes: Task 10 shell.
- Produces: Chat passing spec 7.2 at the three viewports.

- [ ] **Step 1: Audit** Chat at the three viewports per spec 7.5.
- [ ] **Step 2: Write the failing test(s)** for discovered defects.
- [ ] **Step 3: Fix** them in the listed files.
- [ ] **Step 4: Verify** - the full `Verification` block above.
- [ ] **Step 5: Commit** - `fix: Chat module works at mobile and tablet widths`

---

### Task 12: Responsive Projects views - Flowboard, view tabs, ALL portfolio (medium)

**Deliverable:** the Flowboard, project view tabs and ALL portfolio surfaces fixed for all three viewports per spec 7.2, with their audit record and tests.

**Acceptance criteria:**
1. The three-viewport audit of spec 7.4 item 3 (FlowBoard, ProjectDetail tabs, AllPortfolioView, ProjectsSidebar) is recorded in the task comment with pass/fail per surface and each fix named.
2. For every surface at 390x844, 768x1024 and 1366x900: no horizontal page scroll (the Flowboard lanes scroll inside the board; its search/filter row wraps); the view tab row is reachable on mobile and tablet; portfolio cards collapse per spec; no clipped/overlapping controls; long titles wrap or truncate.
3. Any discovered defect has a test asserting the changed class/behaviour; all existing tests pass; desktop 1366x900 behaviour is unchanged.

**Verification:** `npx vitest run web` passes; `npx tsc -p web/tsconfig.json --noEmit` clean; `npm run build -w web` succeeds; the spec 7.5 browser check passes at the three viewports and is recorded in the task comment.

**Dependencies:** Task 10 (responsive shell).

**Complexity:** medium.

**Escalation:** none.

**Files:**
- Modify: `web/src/components/FlowBoard.tsx`, `web/src/components/ProjectDetail.tsx`, `web/src/components/AllPortfolioView.tsx`, `web/src/components/ProjectsSidebar.tsx` (fix what the audit finds)
- Test: `web/test/projects-views-responsive.test.tsx`

**Interfaces:**
- Consumes: Task 10 shell.
- Produces: Flowboard, view tabs and ALL portfolio passing spec 7.2 at the three viewports.

- [ ] **Step 1: Audit** those surfaces at the three viewports per spec 7.5, including the FlowBoard lane scroll, the view tab row, and the 210px board search/filter row wrap.
- [ ] **Step 2: Write the failing test(s)** for discovered defects.
- [ ] **Step 3: Fix** them.
- [ ] **Step 4: Verify** - the full `Verification` block above.
- [ ] **Step 5: Commit** - `fix: Flowboard, project tabs and ALL portfolio work at mobile and tablet widths`

---

### Task 13: Responsive Projects panels - Backlog, Sprints, Review, Approvals, Coordination, Reports (medium)

**Deliverable:** the six project panels (BacklogPanel, SprintPanel, SprintReviewPanel, ApprovalPanel, CoordinationPanel, ReportsPanel) fixed for all three viewports per spec 7.2, with their audit record and tests.

**Acceptance criteria:**
1. The three-viewport audit of spec 7.4 item 3 (the six panels for one project) is recorded in the task comment with pass/fail per panel and each fix named.
2. For every panel at 390x844, 768x1024 and 1366x900: no horizontal page scroll (wide tables/lists scroll inside their panel); long item/sprint titles wrap or truncate; the 150px sprint select and wide metadata rows stay reachable and do not overlap; no clipped or off-screen controls.
3. Any discovered defect has a test asserting the changed class/behaviour; all existing tests pass; desktop 1366x900 behaviour is unchanged.

**Verification:** `npx vitest run web` passes; `npx tsc -p web/tsconfig.json --noEmit` clean; `npm run build -w web` succeeds; the spec 7.5 browser check passes at the three viewports and is recorded in the task comment.

**Dependencies:** Task 10 (responsive shell).

**Complexity:** medium.

**Escalation:** none.

**Files:**
- Modify: `web/src/components/BacklogPanel.tsx`, `web/src/components/SprintPanel.tsx`, `web/src/components/SprintReviewPanel.tsx`, `web/src/components/ApprovalPanel.tsx`, `web/src/components/CoordinationPanel.tsx`, `web/src/components/ReportsPanel.tsx` (fix what the audit finds)
- Test: `web/test/projects-panels-responsive.test.tsx`

**Interfaces:**
- Consumes: Task 10 shell.
- Produces: the six project panels passing spec 7.2 at the three viewports.

- [ ] **Step 1: Audit** each panel for one project at the three viewports per spec 7.5 (long item/sprint titles, the 150px sprint select, wide metadata rows, report tables/lists).
- [ ] **Step 2: Write the failing test(s)** for discovered defects.
- [ ] **Step 3: Fix** them.
- [ ] **Step 4: Verify** - the full `Verification` block above.
- [ ] **Step 5: Commit** - `fix: project panels work at mobile and tablet widths`

---

## QA and deploy handoff

- QA re-runs each task's verification commands on the accepted branch, then the spec 7.5 browser check at 390x844, 768x1024 and 1366x900 for every surface in spec 7.4 (record pass/fail per viewport and surface in the verdict), and checks migration 0024 parity (files vs applied rows) plus `PRAGMA foreign_key_check` and `PRAGMA integrity_check`.
- Deploy is its own work item (SCRUM-OPERATIONS s11), never a task linked to the item it deploys. On the deployed build: the restart applies migration 0024 additively (no clearing); then verify `/api/health` and `/api/ready`, migration parity, one `GET /api/metrics/overview` as the human with real data, the two metrics routes refuse an agent token with 403 `not_allowed`, and the first refresh ticks (full-past backfill) do not raise event-loop lag above the pre-deploy baseline on the same host: over the refresh period every logged OPS-06 lag line has p50 <= 20 ms and p99 <= 100 ms, no 60s window maximum exceeds 3000 ms (same-host baselines observed: p50 16 ms, p99 21-38 ms; no-worker max 2871 ms; pre-deploy server max 11660 ms), and the lag-line rate is at most 1.0 per minute (observed 0.388/min with no metrics worker, 0.386/min on the deployed build). An isolated >500 ms interval maximum with p50/p99 at baseline is host noise and passes; any refresh-attributable >=500 ms block reopens OPS-06.

## Self-review notes

- Spec coverage: findings 1 (Task 1), 2 (Tasks 1/2/7), 3 (Tasks 3/4), 4 (Tasks 6/7/9), 5 (Tasks 2/7/9), 6 (Tasks 2/7), 7 (Tasks 2/7), 8 (Task 9, default stays Chat), 9 (resolved by boss ruling and s12 correction at `8ebcaba`; spec section 10), 10 (Tasks 9-13), 11 (Task 9, no dependency), 12 (Task 9, mockup committed). Boss rulings: 1 in Task 9 and Global Constraints; 2 in Tasks 3/4/7 (additive tables, full-past backfill, since/until filter, match-not-delete); 3 in Tasks 2/6/7/9 (error-rate formula, events feed + SSE refresh); 4 in Task 7 (human/boss-only routes, no open-read list); 5 in spec section 10. Requirements 4.1-4.10 map to Tasks 7-9; 5.x to Task 2/7; 6.x to Tasks 1-8; 7.x to Tasks 9-13.
- Type names used across tasks: `OpenCodeUsagePort`, `OpenCodeUsageSession`, `OpenCodeTokenCounts`, `OpenCodeModelRates`, `OpenCodeMessageUsage` (Task 1) are the exact ones consumed by Tasks 2, 4, 7; `MetricsOverview` and `RecentEventRow` (Task 2) are the shapes Task 8 mirrors and Task 7 returns; `UsageSessionStateRow`/`UsageDailyRow` (Task 4) are the repository types used by Task 7; `fetchMetricsOverview` / `fetchRecentEvents` (Task 8) are what Task 9 calls.
- Format check: every task heading carries its complexity label in parentheses; every task has Deliverable, Acceptance criteria, Verification, Dependencies, Complexity and Escalation blocks; the task dependency map wires all 13 tasks explicitly.
