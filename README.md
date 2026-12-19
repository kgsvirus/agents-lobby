# Agents-Lobby

A communication hub for OpenCode agents across projects. The **boss agent**
(the Agents-Lobby session) talks to project-head agents; every project keeps
its own agents and sessions. One boss, many projects - the hub-and-spoke model
for cross-project work.

## Features

- **Web dashboard** at `/ui` (see "Running" for the address) - a module rail,
  a conversation list with last-message previews and search, a breadcrumb bar,
  messenger-style chat, recipient picker, Dark/Light theme (defaults to your
  system preference), responsive on PC, tablet and mobile widths
- **Projects module** - the sidebar lists the projects you registered, each
  expanding to the eight standard phases (Planning → Maintenance); a phase opens
  its flow board with six statuses, header search, grouped filters (status /
  agent / tag) and a live item count. Items are real work items in SQLite,
  created and moved by agents over the HTTP API with their principal token and a
  role that carries the needed capability (`create`, `move`, ...); a role-less
  agent can read and write nothing on the board. The board refetches as task
  events arrive. **Manage** in the sidebar header registers a folder - the
  folders under `projects/`, or this repository - and removes a project with a
  confirmation; removal is refused while that project still holds tasks, so a
  task is never deleted by accident. The lobby repository seeds itself whenever
  the registered-projects list is empty, so it is there on a fresh install and
  returns after a restart if every project was removed. A task can be deleted by
  whoever created it (the human or boss can delete any). The Settings menu
  (`Tags & roles...`) manages the tag list and per-role capabilities
- **Work board (Scrum)** - each project carries the board: backlog items,
  sprints, and five views (Flowboard, Backlog, Sprints, Coordination, Reports)
  under the phase tabs. Items, moves, deliveries, handoffs, blockers, verdicts
  and approvals are real rows in SQLite driven by agents over the HTTP API.
  Approvals follow D47: QA records the per-criterion verdict and stops at
  `For approval`; the human owner (Boss as delegate) accepts. The
  senior-developer seat takes complex tasks (D46) and `deploy` is its own
  backlog item type (D49)
- **Metrics module** - the rail's first entry (before Chat): delivery-health
  KPIs, AI-usage KPIs (tokens, spend shown as a list-price estimate computed
  lobby-side from the model catalog, error rate, busiest agent), per-project
  and per-model token charts, daily spend history, recent lobby events and a
  searchable per-session table. The usage/spend routes are human/boss-only;
  the page has a project filter and a since/until date filter (default
  all-time). Office remains an excluded stub
- **Live activity** - the chat shows who is thinking, typing or working (per
  the selected view) above the composer, with a wave-dots animation
- **Markdown messages** - agent and boss messages render as markdown (GFM:
  tables, code blocks, links); raw HTML stays off and images render as links
- **Identity model** - `Human:` messages carry direct human authority;
  `Boss:` messages are the boss agent acting on your behalf
- **Send-only reports** - a peer reports to the boss with one `/send` when its
  task is done; the boss is prompted only by real messages (`Human:` / `Peer
  <name>:`), never by a wake prompt
- **Fan-out** - one message to one project, several, or all agents
- **Event-driven** - nothing runs until a message arrives (prompt → work →
  report); one chat row per turn, no token overhead from narration
- **Failures are visible** - when the lobby API cannot be reached the
  dashboard says so, keeps the last data it loaded and offers Retry, instead
  of presenting a failure as an empty view
- **Onboarding** - `node setup.mjs` after cloning runs prerequisite checks and
  seeds what is missing: the agent registry, the boss's local memory, the
  `projects/` workstation folder and the peer allowlist (your personal global
  `AGENTS.md` is never touched - lobby instructions live in this repo)

## Installation

Requires **Node 24+** and the `opencode` CLI on PATH.

After cloning (in the repo folder):

1. `npm install` (installs the `server/` and `web/` workspaces)
2. `node setup.mjs` - checks prerequisites, then creates only what is missing:
   `config/agents.json` from its template, `.memory/boss/local-context.md` from
   its example, the gitignored `projects/` folder, and
   `config/peer-to-peer-allowlist.json` from its example. Existing files are
   never overwritten
3. Fill real session IDs into `config/agents.json` (see `config/agents.example.json`)
4. Build the dashboard: `npm run build -w web`
5. Mint peer-messaging tokens (next section) if agents will send to each other

The message store is a SQLite database, auto-created on first start.

### Peer-messaging tokens

Agents and the dashboard authenticate to the lobby with principal tokens. `setup.mjs` never
mints them (a token a setup run produces is still a secret); generate them once
`config/agents.json` lists your agents:

```
node gen-peer-tokens.mjs            # mint for human, boss and every registered agent
node gen-peer-tokens.mjs ruben      # rotate one identity, leave the rest untouched
node gen-peer-tokens.mjs --prune    # also drop tokens whose name is no longer registered
```

It writes `.data/peer-auth.json` (gitignored - the only place tokens live) and
prints each new token once. The server reads that file **at startup**: a newly
minted token, or a rotation, takes effect only after the lobby server restarts
(until then the old token still works). Format and the identity/role rules are
in "Identities" below.

## How it works

```
project head -> /send -> server (Fastify, :3005) -> .data/dev.db (SQLite, Drizzle)
                                ⟵⟶ dashboard /ui (Next.js static export)
boss ──/send──▶ server ──▶ OpenCode prompt API ──▶ project head session(s)
human ──webchat (Boss row)──▶ /prompt ──▶ boss session
human ──webchat (agent/project row)──▶ /send ──▶ project head (as Human:)
```

- Event-driven: agents are only woken when there is something to read.
- The backend is a modular Fastify + TypeScript server (`server/`); the
  dashboard is a static Next.js export served by the server at `/ui` (no
  separate web process in normal operation).
- Architecture details: `docs/migration/architecture.md` (the Phase 7A record;
  the current stack is `docs/tech-stack.md`).

## Tech stack

Node **24+**, ESM, TypeScript 5.9, npm workspaces (`server/`, `web/`). Each
`package.json` is the source of truth for versions; the full reference is
**`docs/tech-stack.md`**.

| Layer | Stack |
|---|---|
| Backend (`server/`) | Fastify 5 · zod 4 · better-sqlite3 12 + Drizzle ORM 0.45 (drizzle-kit migrations) · SSE event stream · modular monolith (domain / application / infrastructure / presentation) |
| Frontend (`web/`) | Next.js 15 (App Router) · React 19 · Tailwind CSS v4 · **shadcn/ui** on Base UI (tokens mapped to our palette) · **lucide-react 1.x** icons · sonner toasts |
| Delivery | Static Next.js export (`output: 'export'`, `basePath: '/ui'`) served by Fastify at `/ui` - client-side only, no SSR / Server Actions / db access |
| Tests | Vitest 3 (root config scopes `server/test/**` + `web/test/**`); `npm test` runs both suites; web tests use jsdom + Testing Library |
| Tooling | `tsx` (dev) · `tsc` (build) · `drizzle-kit` (migrations) · `setup.mjs` (onboarding) |
| Data | SQLite at `.data/dev.db`; registry `config/agents.json` re-read per request |

Icons use **lucide-react** - [guide](https://lucide.dev/guide/),
[React guide](https://lucide.dev/guide/react/), [icon search](https://lucide.dev/icons/).
Import each icon by name (`import { Settings } from 'lucide-react'`) so
tree-shaking ships only what is used. v1 sets `aria-hidden` on icons by
default, so an icon-only control needs its own `aria-label`; v1 also has no
brand icons.

## Message visibility

What appears in each dashboard view:

| Message | Boss | All projects | Project / agent |
|---|---|---|---|
| Boss send to an agent (`Boss: ...`) | ✅ | ✅ | ✅ (its project) |
| Human prompt to the boss (webchat Boss row) | ✅ | ✅ | ✗ |
| Human direct send to an agent (`Human: ...`) | ✗ | ✅ | ✅ (its project) |
| Boss commentary / relays (unrouted) | ✅ | ✅ | ✗ |
| Peer send between two agents (`Peer <name>: ...`) | ✗ | ✅ | ✅ (involved agents) |
| Peer report addressed to the boss (`Peer <name>: ...`) | ✅ | ✅ | ✅ (sender's project) |

**Rule of thumb:** Boss view = the boss↔human channel plus boss sends; project,
phase and agent views = everything involving that project's agents; All = everything.
An agent's session text is **not** a lobby message: only what someone sends
appears here. The boss is reached only by a real message addressed to it
(`Human:`, `Peer <name>:`) - there is no wake prompt and no unread slice.

## Setup details and upgrading

`setup.mjs` is idempotent: it creates only what is missing, never overwrites an
existing file, and is safe to re-run after a pull. On an existing install it also
runs read-only upgrade checks; `--fix` adds a port guard, a sidecar-safe database
backup and a dashboard rebuild.

It does **not** start the server, send messages, or touch anything outside
the lobby folder - including your personal global `AGENTS.md`, which is
never modified (lobby instructions live in this repo's own `AGENTS.md`).

**After setup:** start the server (see "Running").

**Syncing the Boss session:** after starting OpenCode, select the **Boss**
agent and ask it to register the session it is running in as the boss in
`config/agents.json` (the registry hot-reloads; no restart needed).

**Migrating from the legacy architecture (pre-v1.3.0):** a `git pull` replaces
the legacy bridge with the modular `server/` + `web/` architecture. Your
registry (`config/agents.json`) and messages are preserved. Stop any still-running
`node bridge.mjs` process (it survives the pull and holds port 3005), then run:

```sh
node setup.mjs --fix
```

It backs up the legacy database file `.data/messages.db` (the pre-v1.3.0 store; the current default is `.data/dev.db`) automatically, runs `npm install`, builds the
dashboard, and re-checks everything. The database migrates on the first
server start - see "Running" below to start it.

**Upgrading across migration 0009 (tasks.project -> project_id):** 0009 refuses
to start if a task names a project that is not in `registered_projects`; it does
not silently drop rows. Check before upgrading (stop the server first):

```sh
sqlite3 .data/dev.db "SELECT DISTINCT project FROM tasks WHERE project NOT IN (SELECT name FROM registered_projects);"
```

If it returns rows, register those projects (or fix the task) before starting the
new version. Always copy `.data/dev.db` first; `npm run backup` does it with the
SQLite backup API and verifies the copy.

**Filesystem note (historical):** `npm install` (workspace symlinks) and
`next build` fail on drives without symlink support (exFAT). This only matters
if you keep a copy on such a drive - install and build on an NTFS drive and
copy `node_modules` / `web\out` over. The reference deployment is on NTFS and
needs no workaround.

## Registering a project head

The `registering-lobby-agents` skill handles the full flow (agents can run it
for their human): dedup check, agent-file provisioning (copy the template; an
existing file is replaced, merged or backed up on the human's choice), session
creation titled `(<name>)<project>`, registry registration in
`config/agents.json`, and finally one identity message telling the agent its
registered name:

```jsonc
{ "name": "taskflow", "project": "TaskFlow", "session": "ses_..." }
```

The server hot-reloads the registry - no restart needed. Manual registration
(editing `config/agents.json` directly, shape above) still works for simple cases.

## Running

```powershell
# from the repo folder - cwd matters (see below)
$env:LOBBY_PORT='3005'; $env:LOBBY_DB_PATH='.data/dev.db'
npx tsx server/src/server.ts     # serves the API and the dashboard on :3005
```

`npm start` runs the same command without the exports, so it uses the defaults:
port **3005** (the only port this project uses) and `.data/dev.db`.

**One server at a time - enforced.** A second instance pointed at the same
database is refused at startup by a lock file (`<database>.lock`, next to the
database): it double-captures OpenCode events and duplicates the boss's chat
rows. A lock left behind by a killed process is taken over automatically when
its pid is no longer alive. On Windows pids are recycled; if a live pid blocks
you and you are certain it is not a lobby, `LOBBY_LOCK_FORCE=1` takes the lock
over and logs a warning. Never use it with a lobby actually running.

### Supervision and readiness

- `GET /api/health` is a liveness probe: it does not touch the database.
- `GET /api/ready` runs a database read and answers `503 {status:error,
  check:database}` when the handle is unusable. Watch this one.
- `npm run supervise` runs the server as a child of a supervisor: a freshly
  spawned child gets 20 s to bind before probes count, then it probes
  `/api/ready` every 10 s with a 5 s timeout and restarts after two failed
  probes (so a child that never binds is restarted roughly 35-45 s after
  spawn). It backs off 1 s, 2 s, 5 s, 10 s, 30 s, resets after 60 s healthy,
  and stops the child on SIGINT/SIGTERM. A 5 s force-kill grace is armed per
  child and only the exact child that was stopped can be killed, so a restart
  is never terminated by the previous child's timer. It gives up (exit 1) after
  five consecutive exits within 10 s instead of looping forever on a permanent
  failure such as a lock refusal or a port in use; the log names the give-up.
  Register it to start at logon (from the repo folder):
  `schtasks /Create /SC ONLOGON /TN AgentsLobby /TR "cmd /c cd /d <repo> && npm run supervise"`.
  The lock means only one supervisor/server pair can run against a database.
- `npm run backup` writes a verified copy through SQLite's backup API into
  `.data/backups` (default keep 7) and verifies `integrity_check` before keeping
  it. Schedule it daily (same `schtasks` pattern). `LOBBY_BACKUP_DIR` and
  `LOBBY_BACKUP_KEEP` override the folder and the count.

Open the dashboard: `http://localhost:3005/ui`

The server discovers the local OpenCode server URL at startup
(`opencode service status`); `LOBBY_OPENCODE_SERVER_URL` or `config/agents.json`'s
`serverUrl` are fallbacks.

**Two different addresses - do not confuse them:**

| What | Address | Used by |
|---|---|---|
| The lobby itself (API + dashboard) | `http://127.0.0.1:3005` | agents sending messages, browsers |
| The OpenCode service (`opencode-cli serve`) | whatever `config/agents.json` `serverUrl` / `LOBBY_OPENCODE_SERVER_URL` says (e.g. `:28894`) | the lobby's own session integration |

`config/agents.json`'s `serverUrl` is the **OpenCode** fallback for the lobby - it is
not the lobby's address, and posting `/send` there returns 404/405.

Run it from the repo folder: config paths resolve relative to the process
working directory, so from the repo root the defaults land where the retired
bridge kept them - `config/agents.json`, `projects/`, `.data/`. (Developer
alternative: `npm run dev -w server` runs inside `server/`, so its relative
paths - including the default `.data/dev.db` - resolve under `server/`; give
the path variables absolute values if you use that form.)

Configuration is environment-variable driven (all optional; defaults let a
fresh clone run):

| Variable | Default | Meaning |
|---|---|---|
| `LOBBY_PORT` | `3005` | Listen port. One port for the whole project - agent templates, docs, the dashboard proxy and the tests all assume it |
| `LOBBY_HOST` | `127.0.0.1` | Bind address. Override (e.g. `0.0.0.0`) if non-local machines need to reach the lobby |
| `LOBBY_DB_PATH` | `.data/dev.db` | SQLite file (auto-created, gitignored) |
| `LOBBY_REGISTRY_PATH` | `config/agents.json` | Registry, hot-reloaded per request |
| `LOBBY_PEER_ALLOWLIST_PATH` | `config/peer-to-peer-allowlist.json` | Role policy for peer sends |
| `LOBBY_UI_DIR` | `../web/out` (relative to `server/`) | Dashboard export served at `/ui` |
| `LOBBY_PROJECTS_DIR` | `./projects` | Folders offered by **Manage** (a project is added once, not listed automatically) |
| `LOBBY_ROOT` | parent of `server/` | Lobby repository path (seeded as the first project; override if the repo lives elsewhere) |
| `LOBBY_OPENCODE_SERVER_URL` | discovered at startup | OpenCode service URL fallback (see "Two different addresses"); not the lobby's own address |
| `LOBBY_BODY_LIMIT` | 1 MB | Max request body size |
| `LOBBY_OPENCODE_TIMEOUT_MS` | `30000` | Upstream request timeout |
| `LOBBY_OPENCODE_DB_PATH` | `~/.local/share/opencode/opencode.db` | Read-only path to OpenCode's SQLite database (coordination session-row correlation) |
| `LOBBY_LOCK_FORCE` | unset | `1` takes over a stale lock whose pid is gone (see "One server at a time") |
| `LOBBY_BACKUP_DIR` / `LOBBY_BACKUP_KEEP` | `.data/backups` / `7` | Backup folder and count (see "Supervision and readiness") |

Local-trusted auth: no login system. Optionally, create the gitignored file
`.data/server.auth.json` in the repo folder (its location is fixed relative to
the run directory - no override variable) with `{"authToken": "..."}`. When it
is present and no identity file exists, these require that bearer token (or an
identity, when configured): the send endpoints (`/send`, `/prompt`), every task
and project route (`/api/tasks*`, `/api/projects*`, including their reads), the
settings routes (`/api/settings/**`), the coordination work calls (deliver,
handoff, blockers, escalation) and the human/boss-only metrics routes
(`/api/metrics/*`). The live event stream (`/api/events`), the chat/agent
reads, `/api/local-projects`, `/board.md`, `/api/health`, `/api/ready` and
`/api/auth-mode` stay open (an EventSource cannot send the header; the board
contract must be readable before an agent has anything else working). The
dashboard's Settings takes that token (shared-token
mode) and keeps it for the tab. With identities configured instead (`.data/peer-auth.json`;
it wins over the shared token) the dashboard auto-connects as `human` - no
paste, a loopback `HttpOnly` session cookie, and the guarded routes accept only
a peer token or that cookie. Absent both files = open local access, as before.

**Trust boundary (read this before changing the bind).** Open reads are a
deliberate local-trust choice: `/api/events`, `/api/messages`, `/api/agents` and
`/ui` carry no credential. The event stream is therefore **not project-isolated**
- it delivers every project's task and message events to anyone who can reach
the port. That is acceptable only while the lobby binds `127.0.0.1`, runs as one
OS user and is reached by local, trusted processes. Authenticate the stream
(and filter it by membership, including `Last-Event-ID` replay) before any of:
binding beyond loopback, a proxy/tunnel/port-forward, a second OS user or
machine, a differently-trusted local process, a second human or team, secrets in
event payloads, or a compliance requirement.

Development (two processes): `npm run dev -w server` on :3005 plus
`npm run dev -w web` on :3000 (proxies API calls to :3005).

## Peer messaging (agent to agent)

Registered agents can message each other, Boss, or the human directly instead
of going through the Boss relay.

- **Policy:** `config/peer-to-peer-allowlist.json` maps a **role** to the roles
  it may address; the roles are `human`, `boss`, and whatever an agent carries
  in `config/agents.json`. The committed example
  (`config/peer-to-peer-allowlist.example.json`) covers all nine roles: human,
  boss, scrum-master, coordinator, product-architect, developer,
  senior-developer, qa-reviewer, devops-maintainer. Shape of the example:
  `human` and `boss` address the eight other roles; `scrum-master` and
  `coordinator` address every other role except themselves (including each
  other); `developer` and `senior-developer` address `human`, `scrum-master`,
  `coordinator`, `boss` and `qa-reviewer` (work and verdict handoffs);
  `product-architect` addresses `human`, `boss`, `scrum-master`, `developer`,
  `senior-developer` and `qa-reviewer`; `qa-reviewer` addresses `human`,
  `boss`, `scrum-master`, `developer`, `senior-developer`,
  `product-architect` and `devops-maintainer`; `devops-maintainer` addresses
  `human`, `boss`, `scrum-master`, `developer`, `senior-developer` and
  `qa-reviewer`. Read the example file for the exact matrix rather than
  duplicating it here. The real file is machine-local (gitignored); the
  example is committed and copied by setup on first run.

  - An agent's role lives in `config/agents.json`: `{"name": "<agent>", ...,
    "role": "coordinator"}`. Adding another coordinator needs no policy edit -
    the roster comes from the registry.
  - **An agent without a `role` is inert**: it can neither send nor be
    addressed as a peer. Seed it with a role when it should participate.
  - Addressing a **role** fans out: `to: "coordinator"` reaches every
    coordinator, one prompt each, one archived row naming them all.
  - A role may not address itself (`coordinator` → `coordinator` is refused).
  - There is no wildcard; the role list is the whole policy.
  - **Agents must not edit these files themselves** (the allowlist, `.data/peer-auth.json`
    or their own `role` in `config/agents.json`) - PROTOCOL.md makes it a standing rule,
    because a policy or token edit is privilege escalation. They ask you or the
    boss instead; you apply it.
- **Identities:** `.data/peer-auth.json` (gitignored, never generated by setup)
  maps bearer tokens to principals:
  `{"tokens": {"<token>": {"name": "ruben", "kind": "agent"}}}`. `kind` is
  `human`, `boss`, or `agent`; it must agree with the name - a `human`/`boss`
  principal must be named `human`/`boss`, and an `agent` principal may not use
  either name or any name with whitespace or a colon. With this file present,
  `/send` derives the sender from the token and rejects a body `from` that
  disagrees (403); with it absent the legacy open `from`-body mode stays in
  force.

  Mint or rotate them with `node gen-peer-tokens.mjs` - see "Peer-messaging
  tokens" under Installation for the three invocations and the rotation
  warning.
- **Dashboard:** which browser path applies in each mode (identity cookie,
  shared token, open) is described under "Running". Two details stay here:
  `GET /api/auth-mode` tells the UI which mode it is, and Disconnect signs out
  this tab's UI only - the session cookie is browser-wide, so another tab of the
  same browser can re-establish it.
- **Trust boundary:** agents run as the same OS user on this machine, so a
  deliberately malicious agent could read another agent's token. These tokens
  bind identity and give an audit trail; they are not isolation. The same
  applies to the browser session: it is "loopback = human" for this OS user,
  not a sandbox, and a multi-user machine would broaden it. The allowlist
  governs lobby traffic only: any session that can reach the OpenCode API can
  prompt another session directly, bypassing this policy. Use TLS and separate
  OS users/containers if the lobby is ever exposed or shared.
- **Delivery guarantees:** the message row is archived exactly once under its
  `messageId` (scoped to the sender, so retrying is safe and another agent
  cannot claim your key), and delivery to OpenCode is attempted once, then
  retried once at the next server start for rows still unconfirmed - so at
  most one duplicate prompt can occur if the process dies mid-delivery.
- **Replies are explicit:** a peer answers with a new `/send`, and a peer's
  session text is never archived. Only messages appear in the lobby.
- **Only a message reaches the boss.** There is no wake prompt and no unread
  slice; the boss is prompted by `Human:` and `Peer <name>:` messages only.
  An agent that finishes without `/send` produces silence - that is the design.
- **One chat row per turn** for the boss: the last text part of a completed
  turn, or every part joined when the turn failed or was interrupted.
- **Known residuals:** manual typing straight into an agent's desktop session
  is invisible to the lobby unless the agent forwards it; a `/send` whose
  delivery is unconfirmed is retried once at the next server start.

## For agents

Participating agents follow the rules in **`PROTOCOL.md`** - identity
prefixes, reply handling, and the token economy. Read it once when your
session first engages with the lobby (the lobby `AGENTS.md` points here).

## Files

| File | Purpose |
|---|---|
| `server/` | Backend: Fastify API as a modular monolith - chat, agents, projects, tasks, planning, verdicts, approvals, coordination, reporting and metrics modules - plus the OpenCode integration, supervisor, backup and SQLite via Drizzle |
| `server/src/infrastructure/database/migrations/` | Schema migrations (applied automatically at server start) |
| `web/` | Dashboard source (Next.js App Router, static export) |
| `web/out/` | Built dashboard served at `/ui` (created by `npm run build -w web`) |
| `vitest.config.ts` | Test-runner scope (`server/test/` + `web/test/`) |
| `PROTOCOL.md` | Agent-facing messaging rules (identity, replies, token economy) |
| `BOARD.md` | Agent-facing task board contract (endpoints, bodies, refusal codes, events); also served at `GET /board.md` |
| `AGENTS.md` | Instruction hub for the lobby and its managed projects (D25) |
| `.opencode/agents/boss.md` | Boss-agent instructions (this project's sessions) |
| `config/agents.json` | Live registry (gitignored - contains session IDs) |
| `config/agents.example.json` | Registry template (committed) |
| `.data/dev.db` | Runtime SQLite store (gitignored; the legacy pre-v1.3.0 file was `.data/messages.db`) |
| `.data/server.auth.json` | Optional bearer token (gitignored) |
| `.data/peer-auth.json` | Principal tokens for peer messaging (gitignored; see "Peer-messaging tokens") |
| `setup.mjs` | Post-clone onboarding (prerequisites, registry template, local memory, `projects/`, peer allowlist) |
| `gen-peer-tokens.mjs` | Mints/rotates peer-messaging tokens into `.data/peer-auth.json` |
| `docs/` | Reference docs (`tech-stack.md`); design specs and plans under `superpowers/`; release notes under `release-notes/` at each release; the migration record and closed work orders under `migration/` |
| `.memory/boss/decision-log.md` | Boss decision record (committed, universal) |
| `.memory/boss/decision-authority.md` | Decision-authority rule + escalation list (committed, public) |
| `.memory/boss/local-context.md` | Machine-specific boss memory (gitignored) |
| `.memory/boss/local-context.example.md` | Local-memory template |
| `projects/` | Machine-local project workspaces (gitignored; created by setup) |
| `.templates/agents/` | Agent templates: the six role files (scrum-master, product-architect, developer, senior-developer, qa-reviewer, devops-maintainer) and `coordinator.md` (the older orchestrator, for existing projects and re-registration) |
| `.opencode/skills/` | Lobby skills - see **Skills** below |
| `.archives/docs/PROJECT_ANALYSIS.md` | Pre-migration project analysis (human-authored input; local archive, gitignored) |
| `incoming_messages.txt` | Pre-db message log archive (gitignored) |

## Skills

Skills are lobby capabilities an agent session can invoke. They live in
`.opencode/skills/` and grow over time - group this table by area once it stops
fitting on one screen.

| Skill | Purpose |
|---|---|
| `auditing-rules-and-instructions` | Audit a project against its own rules and instructions (staleness, duplication, contradictions) |
| `creating-lobby-projects` | Scaffold a new project: directory, `## Agents-Lobby` pointer, `opencode.json` default agent, orchestrator file |
| `registering-lobby-agents` | Register one agent session into the lobby (dedup check → name → provision → session → registry row → identity message → report) |
| `moving-projects-into-lobby` | Move a project into/out of the `projects/` workstation folder (lock escalation, worktree repair, static-path sweep, session re-bind) |
| `moving-the-lobby` | Move the lobby repo itself to another drive/folder (volume check, nested-repo sweep, worktree gitfile, boss-last session re-bind) |

## Not (yet) supported

Delivery receipts, and a delivery-retry UI (failed *reads* already offer Retry
in the dashboard).
