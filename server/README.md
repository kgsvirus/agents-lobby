# @agents-lobby/server

The lobby backend: a modular Fastify + TypeScript monolith serving the work
board, chat, the agents/projects registry, coordination, reporting, metrics
and the dashboard export. Current for the v1.10.0 code (2026-12-19). Older
migration and bridge detail was deleted at the v1.3.0 cutover; the history
lives in `docs/migration/`. Config map: `docs/tech-stack.md`. Human overview
and setup: `README.md`. Work API contract: `BOARD.md` (also served at
`GET /board.md`).

## Run

```sh
npm install            # from repo root (npm workspaces)
npm run dev -w server  # http://127.0.0.1:3005
npm run build -w server
npm test -w server
```

## Layout

```
src/
  modules/<name>/{domain,application,infrastructure,presentation}
      chat  agents  projects  tasks  planning  verdicts  approvals
      coordination  reporting  metrics
  infrastructure/{database/{schema.ts,migrations/,client.ts},events/,config/,
      registry/,lock/,diagnostics/}
  integrations/opencode/{index,client,events,sessions,usage,prompts}.ts
  supervisor/  backup/  shared/{types,schemas,errors}
  api/  (thin transport only: health, events, board, ui and coordination read
        routes; caller/session/auth middleware; the shared error plugin)
  app.ts  server.ts
test/     vitest suites
```

The `api/` folder is transport plumbing, not a domain layer: domain rules live
in `modules/<name>/domain`, application logic in `application/`, persistence in
`infrastructure/`, and OpenCode wire knowledge only in `integrations/opencode`.
The settings routes (`/api/settings/**`, human only) are served from
`modules/tasks/presentation/routes.ts` next to the capability matrix they guard.

## Config

Environment variables, all optional (full table in
`src/infrastructure/config/index.ts`):

| Variable | Default | Meaning |
| --- | --- | --- |
| `LOBBY_HOST` | `127.0.0.1` | Bind address (local trusted environment). |
| `LOBBY_PORT` | `3005` | Listen port; the one port the whole project uses. |
| `LOBBY_BODY_LIMIT` | `1048576` | Max request body bytes (1 MB). |
| `LOBBY_DB_PATH` | `.data/dev.db` | SQLite file (gitignored, auto-created). Relative to cwd. |
| `LOBBY_OPENCODE_TIMEOUT_MS` | `30000` | Upstream OpenCode timeout. |
| `LOBBY_OPENCODE_SERVER_URL` | none | Fallback OpenCode URL; discovery (`opencode service status`) stays inside the adapter. |
| `LOBBY_OPENCODE_DB_PATH` | `~/.local/share/opencode/opencode.db` | Read-only path to OpenCode's SQLite database, used by coordination session-row correlation. |
| `LOBBY_REGISTRY_PATH` | `config/agents.json` | Registry file, re-read per request. Absent file = empty registry; a present-but-malformed file fails that request. |
| `LOBBY_PEER_ALLOWLIST_PATH` | `config/peer-to-peer-allowlist.json` | Role -> roles policy for peer sends. |
| `LOBBY_PROJECTS_DIR` | `./projects` | Projects workspace listed by `/api/local-projects`. |
| `LOBBY_UI_DIR` | `../web/out` next to the server package | Static dashboard export served at `/ui`. |
| `LOBBY_ROOT` | parent of the server package | Lobby repository root (seeded as the first project). |
| `LOBBY_LOCK_FORCE` | unset | Read by `infrastructure/lock`: `1` takes over a lock held by a dead pid; never use it while a lobby is running. |
| `LOBBY_BACKUP_DIR` / `LOBBY_BACKUP_KEEP` | `.data/backups` / `7` | Read by `backup/`: the verified-backup folder and retention count. |

**Auth:** optional shared bearer token read ONLY from the gitignored file
`.data/server.auth.json` (`{ "authToken": "..." }`). Absent file = open local
access; a present-but-empty or malformed file is a startup error (fail loud).
With identities configured instead (`.data/peer-auth.json`; the browser session
cookie minted by `POST /api/connect` wins) the guarded routes accept a peer
token or that cookie. Guarded routes: `/send`, `/prompt`, `/api/tasks*`
(including reads), `/api/projects*`, `/api/settings/**`, the coordination work
calls (deliver, handoff, blockers, escalation) and the human/boss-only metrics
routes. Open reads: `/api/events`, `/api/messages`, `/api/agents`,
`/api/local-projects`, `/board.md`, `/api/health`, `/api/ready`,
`/api/auth-mode`.

## API pointers

- **Work API:** `BOARD.md` - tasks, dependencies, claims, moves, verdicts,
  approvals, backlog, sprints, reviews, coordination, tags and the error table.
  It is the contract; this file does not restate it.
- **Chat/agents/events:** `GET /api/messages`, `GET /api/last-activity`,
  `POST /send`, `POST /prompt`, `POST /webhook` (legacy capture path),
  `GET /api/agents` (unscoped roster) and `GET /api/events` (SSE with
  `Last-Event-ID` catch-up and a 25 s heartbeat).
- **Metrics (human/boss only; an agent gets 403 `not_allowed`):**
  `GET /api/metrics/overview`, `GET /api/metrics/recent-events`.
- **Reporting:** `GET /api/reporting/scrums?project=`, `GET
  /api/reporting/portfolio` (membership-scoped).
- All errors use the shared envelope `{ error: { code, message, details? } }`.

## Modules

- `chat` - capture policy (boss-only inbox, one row per turn), `/send` fan-out,
  atomic ingest with the event bus.
- `agents` - agents.json mirror (the file stays the source of truth).
- `projects` - the registered-projects registry and local folder listing.
- `tasks` - the work board: tasks, dependencies, claims, moves, settings.
- `planning` - backlog items, sprints, reviews and retrospectives.
- `verdicts` + `approvals` - the acceptance gate (D47): per-criterion verdicts;
  approvals by human/boss citing the pass verdict for the current pair.
- `coordination` - ACM deliveries, handoffs, blockers, portfolio and history.
- `reporting` - read-only scrum reports and pooled historical metrics.
- `metrics` - the usage/spend overview and recent-events reads plus the
  `usage_daily` refresh worker.
- `supervisor/`, `backup/` - process supervision and verified backups.
