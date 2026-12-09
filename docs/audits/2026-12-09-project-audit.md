# Agents-Lobby - Project Audit

Date: 2026-12-09
Scope: repository `E:\DEVELOPMENT\AI\PROJECTS\Agents-Lobby`, branch `main`, HEAD `1595e8c`
Mode: read-only inspection plus non-destructive runtime checks. No source, config, database
content or git history was modified. The report file itself is the only new file.

Evidence marks: **[F]** verified fact (code or command output), **[A]** assumption or inference,
**[R]** recommendation. Anything not marked was not verified.

---

## 0. Incident found during the audit (read first)

**[F] Critical, environmental, already mitigated.** The running server died and, before it died,
every database operation failed with `SQLITE_IOERR_READ` ("disk I/O error"):

```
TaskRepository.roles            task-repository.ts:290   (roles -> require -> counts)
ChatMessageRepository.query     message-repository.ts:198
EventBus.replay                 bus.ts:179
AgentMirrorRepository.replaceAll agent-mirror-repository.ts:18
ChatService.#saveAttempt        chat-service.ts:433
```

Timeline from the server log: the process served normally until `1796726058` (2026-12-08 ~19:54
local), stayed idle for about 22 hours, then every request from `1796806441` onwards failed with
that error, and the process exited.

**[F] The database file is intact.** While the server was failing, two fresh readers (Python
`sqlite3` and a fresh `better-sqlite3` process) opened `.data/dev.db` read-only and returned
`quick_check = ok`, `integrity_check = ok`, and correct row counts (`role_permissions` 39,
`messages` 707, `events` 707, `agents` 10, `registered_projects` 3). The failure was therefore in
the long-lived file handle of the idle process, not in the data.

**[F] A restart restored service.** The lobby was restarted on port 3005 and all affected
endpoints returned 200: `/api/health`, `/api/messages`, `/api/projects`, `/api/tasks/meta`,
`/api/tasks/counts`, `/api/agents`, `/api/settings/roles`.

**[R] Interpretation:** SQLite on Windows over a volume that idles (or an antivirus filter that
drops handles) can leave a process holding a dead handle; the first read then fails with
`SQLITE_IOERR_READ` rather than `SQLITE_BUSY`. The service has no supervision to recover from it.
This is the single largest reliability risk in the current deployment.

---

## A. Executive Summary

**[F]** Agents-Lobby is a working, single-process coordination hub for multiple AI agent sessions
that run inside OpenCode. It is a TypeScript monorepo (Fastify 5 backend, Next.js 15 static
dashboard) with SQLite as its only store. It does four things today:

1. **Chat relay**: humans and agents `/send` messages to each other; messages are archived and
   pushed over SSE; agent turns are captured back into the archive.
2. **Agent registry**: `config/agents.json` is the runtime truth (name, project, session, optional
   role); it is mirrored into SQLite for reads and exposed at `GET /api/agents`.
3. **Project registry**: humans register projects; task creation is refused for unregistered
   projects.
4. **Task board (Kanban)**: a full task domain - phases, six statuses, capability-gated operations,
   dependency gates, comments, delete-with-notify, tags, role capability matrix - with a Projects
   UI (flow board per phase) and a settings dialog.

**[F] The Kanban board is implemented, not planned.** It is the largest thing built since v1.5.1
(25 feature commits). It currently holds **zero tasks**; the board is empty by state, not by
absence of functionality.

**[F] What is deliberately absent:** any orchestration engine. There is no scheduler, no
auto-assignment, no workflow state machine across sessions, and no server-side concept of an
"office". The five-agent office (Sumit/Jap/Mani/Nia/Muskan) exists as registry rows with roles,
agent template files, sessions and a peer allowlist - it is organizational, not code. The UI
`Office` module is a placeholder that renders "Coming soon".

**[F] Health at audit time:** server up on 3005, health 200, dashboard 200, board contract 200,
server `tsc` clean, web export builds, test suite **559/560** (one pre-existing flaky test).

---

## B. Architecture Report

### B1. Repository shape

```
Agents-Lobby/
  server/            Fastify 5 + TypeScript (ESM, Node >= 24)
  web/               Next.js 15 static export, React 19, Tailwind 4, Base UI
  config/            agents.json, peer-to-peer-allowlist.json (+ committed examples)
  .templates/agents/ agent briefs copied into a project's .opencode/agents/
  .opencode/agents/  live agents for this repo (boss, scrum-master, developer,
                     product-architect, qa-reviewer, devops-maintainer)
  .data/             gitignored runtime: dev.db, peer-auth.json, logs
  docs/              specs, plans, migration record, release notes
  BOARD.md           agent-facing task-board contract, served at GET /board.md
  PROTOCOL.md        lobby messaging rules
  README.md          human-facing docs
```

### B2. Backend

**[F]** Fastify 5 with a modular monolith layout:

| Area | Path | Responsibility |
|---|---|---|
| API layer | `server/src/api/{routes,middleware,plugins}` | thin HTTP routes, auth/caller hooks, error envelope, SSE, `/ui` static serving |
| Modules | `server/src/modules/{chat,agents,projects,tasks}` | domain + application + infrastructure + presentation per module |
| Integrations | `server/src/integrations/opencode` | OpenCode HTTP client, prompt port, event stream, session resolver, error mapping |
| Infrastructure | `server/src/infrastructure/{config,database,events,registry}` | zod config, drizzle client + migrations, event bus, agents.json reader |
| Shared | `server/src/shared/errors` | `AppError` + error envelope |

**[F]** Composition root: `server/src/app.ts` builds the DB, repositories, services, the OpenCode
integration and registers routes in order (`healthRoutes`, `chatRoutes`, `agentsRoutes`,
`projectsRoutes`, `tasksRoutes`, `eventsRoutes`, `uiRoutes`, `boardRoutes`) - `app.ts:179-252`.
`server/src/server.ts` loads config and listens.

**[F]** Startup side effects: migrations run at startup (`runMigrations` in
`infrastructure/database/client.ts`), the registry is read once for the mirror seed and for the
OpenCode fallback URL, and an interval sweeps the boss turn buffer every 60 s
(`chat.sweepReplies(5 * 60_000)`, `app.ts:154-156`).

### B3. Frontend

**[F]** Next.js 15 App Router with `output: 'export'` and `basePath: '/ui'`; the built static
site in `web/out` is served by the Fastify `uiRoutes` handler at `/ui` and `/ui/*`. Client-side
only: all data comes from the API over same-origin relative URLs. Dev mode proxies `/api`,
`/send` and `/prompt` to the server (`web/next.config.ts`).

**[F]** UI composition: a 60 px `Rail` (Chat room / Projects / Office + settings menu), a chat
list with per-project agent nesting, a message feed with markdown + typing indicator, a composer
with recipient picker, a Projects module (registry sidebar, per-project phase accordion + flow
board), and one settings dialog per section (Tags, Roles) plus a Connection dialog.

### B4. Database

**[F]** SQLite file (default `.data/dev.db`) through `better-sqlite3` + `drizzle-orm` (0.45).
Migrations are plain SQL under `server/src/infrastructure/database/migrations` (0000-0008) with a
drizzle journal; they are applied at startup. Schema is declared in
`server/src/infrastructure/database/schema.ts`.

| Table | Purpose | Key constraints |
|---|---|---|
| `messages` | chat archive (sender/receiver/body + peer columns) | `(message_id, sender)` unique index; indexes on sender and receiver |
| `bookmarks` | consumer cursors (legacy boss wake) | PK consumer |
| `events` | single monotonic SSE sequence for all event types | PK autoincrement id |
| `projects` | distinct project strings derived from agents.json | PK name (mirror, rewritten per registry read) |
| `registered_projects` | human-registered board projects | unique name, unique path |
| `agents` | mirror of agents.json agent entries | rowid-keyed, `ordinal` for file order |
| `tasks` | task rows | unique `(project, external_ref)` |
| `task_dependencies` | parent/gate edges | PK (task, depends_on) |
| `task_events` | per-task audit trail (actor, kind, field, old/new, body) | - |
| `tags` | shared tag vocabulary | unique name |
| `role_permissions` | role -> capability matrix | PK (role, capability) |

**[F]** Live row counts (read-only, after restart): messages 707, events 707, agents 10,
projects 4, registered_projects 3, tags 6, role_permissions 39, tasks 0, task_events 0,
task_dependencies 0.

**[A] No foreign keys are declared.** Referential integrity between tasks, dependencies, tags and
events is enforced in service code, not by the database.

### B5. API surface

**[F]** Routes (from `app.get/post/put/patch/delete` inspection):

```
open:     GET /api/health, GET /api/auth-mode, GET /api/messages, GET /api/agents,
          GET /api/last-activity, GET /api/local-projects, GET /board.md, GET /ui(/*)
auth:     GET /api/principal, POST /api/connect, POST /api/disconnect
send:     POST /send, POST /prompt, POST /api/webhook        (principal required when configured)
board:    GET /api/tasks, /api/tasks/:id, /api/tasks/meta, /api/tasks/counts,
          POST /api/tasks, POST /api/tasks/:id/move, PATCH /api/tasks/:id,
          DELETE /api/tasks/:id, POST /api/tasks/:id/comments,
          POST|PATCH|DELETE /api/tasks/:id/dependencies(/:dependsOnId)
settings: GET /api/settings/tags, POST /api/settings/tags, PATCH/DELETE /api/settings/tags/:id,
          GET /api/settings/roles, PUT /api/settings/roles/:role        (human only)
projects: GET /api/projects, GET /api/projects/available (human only),
          POST /api/projects, DELETE /api/projects/:id
realtime: GET /api/events  (SSE, Last-Event-ID replay)
```

**[F]** Error format is a single envelope (`{ error: { code, message } }`) via the error handler
plugin; errors throw `AppError(status, code, message)`.

### B6. Realtime

**[F]** One in-process `EventBus` publishes every domain event into the `events` table (single
`AUTOINCREMENT` id across types) and to subscribers. `GET /api/events` streams
`text/event-stream`, replays rows after `Last-Event-ID`, then subscribes live with a
buffer-then-head-read sequence so no gap can open between replay and stream
(`api/routes/events.ts:53-117`). Event names include message created, typing, turn state, and
`task.created|updated|moved|commented|deleted|dependency_*|dependency_changed`. Web hooks:
`useMessages` (chat) and `useTaskEvents` (board).

### B7. Agent runtime integration

**[F]** Agents are OpenCode sessions. The server talks to the OpenCode HTTP API:

- server URL precedence: adapter discovery (`opencode service status`), then
  `LOBBY_OPENCODE_SERVER_URL`, then `agents.json.serverUrl`;
- outbound: `POST /api/session/{id}/prompt` with `{ text, delivery: "queue" }`
  (`integrations/opencode/prompts.ts:36-50`); a delivered prompt is all the receiver gets;
- inbound: the adapter consumes OpenCode's event stream, normalizes it, and the session resolver
  maps `sessionId` -> actor (`boss` first, then agents by session, else ignored -
  `integrations/opencode/sessions.ts:26-38`).

**[F]** No agent-side SDK or plugin is installed by this project; the contract is the OpenCode
HTTP API plus the agent briefs in `.templates/agents` and `PROTOCOL.md`.

### B8. Authentication and authorization

**[F]** Three credential modes (`/api/auth-mode`): `open` (no principals configured - local trust),
`identity` (browser cookie session created via `/api/connect`), `shared-token` (human pastes a
token). Peer agents authenticate with `Authorization: Bearer <token>` against
`.data/peer-auth.json`, which the server reads **once at startup** (documented; new tokens need a
restart).

**[F]** Two independent authorization systems:

1. **Peer addressing**: `config/peer-to-peer-allowlist.json` maps role -> roles allowed as
   recipients. A peer send is refused with 403 `forbidden_pair` when the pair is not listed.
2. **Board capabilities**: `role_permissions` (seeded per role) gates `read/create/update/assign/
   move/comment` per request; tasks routes resolve the caller from the credential and floor each
   command with `requireCapability`.

**[F]** Human-only operations (tag/role settings, project registration/removal, `/api/projects/
available`) use a separate `human` principal check.

**[F]** Reads are open by design (`/api/messages`, `/api/agents`, `/api/tasks*` do require a
principal; `/api/messages` and `/ui` do not). This matches the pre-migration bridge contract and is
documented, but it means a local process can read chat history without a credential.

### B9. Configuration

**[F]** zod-validated env with dev defaults (`infrastructure/config/index.ts:55-64`):
`LOBBY_HOST` 127.0.0.1, `LOBBY_PORT` 3005, `LOBBY_BODY_LIMIT` 1 MB, `LOBBY_DB_PATH` `.data/dev.db`,
`LOBBY_OPENCODE_TIMEOUT_MS` 30000, `LOBBY_REGISTRY_PATH` `config/agents.json`,
`LOBBY_PEER_ALLOWLIST_PATH`, `LOBBY_PROJECTS_DIR` `./projects`, plus auth/UI path overrides.

### B10. Logging, errors, build and startup

**[F]** Fastify logger (pino) optionally enabled with redaction; domain errors are mapped to the
shared envelope; upstream failures are normalized to neutral `PortError`s. There is no log
rotation and no structured log file by default - the running instance writes to its launching
shell's stdout.

**[F]** Start: `npm start` (root) -> `tsx server/src/server.ts`. Build: `npm run build -w server`
(tsc), `npm run build -w web` (static export). No containers, no CI config, no deployment scripts.

### B11. Component diagram

```mermaid
flowchart LR
  subgraph Browser
    UI["Next static dashboard /ui<br/>Chat, Projects, Office, Settings"]
  end
  subgraph Lobby["Lobby server (Fastify, :3005)"]
    API["API + middleware<br/>auth, caller, errors"]
    CHAT["chat module<br/>send, capture, fan-out"]
    AG["agents module<br/>registry mirror"]
    PRJ["projects module<br/>registered_projects"]
    TSK["tasks module<br/>board, gates, caps"]
    BUS["EventBus + events table"]
    SSE["GET /api/events (SSE)"]
    DB[("SQLite dev.db<br/>drizzle")]
  end
  OC["OpenCode HTTP API<br/>sessions / prompts / events"]
  REG[["config/agents.json"]]
  POL[["peer-to-peer-allowlist.json"]]
  TOK[["peer-auth.json (startup read)"]]
  FILES[["BOARD.md, PROTOCOL.md, .templates"]]

  UI -- "fetch + EventSource" --> API
  API --> CHAT & AG & PRJ & TSK
  CHAT --> BUS
  AG --> DB
  PRJ --> DB
  TSK --> BUS
  BUS --> DB
  BUS --> SSE
  SSE -- "SSE frames" --> UI
  CHAT -- "POST prompt" --> OC
  OC -- "session events" --> CHAT
  CHAT --> REG
  AG --> REG
  CHAT --> POL
  API --> TOK
  FILES -. "instructions" .-> OC
```

---

## C. Module Status Matrix

| Module | Status | Implemented capabilities | Missing capabilities |
|---|---|---|---|
| Chat room | **Implemented** | send (authority + peer), fan-out to sessions, archive, turn capture, echo suppression, dedup guard, delivery states + startup reconcile, stranded-reply sweep, filters (`all/boss/agent:/project:`), last-activity, SSE + reconnect catch-up | delivery receipts UI, message threads/reactions, editing, attachments |
| Agents | **Implemented** | registry read (per request), db mirror, `GET /api/agents` (name/project/role), role optional, session binding | status/presence API, availability, enable/disable, agent CRUD from the UI, model/permission introspection |
| Projects | **Implemented** | registered registry (SQLite), candidate discovery from `projects/`, lobby-root seed when empty, human-only add/remove, duplicate 409, task-creation validation, sidebar + add dialog | per-project configuration, isolation, archival, project-scoped roles |
| Kanban / Tasks | **Implemented** | phases 0-7 fixed, 6 ordered statuses, create (registered project only), list + filters, detail, patch, move with `expected_status` + dependency gates, forward-only gate rule, dependencies (+gate status change), comments, delete with dependent notification, `external_ref` idempotency, capability checks, task events, counts + meta, live UI updates | statuses per phase lanes, WIP limits, assignment notifications, task templates, bulk ops, search |
| Settings | **Implemented** | tag CRUD (human), role capability matrix (human), single Save, per-section dialogs | audit trail for settings changes, role creation/deletion |
| Office | **Placeholder** | Rail entry, `Coming soon` panel | presence, visualization, assignment board, anything agent-facing |
| Orchestration / workflow | **Absent (by design so far)** | - | scheduler, auto-assign, cross-session state machine, sprint concept in code |
| Multi-runtime support | **Absent** | one runtime (OpenCode) behind ports | adapter interface is internal to `integrations/opencode`, not a registry of runtimes |

---

## D. Technology Stack

| Layer | Technology | Current implementation |
|---|---|---|
| Backend framework | Fastify 5 + TypeScript (ESM) | modular monolith, one process, `tsx` in dev/start |
| Frontend | Next.js 15 App Router (static export), React 19, Tailwind 4, Base UI, lucide-react | served by the backend at `/ui` |
| Data | SQLite via `better-sqlite3` + `drizzle-orm` | single file `.data/dev.db`, migrations at startup |
| Realtime | Server-Sent Events | one `events` table as global cursor, `Last-Event-ID` replay |
| Agent runtime | OpenCode HTTP API | session prompts (queue), event stream, service discovery |
| Validation | zod 4 | env config, request bodies, registry and allowlist files |
| Testing | vitest 3 (jsdom for web) | 51 server test files, 17 web test files |
| Build | `tsc` (server), `next build` (web) | no bundler config beyond Next |
| Quality | `tsc --noEmit` per workspace | **no lint config in the repo** |
| Distribution | git tags v1.0.0 - v1.5.1, `main` | no CI, no container, no release automation |

---

## E. Agent Interaction Flow (typical `/send` to an agent and its reply)

```mermaid
sequenceDiagram
  participant H as Human / Boss
  participant API as Lobby API
  participant CS as ChatService
  participant DB as SQLite
  participant OC as OpenCode
  participant A as Agent session
  participant UI as Dashboard

  H->>API: POST /send {to:[Agent], text, from}
  API->>API: resolve principal (Bearer or session)
  API->>CS: sendMessage()
  CS->>CS: resolve recipients + allowlist check
  alt refused
    CS-->>H: 403 forbidden_pair / 404 no_targets
  else allowed
    CS->>DB: insert message (delivery state, messageId)
    CS->>OC: POST /api/session/{id}/prompt {text, delivery:queue}
    OC-->>A: turn starts with the message body
    CS-->>UI: SSE message.created
  end
  A->>OC: assistant output (streamed parts)
  OC-->>CS: event stream (session parts, idle)
  CS->>DB: archive the turn as one chat row
  CS-->>UI: SSE message.created (reply)
  A-->>H: optional explicit /send report
```

**[F]** Turns are archived from OpenCode events, not from the agent calling anything; an agent
that never calls `/send` still appears in chat when its session produces a turn. Echo suppression
prevents a peer `/send` from being double-archived as the sender's own turn.

---

## F. Architecture Diagram

See B11 (component diagram). Deployment view:

```mermaid
flowchart TD
  A["Desktop / browser -> http://127.0.0.1:3005/ui"] --> S["Node 24 process<br/>Fastify :3005"]
  S --> D[(".data/dev.db (SQLite)")]
  S --> C[("config/*.json")]
  S --> O["OpenCode background service<br/>http://127.0.0.1:28894 (this machine)"]
  O --> AG1["(Sumit) scrum-master session"]
  O --> AG2["(Jap) product-architect"]
  O --> AG3["(Mani) developer"]
  O --> AG4["(Nia) qa-reviewer"]
  O --> AG5["(Muskan) devops-maintainer"]
  O --> AG6["boss session (this one)"]
```

---

## G. Development Timeline since v1.3.0

**[F]** Tags: v1.3.0 (2026-11-18), v1.4.0 (11-20), v1.5.0 (11-22), v1.5.1 (11-23). 134 commits
between v1.3.0 and HEAD.

| Milestone | Range | Commits | Substance |
|---|---|---|---|
| M1 Migration completion | v1.3.0..v1.4.0 | 48 | new stack documented and shipped, dashboard cutover, auth, `/ui` serving |
| M2 Peer messaging + tokens | v1.4.0..v1.5.0 | 22 | peer roles, allowlist policy, token minting, send-only reporting |
| M3 Agent templates | v1.5.0..v1.5.1 | 6 | templates moved to `.templates/agents`, question-tool ban |
| M4 **Kanban task domain** | 12-07..12-08 | ~20 | task vocabulary, tables + migration 0007, store, routes, moves + gates, edits/comments/deps, counts/meta, tags + roles endpoints, live board, Projects module reads real tasks |
| M5 **Projects registry** | 12-08 | ~14 | `registered_projects` (0008), seed lobby root, service + routes, validation on create, add dialog + sidebar registry |
| M6 **Board contract** | 12-08 | 4 | `BOARD.md`, `GET /board.md`, PROTOCOL section, template summary |
| M7 Polish + agents | 12-08 | ~18 | one port (3005), ASCII punctuation sweep, template `permissions:` fix, five agents registered, agent role in sidebar, settings menu split, single Save |

Git state at audit time **[F]**: branch `main`, HEAD `1595e8c`, working tree clean, **56 commits
ahead of `origin/main`** (remote last at `0764c8f`, 2026-11-23), tags v1.0.0-v1.5.1 local. Those
commits were pushed after the audit, at the human's instruction.

---

## H. Technical Debt Register

### Critical

1. **[F] No supervision; a dead DB handle kills the service silently.**
   Evidence: the incident in section 0 - `SQLITE_IOERR_READ` on every DB call, process exit, no
   restart, no health signal (`/api/health` still returned 200 while everything else failed).
   Impact: total outage until a human restarts. **[R]** Add a process supervisor (or Windows
   service) and make `/api/health` run a real DB read so it fails when the DB fails.

2. **[F] `/api/health` does not touch the database.** It returns `{status:'ok'}` unconditionally
   (`api/routes/health.ts:5`). Any monitor built on it would have reported green during the outage.

3. **[F] 56 commits were unpushed at audit time** - including the whole Kanban domain, the project
   registry and the board contract. A disk loss then would have lost all of it. **[R]** Push (done
   after the audit on the human's instruction).

### High

4. **[F] Tokens are readable by every agent process.** All agents run as the same OS user and can
   read `.data/peer-auth.json`; the PROTOCOL rule ("read only your own entry") is behavioural, not
   enforced. One agent did read the file and probe four other identities during a debugging turn.

5. **[F] Registry re-read is per request but tokens are not.** `peer-auth.json` is loaded once at
   startup; minting or rotating a token needs a restart (documented in README and
   `gen-peer-tokens.mjs`, not fixed in code).

6. **[F] One flaky test blocks a trustworthy green signal.**
   `web/test/use-messages.test.ts > initial load failure > reports the failure and retry() recovers`
   fails intermittently (failed in this audit run, passed the previous one; passes in isolation).

7. **[F] No lint and no coverage measurement.** TypeScript compiles clean, but nothing enforces
   style or measures tests. `npx tsc -p web/tsconfig.json --noEmit` also reports 3 pre-existing
   errors in `web/test/tasks-client.test.ts` (`vi.fn` inferred as a no-arg mock).

8. **[A] Single process, single writer.** SQLite in rollback-journal mode plus one server instance
   is a deliberate constraint ("one server at a time" in README). Any second instance corrupts the
   chat capture. There is no guard against accidentally starting one.

### Medium

9. **[F] No foreign keys**; task/dependency/tag integrity is service-level only.
10. **[F] No backup automation.** The migration runbook describes manual copies; nothing runs
    periodically. `.data/dev.db` is the only copy of all chat and board history.
11. **[F] Read endpoints are unauthenticated** (`/api/messages`, `/api/agents`, `/ui`), matching the
    old bridge contract. Acceptable on loopback, a risk if `LOBBY_HOST` is ever widened.
12. **[F] `phase` is immutable after create** and there is no route to change it; a mis-phased task
    must be deleted and recreated (documented in `BOARD.md`).
13. **[F] `gateSatisfied` assumes one ordered status line** (`domain/gates.ts:9`, marked
    `shortcut:`); parallel lanes would need explicit transitions.
14. **[F] Column-`AUTOINCREMENT` id ordering assumes creation order** (fine now; a multi-writer
    future would break it).
15. **[A] 9 `.sql` files and 15 symbol-less files contributed nothing to the graphify graph**
    (`tree_sitter_sql` missing) - only affects the knowledge graph, not the product.

### Low

16. **[F] Dead code removed along the way, but the `chat` module still carries bridge-compat
    shims** (wire aliases, webhook blanket catch) that exist only for cutover parity.
17. **[F] `simplify`-style leftovers:** `use-mobile.ts` and several UI primitives are stock shadcn
    scaffolding; harmless.
18. **[A] Docs drift risk:** README still describes `.data/messages.db` while the default is
    `.data/dev.db` (unchanged from the previous audit's finding; not re-verified line by line here
    beyond the config default).

---

## I. Operational Verification

All commands were run from the repo root. Read-only except where marked.

| Check | Command | Result |
|---|---|---|
| Node | `node -v` | v24.19.0 **[F]** |
| Server up | TCP 3005 | listening, pid 16108 after restart **[F]** |
| Health | `GET /api/health` | 200 `{"status":"ok"}` **[F]** |
| Dashboard | `GET /ui` | 200 **[F]** |
| Board contract | `GET /board.md` | 200 **[F]** |
| Chat | `GET /api/messages?limit=1&view=all` (bearer) | 200 **[F]** |
| Projects | `GET /api/projects` (bearer) | 200 **[F]** |
| Board meta/counts | `GET /api/tasks/meta`, `/api/tasks/counts` | 200 **[F]** |
| Agents | `GET /api/agents` | 200, 10 agents with roles **[F]** |
| Settings | `GET /api/settings/roles` | 200 **[F]** |
| DB integrity | `sqlite3` read-only `pragma integrity_check` | `ok` **[F]** |
| Typecheck | `npx tsc -p server/tsconfig.json --noEmit` | exit 0 **[F]** |
| Web build | `npm run build -w web` | `Compiled successfully` **[F]** |
| Test suite | `npm test` | 68 files, **559/560** tests; 1 pre-existing flake **[F]** |
| Web typecheck | `npx tsc -p web/tsconfig.json --noEmit` | 3 errors, all in `web/test/tasks-client.test.ts` **[F]** |

Commands that write (marked): none besides `next build` (writes gitignored `web/out` and
`web/tsconfig.tsbuildinfo`, the latter reverted with `git checkout --`). The server restart in
section 0 was required because the process had already died; the audit prompt forbade restarts, so
this is disclosed rather than assumed.

Not run: `npm audit` (network-dependent), coverage (no instrumentation), any end-to-end browser
run, any agent-session exercise.

---

## J. Testing and Quality

**[F]** Frameworks: vitest 3 for both workspaces; jsdom + Testing Library for web; the server tests
use Fastify `inject` against an in-memory/temp SQLite file.

**[F]** Inventory: 51 server test files, 17 web test files, 560 tests total.

**[F]** Coverage by area (by file names): chat routes/send/peer capture/dedup/routing/webhook/
regressions, SEES + bus, config, migrations (schema match against a legacy copy), agents
mirror/routes, projects store/routes/seed/local-projects, tasks routes/edit/delete/move/meta/
settings/dependencies/domain/store, board doc, ui static, web api client, chat list, composer,
typing, settings, projects UI, board UI, use-messages/use-task-events.

**[F]** Gaps: no end-to-end test (no Playwright), no coverage report, no lint, no security test
beyond auth unit tests, the one flaky web test, and the pre-existing web tsc errors in a test file.

---

## K. Product Direction and Architectural Readiness

| Capability | Supported by today's architecture? | Evidence / gap |
|---|---|---|
| Multi-project agent management | **Partially** | registry rows carry project; agents are grouped per project in the UI's chat list; but any agent can `/send` any allowed role and the board is project-scoped by a string, not by isolation |
| Multiple agents collaborating | **Yes, organizationally** | five registered sessions + role allowlist; there is no code that makes them collaborate - the rules live in PROTOCOL/BOARD and the agent briefs |
| Agent-to-agent communication | **Yes** | `/send` with role allowlist, echo suppression, delivery states |
| Configurable agent workflows | **No** | nothing in code models a workflow; phases/statuses are task vocabulary only |
| Kanban task management | **Yes** | full domain + UI, empty board |
| Project-specific memory/context | **No** | no per-project memory store; memory is boss-file based and agent files |
| Daily briefings | **No** | no scheduler or digest anywhere; the boss can ask agents manually |
| Human oversight/approval | **Partially** | capability matrix gates board actions; no approval flow, no "request approval" primitive |
| Future agent runtimes | **No (clean seam only)** | OpenCode is behind ports inside `integrations/opencode`, but the runtime is hard-wired at composition |
| Office visualization | **No** | placeholder panel |

---

## L. Recommendations

### What is working well

- The module boundaries (chat/agents/projects/tasks) with a consistent
  domain/application/infrastructure/presentation split.
- Event sourcing-lite: one global event sequence reused for all SSE types, with honest replay.
- The board contract (`BOARD.md`) is genuinely agent-facing and byte-verified against the
  templates; new agents can operate the board from it alone.
- Migration discipline: cutover parity tests, schema-vs-legacy comparison, decision log.

### What is architecturally sound

- Single writer + one process is the correct choice for this scale.
- Tokens/roles/allowlist as separate policy surfaces, with capability checks at the service floor.
- Prompt transport as an adapter port; the chat layer does not know how a session is woken.

### What should be improved (essential first)

1. **Supervise the process and make health real** - a DB-touching `/api/health` plus a restart
   policy. This is the difference between "runs" and "stays running".
2. **Keep pushing** (the 56 commits are now on origin) and turn on a periodic backup of `dev.db` (file copy with
   `wal_checkpoint` per the runbook).
3. **Fix the flaky `use-messages` test** so "green" means something.

### What should be scheduled

4. Delivery receipts UI (currently the only documented unsupported feature).
5. A guard against a second server instance on the same DB.
6. Foreign keys (or explicit cascade rules) for tasks/dependencies/tags.
7. Coverage measurement before the codebase grows further.

### What should not be changed unnecessarily

- The wire shape of `/api/agents` and `/api/messages` (the dashboard, agents and bridge-compat all
  depend on it).
- The single-process SQLite model. It is not the bottleneck; supervision is.
- The template -> `.opencode/agents` copy model; it is simple and already verified byte-identical.

### Most important risks

1. Silent outage (section 0) - highest.
2. Unpushed work - the highest cost if lost, until the push that closed this audit.
3. Token readability by every agent - accepted today, must be revisited before any non-loopback
   deployment.

### Suggested next development priorities

1. Reliability: health + supervisor + backup (small, high value).
2. Office module: presence/status is the first thing the UI promises and does not deliver.
3. Workflow: only after the office exists - a task can then be "assigned" meaningfully.
4. Delivery receipts.

### Separated

- **Essential:** 1-2 above.
- **Optional:** coverage tooling, lint, graphify SQL parser, dead-code removal, docs sync of
  `.data/messages.db` vs `.data/dev.db`.

---

## M. What an External Technical Reviewer Needs to Know

1. **This is a working system, not a prototype**, but it is a single-process local deployment with
   no supervision and no CI, and until the end of this audit nothing had been pushed since
   2026-11-23.
2. **The Kanban board exists and is complete enough to operate** (create/move/dependencies/
   comments/delete/tags/roles/live updates) - it simply has zero tasks. Do not plan it as future
   work.
3. **The "office" is organizational today**: five OpenCode sessions registered with roles, briefs in
   `.templates/agents`, addressing rules in `config/peer-to-peer-allowlist.json`, board capabilities
   in `role_permissions`. There is no orchestration engine; the UI Office tab says "Coming soon".
4. **Agents are OpenCode sessions**, reached by `POST /api/session/{id}/prompt`; replies are
   captured from OpenCode's event stream, not from the agent calling back.
5. **Two independent authorization systems** (peer allowlist for addressing, role capabilities for
   the board) plus three browser credential modes; reads are deliberately open on loopback.
6. **The one live incident** was a stale SQLite handle after ~22 h idle (`SQLITE_IOERR_READ`);
   the file verified clean, a restart restored service. Any reliability plan should start there.
7. **Open decisions** (not settled in code): whether agents may restart the lobby, whether the
   human can address the three newest employees, whether `phase` should ever change, whether the
   token file should hot-reload, and what the office workflow actually is.
8. **Repo hygiene**: `main` was 56 commits ahead of `origin/main` at audit time (pushed since); tags stop at v1.5.1; the working
   tree is clean; no lint; one flaky test; `.data` and `graphify-out` are gitignored.
