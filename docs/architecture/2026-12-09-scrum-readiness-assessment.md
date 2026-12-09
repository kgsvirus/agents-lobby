# Agents-Lobby - Scrum Readiness and Architecture Assessment

Date: 2026-12-09
Scope: repository `E:\DEVELOPMENT\AI\PROJECTS\Agents-Lobby`, branch `main`, HEAD `21d4051`
Mode: investigation only. No source, schema, migration, config, agent-instruction or data change.
The only file created is this report.

Evidence marks:

- **[F]** verified fact: read from the current source, the live database, or a live endpoint today.
- **[A]** assumption or inference, stated as such.
- **[R]** recommendation.
- **[DECISION]** requires the human's approval before any implementation.

Method: three parallel read-only sweeps of the actual repository (backend and schema, frontend and UI,
runtime, auth and events), each returning file:line evidence; plus read-only probes of the running
lobby on `127.0.0.1:3005` and of `.data/dev.db` through a separate read-only connection. The December 9
audit was used as a starting reference and cross-checked, not trusted.

## 0. Corrections to the audit and to the task prompt (read this first)

### 0.1 Where the audit is stale or incomplete

- **[F] The audit's "56 commits unpushed" is history.** Everything is pushed; `origin/main` equals
  local at `21d4051`, 0 ahead / 0 behind. The audit itself was amended to say so.
- **[F] The audit missed the missing index on `task_events.task_id`** (`schema.ts:130-140`). It matters
  now: every task detail and every sprint report reads events by task, and there is no index.
- **[F] The audit missed a second, stale database** at `server/.data/dev.db` (7 of 9 migrations, no
  task tables). It is not the live store, but it is a trap for anyone who runs a script from `server/`.
- **[F] The audit understated the isolation gap.** Not only is `tasks.project` a string; the task
  store's by-id operations (`findById`, `update`, `move`, `delete`, dependency reads and writes,
  event reads) are **not project-scoped at all** (`task-repository.ts:64`). Any caller with the
  capability can act on a task in another project if it knows the id. List, counts, create and
  dependency-same-project are the only scoped paths.
- **[F] `GET /api/projects` requires the `read` capability**, so a role-less agent cannot list
  projects, while `BOARD.md:191` describes it as "readable". Documentation bug.

### 0.2 Where the request prompt rests on wrong premises

1. **"Eight SDLC phases per project" - no.** Phases are a `tasks` column (`tasks.phase`, 0-7,
   immutable). A project has no phase state; the task spec deferred "project-level current phase"
   (`docs/superpowers/specs/2026-12-07-kanban-task-domain-design.md` section 15).
2. **"Project workspaces" - not yet.** There is a Projects module: registry sidebar, per-project
   accordion, one flow board per phase. There is no project workspace route, no tabs, no per-project
   page, and the URL never carries the selection (`web/src/App.tsx:26-43`).
3. **"Agent registry and project-agent associations" - a string, not a relationship.** `agents.json`
   carries `project`; it is mirrored as `agents.project` and validated against nothing. There is no
   FK, joins, or per-project membership record (`schema.ts:85-100`).
4. **"Each project's Scrum Master" - not expressible today.** `role_permissions` is global: a role has
   the same capabilities in every project. An agent has exactly one global role. Per-project role
   binding does not exist in the model.
5. **"Canonical worktree policy" - no such named policy exists.** What exists is the migration
   runbook's "canonical worktree" (the repo root running the live server and `.data/dev.db`) and the
   agent briefs' `using-git-worktrees` requirement for feature work. The rule to respect: build in a
   worktree, never disturb the live root or its database.

### 0.3 Verified state today

**[F]** Live reads on 3005 at assessment time: 3 registered projects, **0 tasks**, 0 task events,
0 dependencies, 722 messages, 722 events, 10 mirrored agents, 39 role permissions, 6 tags, 9 applied
migrations. `journal_mode = delete` (rollback journal, not WAL). No foreign keys and no CHECK
constraints exist in any table.

**[F]** Because the board is empty, the schema is additive-only, and no external consumer depends on
task internals, this is the cheapest migration window the project will ever have.

---

## 1. Executive Summary

**[F]** Agents-Lobby is a working coordination hub: chat relay over OpenCode sessions, a human-curated
project registry, a complete Kanban task domain, role-based capabilities, one event stream, and a
single-page dashboard. It is not a Scrum platform. It has no backlog, no sprints, no planning
lifecycle, no reporting, no presence, and no way for the board to reach an agent.

**[F]** The three structural facts that decide this assessment:

1. **The board is one-way.** The prompt port is called only by the chat module
   (`chat-service.ts:517,713,803,887`). Task routes write rows and publish SSE and nothing else.
   Assignment is a silent column write. An agent learns about work only when a human or the boss
   sends it a message.
2. **Identity is a name string, and it is inconsistently scoped.** `tasks.project` and `agents.project`
   are text with no FK; by-id task operations ignore the project entirely.
3. **There is no reliability floor.** `/api/health` is `return {status:'ok'}` with no DB read
   (`api/routes/health.ts:4-6`); there is no supervisor, no backup automation, and an idle 22-hour
   process lost its SQLite handle and died while health stayed green.

**[A]** A Scrum workflow built on that base would automate planning on top of a system that cannot
reliably deliver work to the agents it schedules, cannot guarantee that a task id belongs to the
project the caller thinks, and can go silently dead. Planning is not the bottleneck; delivery and
durability are.

**[R] Recommendation, in one line:** build a small planning bounded context (backlog items, sprints,
sprint membership) that reuses the task board as its execution layer, put the reliability floor in
first, and make board-to-agent notification a deliberate, deduplicated, event-driven capability rather
than an orchestration engine.

**[R] What not to build:** no `backlogs` table, no `tasks.sprint_id` dual path, no per-transition
permission matrix, no capacity enforcement, no automated sprint close, no scheduler, no ceremony
screens beyond two text records, no burndown before three real sprints exist.

**[A] Effort shape** (not a commitment): reliability floor 1-2 days; planning schema and API 3-5 days;
sprint board and report 2-3 days; minimal backlog write UI 3-5 days; notification bridge 1-3 days;
presence 1 day; tests throughout. The largest single risk is not any of these: it is starting the
planning work before the reliability floor, because a sprint that runs on a dead DB is worse than no
sprint at all.

---

## 2. Verified Current Architecture

### 2.1 Shape

**[F]** TypeScript monorepo, modular monolith, one process, one SQLite file.

| Layer | Path | Responsibility |
|---|---|---|
| API | `server/src/api/{routes,middleware,plugins}` | HTTP routes, caller and credential hooks, error envelope, SSE, `/ui` static serving |
| Modules | `server/src/modules/{chat,agents,projects,tasks}` | domain / application / infrastructure / presentation per module |
| Integration | `server/src/integrations/opencode` | HTTP client, prompt port, session event stream, session resolution |
| Infrastructure | `server/src/infrastructure/{config,database,events,registry}` | zod config, drizzle + migrations, event bus, `agents.json` reader |
| Web | `web/src` | Next.js 15 static export (`basePath: /ui`), React 19, Tailwind 4, Base UI, one page |

**[F]** Composition root `server/src/app.ts` builds the DB, runs migrations, seeds, wires services and
registers `healthRoutes, chatRoutes, agentsRoutes, projectsRoutes, tasksRoutes, eventsRoutes, uiRoutes,
boardRoutes` (`app.ts:179-252`). Entry `server/src/server.ts` loads config and listens on
`127.0.0.1:3005`.

**[F]** Frontend routing is a single page (`web/src/app/page.tsx`) with module state
`'chat' | 'projects' | 'office'` (`App.tsx:27`), a 60 px rail, a swapped sidebar, a breadcrumb, and a
detail pane. No router, no URL state, no deep links.

### 2.2 Database inventory (all 11 tables)

**[F]** `better-sqlite3` (synchronous) + `drizzle-orm`, one connection per process, `busy_timeout`
5000 ms, rollback journal, no pool.

| Table | Columns | Constraints |
|---|---|---|
| `messages` | id, ts, sender, receiver, body, session_id, message_id, capture_suppressed, delivery_state | PK id; unique `(message_id, sender)`; indexes `(receiver,id)`, `(sender,id)` |
| `bookmarks` | consumer, last_seen_id | PK consumer; **unused by code** (1 stale row) |
| `events` | id, type, payload, ts | PK id autoincrement; no retention, no pruning |
| `projects` | name | PK name; mirror of `agents.json` grouping, rebuilt on registry sync |
| `registered_projects` | id, name, path, created_at, created_by | PK id; unique name; unique path |
| `agents` | name, project, session, ordinal | **no PK** (rowid-keyed, duplicates allowed); rewritten per sync |
| `tasks` | id, project, phase, title, description, assignee, status, tag_id, external_ref, created_at, updated_at | PK id; unique `(project, external_ref)`; no default on `status` (repository hardcodes `To do`) |
| `task_dependencies` | task_id, depends_on_task_id, gate_status | PK pair; no FK; no extra index |
| `task_events` | id, task_id, actor, actor_kind, kind, field, old_value, new_value, body, ts | PK id; **no index on task_id** |
| `tags` | id, name | PK id; unique name |
| `role_permissions` | role, capability | PK pair |

**[F]** No table declares a foreign key or a CHECK constraint. Referential integrity is service code
only. `task_events` carries both the audit trail and the comments (a comment is
`kind='commented'` with a body).

### 2.3 API surface (verified, 18 task routes plus the rest)

**[F]** Open (no credential): `GET /api/health`, `/api/events`, `/api/agents`, `/api/messages`,
`/api/last-activity`, `/api/auth-mode`, `/api/local-projects`, `POST /webhook`, `GET /ui(/*)`,
`GET /board.md`.

**[F]** Credentialed: `GET /api/tasks`, `/api/tasks/counts`, `/api/tasks/meta`, `/api/tasks/:id`;
`POST /api/tasks` (200, not 201), `/api/tasks/:id/move`, `/api/tasks/:id/comments`,
`/api/tasks/:id/dependencies`; `PATCH /api/tasks/:id`, `/api/tasks/:id/dependencies/:dependsOnId`;
`DELETE /api/tasks/:id`, `/api/tasks/:id/dependencies/:dependsOnId`; settings tags and roles
(human only); `GET /api/projects` (needs `read`), `/api/projects/available` (human),
`POST /api/projects` (201), `DELETE /api/projects/:id` (204).

**[F]** Details that will shape new endpoints:

- `POST /api/tasks` returns **200**, while `POST /api/projects` returns 201. Inconsistent.
- `GET /api/tasks?project=unknown` returns `[]`, not 404, while create returns `404
  project_not_found`. List is a filter, create is a write check.
- Move requires `expected_status`; a mismatch is `409 status_conflict`. Forward means higher status
  index; backward and same-status are allowed; there is no transition allow-list and no maximum jump
  (`To do -> Done` is legal if gates pass).
- Delete is creator-only (or human/boss); it is not a capability.
- The capability matrix is global per role and seeded: human, boss, coordinator, scrum-master get all
  six; product-architect gets read/create/update/comment; developer and qa-reviewer get
  read/update/move/comment; devops-maintainer gets read/move/comment.

### 2.4 Realtime and identity

**[F]** One `EventBus` persists every event into `events` and fans out after commit, in id order.
`GET /api/events` is open, streams SSE, replays rows after `Last-Event-ID`, starts fresh connections at
the head, and sends a `lobby.checkpoint` frame. Event types: `message.created`,
`agent.status_changed` (declared, **never published**), `project.updated` (declared, **never
published**), and the eight `task.*` types.

**[F]** Auth modes: `identity` (principals in `.data/peer-auth.json`, browser cookie sessions),
`shared-token`, `open`. Current mode is identity. Per-agent tokens are read once at startup and
compared constant-time; rotation needs a restart. `/api/connect` and `/api/disconnect` are
loopback-only with a DNS-rebinding guard and a required `x-lobby-connect` header.

### 2.5 Agent runtime

**[F]** An agent is one OpenCode session. Outbound: `POST /api/session/{id}/prompt`
`{text, delivery:'queue'}`. Inbound: the adapter consumes OpenCode's event stream; the session
resolver maps session id to actor. Only the boss's own turns are archived as chat rows; an agent's
session text is not a lobby message (`PROTOCOL.md:104-112`). There is no agent-side SDK.

**[F]** The prompt port has exactly four call sites, all in the chat module. The tasks, projects,
agents and events modules never call it.

### 2.6 Reliability posture

**[F]** No supervisor, no container, no CI, no scheduled backup, no log rotation, no lint, no coverage.
`setup.mjs --fix` can copy `.data/messages.db` manually; it does not touch `.data/dev.db` and is not
scheduled. No `SQLITE_IOERR` handling or retry exists; only `SQLITE_BUSY` is retried (in the ingest
path). Graceful shutdown is implemented and correct (flush buffers, close bus, close SQLite).

---

## 3. Existing Capability Inventory

| Area | Status | Evidence |
|---|---|---|
| Chat relay | Implemented, mature | send, fan-out, archive, turn capture, echo suppression, idempotency, delivery states, reconciliation, SSE catch-up |
| Agent registry | Implemented, read-only | `agents.json` re-read per request; SQLite mirror; `GET /api/agents`; no CRUD, no presence, no enable/disable |
| Project registry | Implemented | human-only add/remove, candidate discovery, duplicate 409, task-create validation, removal blocked while tasks exist |
| Task board | Implemented, complete for its scope | phases, six statuses, gates, cycles, comments, events, counts, meta, delete-with-notify, idempotent create, capability checks, SSE |
| Task board UI | **Read-only** | flow board per phase; no create, edit, assign, move, comment, detail, drag |
| Settings | Implemented | tag CRUD, global role matrix, single Save, human-only gate |
| Office | Placeholder | renders "Coming soon"; no API call |
| Backlog | **Absent** | no table, no route, no UI; `phase` is the only planning axis |
| Sprints | **Absent** | no table, no route, no UI; deferred in the task spec, section 15 |
| Reporting | **Absent** | counts only; no history, no burndown, no velocity, no sprint outcome |
| Agent delivery of board work | **Absent** | prompt port has no tasks call site |
| Presence | **Absent** | `agent.status_changed` declared but never published; no runtime state endpoint |
| Orchestration | Absent by design | no scheduler, no auto-assignment, no state machine across sessions |

**[F]** The board's read-only nature is deliberate, not unfinished: the task spec records "no
drag-and-drop, no human write UI" as a decision (`...design.md` section 14). Scrum changes that
calculus, because grooming a backlog is a human act that has no API client today.

---

## 4. Scrum Readiness Assessment

### A. Product backlog

**[F] Absent.** There is no entity that can exist without a task. Estimation, ordering, acceptance
criteria, item type and history have no home. Today a "backlog item" can only be a task in phase 0,
which is wrong on three counts: it has no status lifecycle independent of execution, it cannot spawn
several tasks, and deleting a mis-phased task destroys its history.

**[A] Readiness verdict: build it, but as items, not as a "backlog" container.**

### B. Sprint management

**[F] Absent.** No sprint table, no membership, no goal, no dates, no capacity, no history. The word
"sprint" appears only in agent briefs and docs. `phase` cannot serve as a sprint: it is per task,
immutable, and orthogonal to time-boxing.

**[A] Readiness verdict: build it as a first-class entity with a strict lifecycle and at most one
active sprint per project.**

### C. Sprint execution against the eight phases

**[F]** A task carries exactly one phase, fixed at create. A backlog item that needs design,
implementation and testing therefore becomes two or three tasks with dependency edges, not one
multi-phase task. That is the current model and it works: gates are status-based, so a design task
gated at `Done` correctly blocks the implementation task.

**[A] The model to keep:** item -> many tasks, each task one phase, dependencies carry the phase
order. Do not introduce multi-phase tasks. A sprint aggregates tasks across phases; the phase board
remains the flow view.

**[A] Sprint scope must be derived from items, not from tasks.** If a task could join a sprint
directly, the system would have two ways to express the same fact and would eventually disagree with
itself.

### D. Ceremonies

| Ceremony | Needs application support now | Why |
|---|---|---|
| Refinement | No dedicated screen | Item edits plus comments and chat are enough |
| Sprint planning | Yes, as an action | Start a sprint, then schedule items; needs API and a minimal UI |
| Daily scrum | No | Chat plus task comments; a standup table would be ceremony theatre for agents |
| Sprint review | Yes, as one record | Outcome text plus the item outcome report |
| Retrospective | Yes, as one record | Notes and action items; action items become backlog items |

**[R]** Two text records and one planning action; nothing else. Any per-ceremony screen with
attendance or timers is vanity.

### E. Monitoring and reporting

**[F] Absent.** Counts by phase and status exist; nothing is time-based or historical.

**[A] Useful:** committed vs completed items, blocked tasks, scope changes during the sprint,
carryover, per-item cycle time, and a burndown reconstructed from `task_events`. All are derivable
from rows the system already writes, except sprint association.

**[R] Reject as vanity at this scale:** velocity as a target, burnup, cumulative flow diagrams,
"completion rate" without scope context, story-point forecasting. With one human and a handful of
agents, the honest metrics are counts and dates.

### F. Agent coordination

**[F]** The office is organizational, not operational: registry roles, briefs, an addressing
allowlist, and a capability matrix. Nothing in code coordinates work. The board cannot reach an
agent. Presence is unknowable.

**[A] Readiness verdict: this is the largest gap between "Scrum board" and "agents doing Scrum". A
backlog without assignment delivery produces a beautiful board that nobody works from.**

---

## 5. Missing Capability Matrix

| Capability group | Today | What is actually needed | Reuse | Verdict |
|---|---|---|---|---|
| Backlog items | none | item entity independent of tasks, with type, estimate, AC, order, lifecycle | new tables; task board UI patterns | P1 build |
| Prioritization | none | stable ordering per project | new `position` column | P1 build |
| Item refinement | none | edit fields; mark ready | item PATCH | P1 build |
| Acceptance criteria | none | one text field, required to mark ready | item column | P1 build |
| Estimation | none | optional integer points per item | item column | P1 build |
| Item dependencies | task dependencies exist | item-level ordering is not needed; task gates cover execution | existing gates | **do not build** |
| Item history | none | audit of status/estimate/schedule changes | new `backlog_item_events` or none | P2, decide |
| Sprints | none | entity with number, name, goal, dates, lifecycle | new tables | P1 build |
| Sprint membership | none | items scheduled per sprint, history preserved | `sprint_items` with removal timestamps | P1 build |
| Capacity | none | optional number for display only | sprint column | P1, no enforcement |
| Sprint completion | none | explicit action with carryover | service transaction | P1 build |
| Sprint cancellation | none | explicit action returning open items | same transaction | P1 build |
| Sprint history | none | rows are immutable after completion; report derived | queries | P1 build |
| Task-item link | none | one nullable column on tasks | `tasks.backlog_item_id` | P1 build |
| Sprint board | phase board exists | board filtered by sprint across phases | FlowBoard with a new filter | P1 build |
| Sprint report | counts exist | committed/completed/carried/blocked/scope changes | derived query | P1 build |
| Review and retro | none | two text records per sprint | one `sprint_notes` table | P1 build |
| Presence | none | busy/idle/last-seen from the OpenCode stream | runtime map + endpoint | P2 build |
| Assignment delivery | none | notify an agent when work is assigned to it | event + prompt bridge | P2 build (first) |
| Blocker notification | none | notify assignee when a gate blocks or unblocks it | same bridge, narrow triggers | P2 build |
| Escalation to boss | chat exists | an explicit escalation action | `/send` convention or one route | P2, decide |
| Approval gate | move capability only | separation of duties before `Done` | new `approve` capability | P1 build |
| Human write UI (backlog) | none | create, edit, order, schedule items | new dialogs and list | P1 build |
| Human write UI (tasks) | none | create, edit, comment, move | deferred by decision | P2, decide |
| Presence UI | none | roster with state | Projects > Agents tab | P2 build |
| Burndown | none | derived from events and sprint membership | report endpoint | P3 |
| Velocity / forecasting | none | only after three real sprints | report | P3, optional |
| Activity timeline | none | per project, per item, per sprint | events tables | P3 |
| Event retention | none | cap or age policy for `events` | one sweep | P3 |

---

## 6. Proposed Domain Model

### 6.1 The shape I recommend

```
registered_projects (id, name, path)
   |
   +-- backlog_items (project_id, title, type, status, estimate, position, AC, ...)
   |      |
   |      +-- sprint_items (sprint_id, backlog_item_id, added_at, removed_at)
   |      |      |
   |      |      +-- sprints (project_id, number, goal, dates, status)
   |      |
   |      +-- tasks.backlog_item_id  (nullable)
   |             |
   |             +-- task_dependencies (existing)
   |
   +-- sprints (one active at a time, enforced by a partial unique index)
```

**[R] Entities:**

| Entity | Fields (minimal) | Rules |
|---|---|---|
| `backlog_items` | id, project_id, title, description, acceptance_criteria, type, status, estimate, position, created_by, created_at, updated_at | type in feature/enhancement/bug/debt/research; status in open/ready/done/dropped; position unique per project |
| `sprints` | id, project_id, number, name, goal, start_date, end_date, status, capacity_points, created_by, created_at, started_at, completed_at | number unique per project; status in planned/active/completed/cancelled; one active per project |
| `sprint_items` | sprint_id, backlog_item_id, added_at, added_by, removed_at, removed_by | at most one open membership per item; removal is history, not deletion |
| `sprint_notes` | id, sprint_id, kind, body, author, actor_kind, created_at | kind in review/retro |
| `tasks` | add `backlog_item_id` (nullable) | task and item must share a project |

**[R] Not entities:** a "product backlog" row (it is a projection of items by project), a "sprint
backlog" row (it is `sprint_items` where `removed_at` is null), a "commitment" row (it is the sum of
estimates), a "carryover" row (it is a new membership in the next sprint).

### 6.2 Why items are not tasks

| Requirement | As a task today | As an item |
|---|---|---|
| Exists before execution | forced phase 0, fake status | natural |
| Spawns several phase tasks | must clone, loses the parent | one item, many tasks |
| Independent lifecycle | shares the six move statuses | open/ready/done/dropped |
| Estimation and ordering | no columns | first-class |
| Historical record | delete loses the trail | drop, never delete |

**[A]** A task subtype or a `kind` flag on `tasks` would avoid one table but reintroduce every problem
above: the board would have to filter pseudo-tasks out of every query, gates would have to refuse
them, and the task lifecycle would carry states it does not use.

### 6.3 Sprint lifecycle

```mermaid
stateDiagram-v2
    [*] --> planned
    planned --> active: start (goal, dates, >=1 ready item)
    planned --> cancelled
    active --> completed: complete (open items carried or dropped)
    active --> cancelled: cancel (open items returned)
    completed --> [*]
    cancelled --> [*]
```

- **[R]** `start` requires a goal and at least one scheduled item; it refuses with a named error
  otherwise.
- **[R]** At most one `active` sprint per project, enforced by a partial unique index on
  `(project_id) WHERE status = 'active'`, not only by service code.
- **[R]** `complete` never auto-moves tasks. It records the outcome, leaves the sprint rows immutable,
  and closes membership: each open item's membership gets `removed_at`, and the action optionally
  creates memberships in the next planned sprint (carryover).
- **[R]** No time-based auto-close. A scheduler that closes sprints would be the first step toward the
  orchestration engine the request explicitly wants to avoid.

### 6.4 Where phases sit

**[F]** Phases stay on tasks, unchanged. **[R]** A sprint view groups by status and optionally by
phase; it never reinterprets phase as time.

### 6.5 Item status rules

- `open`: created or returned; editable; not schedulable.
- `ready`: groomed; requires acceptance criteria and type; schedulable. Setting `ready` is an explicit
  act (a minimal Definition of Ready).
- `done`: accepted. Requires all linked tasks `Done` or an explicit override by a human or boss.
- `dropped`: abandoned; refused while the item is in an active sprint (remove it first).

**[A]** This keeps Definition of Ready honest without a checklist table, and prevents the most likely
failure mode in an agent office: an agent starting vague work because the item was vague.

---

## 7. Proposed Database Relationships

### 7.1 Tables and constraints

**[R]** New migration `0009` (planning tables) and `0010` (task link and capability), additive only.

| Table | Constraint | Why |
|---|---|---|
| `backlog_items` | FK `project_id -> registered_projects(id) ON DELETE RESTRICT` | identity is the registry row |
| | unique `(project_id, position)` | deterministic order |
| | index `(project_id, status)` | list and counts |
| `sprints` | FK `project_id -> registered_projects(id) ON DELETE RESTRICT` | same |
| | unique `(project_id, number)` | human-readable sprint identity |
| | partial unique `(project_id) WHERE status='active'` | one active sprint |
| | index `(project_id, status)` | history lists |
| `sprint_items` | FK `sprint_id -> sprints(id) ON DELETE CASCADE` | membership dies with the sprint only if the sprint is deleted; sprints are never deleted |
| | FK `backlog_item_id -> backlog_items(id) ON DELETE RESTRICT` | item history preserved |
| | PK `(sprint_id, backlog_item_id)` | no duplicates |
| | partial unique `(backlog_item_id) WHERE removed_at IS NULL` | one open membership |
| `sprint_notes` | FK `sprint_id -> sprints(id) ON DELETE CASCADE` | notes belong to the sprint |
| `tasks` | add `backlog_item_id INTEGER NULL REFERENCES backlog_items(id) ON DELETE SET NULL` | link, never cascade a task delete |
| | index `(backlog_item_id)` | report queries |
| `task_events` | index `(task_id, id)` | the missing index the audit missed |

**[A]** SQLite cannot add a column with a foreign key by `ALTER TABLE`? It can: `ALTER TABLE ... ADD
COLUMN` supports `REFERENCES` when the column is nullable and no default is set. The task link
therefore needs no table rebuild.

**[F]** Partial indexes are supported by the bundled SQLite, so "one active sprint" and "one open
membership" are database facts, not conventions.

### 7.2 Identity: the project id question

**[F]** `tasks.project` and `agents.project` are text; `registered_projects` has an integer id. New
planning rows must not repeat that mistake.

**[DECISION] D-A: do not migrate `tasks.project` to `project_id` now.** Reasons:

- **[A]** The migration itself is free today, but the code change is not: every task query, the
  counts aggregation, duplicate-ref lookup, project deletion guard, wire serialization and all tests
  use the name. Paying that cost now buys only a rename feature that does not exist.
- **[A]** Integrity is already protected: create validates registration, project removal is refused
  while tasks exist (`projects-service.ts:112`), and dependency edges are same-project.
- **[R]** Instead: new tables use `project_id`; the task-item link enforces same-project in the
  service; record the trigger that forces the migration ("a project rename or cross-project linking
  becomes a requirement"), so it is a documented decision, not an oversight.

**[DECISION] D-B: do not add a tasks-to-project FK without the id refactor.** A FK needs the id
column; adding the column while keeping the name creates two identities.

### 7.3 Transactions and concurrency

**[F]** All task mutations already run inside `EventBus.transaction` (`BEGIN IMMEDIATE`), so rows,
task events and bus events commit together and fan out after commit. That is the right pattern and
the planning module must copy it, not invent a second one.

**[R]** Rules for new writes:

- Sprint start/complete/cancel: one transaction covering sprint status, membership changes (and
  carryover inserts), notes if provided, and the emitted events.
- Item scheduling: one transaction checking the item is `ready`, the sprint is `planned` or `active`,
  the project matches, the item has no open membership, and `position` is set.
- Position changes: one transaction resequencing affected rows; a swapped order is not worth
  optimistic locking.
- Sprint completion must be idempotent-safe: completing an already completed sprint is a 409 naming
  the current status, not a second completion.

### 7.4 History

**[F]** `task_events` records task-level history and is returned by task detail. Sprints and items need
the same property.

**[R]** Minimum viable history:

| Fact | Where it lives |
|---|---|
| Item created, edited, marked ready, dropped | `backlog_items.updated_at` plus `events` rows (`backlog_item.created`, `.updated`, `.status_changed`) |
| Item scheduled, removed, carried | `sprint_items` timestamps and who did it |
| Sprint started, completed, cancelled | `sprints` timestamps plus `events` rows (`sprint.started`, `.completed`, `.cancelled`) |
| Task work and comments | existing `task_events` |

**[A]** A dedicated `backlog_item_events` table is only justified if item-level audit becomes a
requirement; the global `events` table already stores every published fact and can be queried.

---

## 8. Proposed API Changes

### 8.1 New endpoints

All require a principal and a capability, use the existing error envelope, and are project-scoped.

| Route | Capability | Body / notes |
|---|---|---|
| `GET /api/backlog?project=&status=&type=` | `read` | ordered by position, with open sprint membership |
| `POST /api/backlog` | `create` | `{project, title, description?, type, estimate?, acceptance_criteria?}` -> 201 |
| `PATCH /api/backlog/:id` | `update` | item fields and `status`; `ready` requires AC and type |
| `POST /api/backlog/:id/move` | `update` | `{position}`; resequences within the project |
| `DELETE /api/backlog/:id` | creator or human/boss, and only when never scheduled and no linked task | soft-drop is preferred via PATCH |
| `GET /api/sprints?project=` | `read` | all sprints, newest first, with counts |
| `POST /api/sprints` | `plan` | `{project, name, goal?, start_date?, end_date?, capacity_points?}` -> 201 |
| `PATCH /api/sprints/:id` | `plan` | name, goal, dates, capacity while `planned` |
| `POST /api/sprints/:id/start` | `plan` | requires goal and at least one scheduled item; 409 otherwise |
| `POST /api/sprints/:id/complete` | `plan` | `{outcome, carryover_to_sprint_id?}` |
| `POST /api/sprints/:id/cancel` | `plan` | `{reason}`; returns open items to the backlog |
| `POST /api/sprints/:id/items` | `update` | `{backlog_item_id}`; schedule |
| `DELETE /api/sprints/:id/items/:itemId` | `update` | remove membership (sets `removed_at`) |
| `GET /api/sprints/:id` | `read` | sprint, items (with outcome per item), tasks in scope, notes, counts |
| `GET /api/sprints/:id/report` | `read` | derived: committed/completed/carried/dropped, tasks by status, blocked, scope changes, cycle times |
| `POST /api/sprints/:id/notes` | `comment` | `{kind: "review" or "retro", body}` |
| `GET /api/office/presence` | `read` | agent -> busy/idle/unknown + last activity |

### 8.2 Changes to existing endpoints

| Endpoint | Change | Compatibility |
|---|---|---|
| `POST /api/tasks` | accept optional `backlog_item_id`; validate same project | additive |
| `PATCH /api/tasks/:id` | accept `backlog_item_id` (null to unlink) | additive |
| `GET /api/tasks` | accept optional `sprint` and `backlog_item` filters | additive |
| `GET /api/tasks/counts` | optional `sprint` scope | additive |
| `PATCH /api/tasks/:id` | **allow `phase` to change** | **[DECISION] D-C** |
| `POST /api/tasks/:id/move` | to `Done` from `For approval` requires `approve` | **[DECISION] D-D** |
| `GET /api/tasks/meta` | include `approve` in the capability list | additive; template and `BOARD.md` update |
| `GET /api/projects` | document the real requirement (`read`), or relax to any principal | doc fix either way |

**[R] D-C rationale:** `phase` is the one immutable field that has no correctness reason to be
immutable. Gates are status-based, so moving a task between phase lanes changes presentation, not
semantics. Today the only remedy for a mis-phased task is delete and recreate, which destroys its
event history. Agents will mis-phase work; the cost of the current rule is real and the cost of
allowing the change is one PATCH branch. Recommend allowing it for any caller who may `update` the
task.

**[R] D-D rationale:** with `move`, a developer can move its own work from `For approval` to `Done`.
In an agent office that is self-approval by construction. A seventh capability (`approve`) seeded to
human, boss and qa-reviewer closes it with one constant, one seed row, one check in the move
service, and one line in the client capability list.

### 8.3 Error vocabulary

**[R]** Extend the existing codes, do not invent a second envelope:

| Code | Status | When |
|---|---|---|
| `sprint_conflict` | 409 | start/complete/cancel on a sprint whose status forbids it; details carry the current status |
| `sprint_not_ready` | 409 | start without a goal or without a scheduled item; details name what is missing |
| `item_not_ready` | 409 | scheduling an item whose status is not `ready` |
| `item_in_other_sprint` | 409 | scheduling an item with an open membership elsewhere; details name the sprint |
| `item_has_tasks` | 409 | deleting an item that has linked tasks |
| `item_in_active_sprint` | 409 | dropping an item while its membership is open |
| `project_mismatch` | 409 | item, sprint and task project disagree |

**[F]** The existing envelope, `AppError`, and error handler already carry `details`, so this adds no
machinery.

---

## 9. Proposed UI/UX Changes

### 9.1 Information architecture

**[F]** Today: rail (Chat/Projects/Office), swapped sidebar, one detail pane, no URL state.

**[R]** Keep the rail and the Projects module; add a workspace inside the Projects detail pane. Tabs
as client state first; hash routes (`#/p/<project>/backlog`) later, because the app is a static export
and the current design has no router.

```
Projects
  sidebar: ALL | project -> phases (flow board only) | Manage
  detail tabs:
    Overview   (existing metrics + sprint status card)
    Backlog    (new; ordered list, create/edit, mark ready, schedule)
    Sprints    (new; list, create, start, complete, cancel, report)
    Flow board (existing FlowBoard, optional sprint filter)
    Agents     (new; roster, role, capabilities, presence)
    Activity   (later; project event feed)
```

**[A]** "Product Backlog" and "Sprints" are separate tabs on purpose: backlog grooming is per item and
sprints are per time box; merging them produces the worst screen in every project tool.

### 9.2 Backlog interface (minimum)

- Ordered list grouped by status (`ready` first, then `open`, with `done`/`dropped` collapsed).
- Row: position handle or up/down buttons, title, type badge, estimate, AC presence, sprint badge.
- Create and edit in a dialog: title, description, AC, type, estimate.
- One action per row: mark ready; schedule to sprint; drop.
- **[R]** No drag-and-drop in the first version. Move up/down are buttons, which is cheaper and works
  on touch.

### 9.3 Sprint interface (minimum)

- List of sprints with status, dates, item count, completed count, carryover count.
- Create dialog: name, goal, dates, capacity.
- Detail: goal, dates, committed vs completed, blocked list (read from tasks), scope changes, notes.
- Actions: Start (disabled with the reason it cannot start), Complete (carryover choice), Cancel
  (reason).
- Report is the same detail with numbers; no chart before P3.

### 9.4 Reuse and preservation

| Existing piece | Reuse |
|---|---|
| `FlowBoard` | sprint filter prop; columns already come from API statuses |
| Counts and meta | extend, do not replace |
| Settings dialogs | pattern for the create/edit dialogs; one Save per dialog |
| SSE refetch pattern | subscribe the new views to `sprint.*` and `backlog_item.*` events |
| Breadcrumb | add the tab name; deep links later |
| Offline banner | reuse as is |

### 9.5 What not to build yet

- No per-ceremony screens, no calendar, no Gantt, no drag-and-drop, no task write UI (still deferred
  by decision), no charts before P3, no mobile-specific layout beyond the existing `md` breakpoint
  behavior.

**[A] Scope warning:** the backlog tab is the **first human write surface** in the product. It is not
a small add-on to a read-only board; it needs optimistic update handling, validation messages, empty
states, and tests. Budget it as its own feature, not as polish on the board.

---

## 10. Agent Coordination Requirements

### 10.1 What exists

**[F]** Agents act only when prompted by chat. The board is a passive record. Presence is unknown.
There is no retry, no acknowledgement, and no way to tell a working agent from a dead session.

### 10.2 What is essential, and in what order

| Capability | Essential for a real sprint | Shape | Deferral risk if skipped |
|---|---|---|---|
| Presence (busy/idle/last seen) | Yes, first | runtime map from the OpenCode event stream; `GET /api/office/presence` | the human cannot tell a stuck agent from a thinking one |
| Assignment notification | Yes | event-driven prompt, deduplicated, narrow triggers | the board schedules work nobody starts |
| Blocker notification | Yes, after assignment | same bridge, triggers: gate blocks a forward move, gate unblocks a task | agents retry blindly or stall silently |
| Sprint start/complete notification | Optional | same bridge, one message per sprint | agents find out at the next chat |
| Escalation to boss | Yes | existing `/send` convention plus a documented rule | silent stalls |
| Human approval request | Yes | existing `/send` to `human` | no approval path for edge cases |
| Automated task updates | No | agents already PATCH/move; no server-side automation | none now |
| Auto-assignment | No | would need matching, capacity, retry; orchestration engine | none |
| Sprint completion detection | No | a manual action plus a readiness query | none |
| Agent failure recovery | No | presence staleness flag; no reassignment | work stalls, visible |

### 10.3 The notification design (the one place to be careful)

**[A]** This is the only new capability with a runaway cost mode: a naive implementation prompts
agents on every board event, agents reply, replies become messages, and the office burns tokens in a
loop.

**[R] Rules:**

1. **Trigger list, not subscriptions.** Notify only on: task assigned to you; a forward move refused
   because of a dependency you own; a task you own unblocked; sprint started with items assigned to
   you; an explicit escalation addressed to you. Nothing else.
2. **One prompt per event id.** Persist a delivery row (`notification` with `event_id`, `agent`,
   `sent_at`, `state`) or reuse the event id as the dedupe key in an outbox table. A retry must never
   send twice.
3. **Composition root wiring.** The tasks module publishes `task.assigned` and friends; a notifier
   subscriber in `app.ts` maps agent name to session and calls the existing prompt port. The tasks
   module must not depend on the prompt port directly.
4. **Advisory identity.** The prompt prefix must not claim authority. Add `Board:` to `PROTOCOL.md` as
   advisory, like `Peer <name>:`, and state that only `Human:`/`Boss:` carry authority. Do not reuse
   `Boss:` for a server-generated message.
5. **Fail soft.** A failed prompt is logged and the notification is left unsent; the agent still has
   the board contract. Never retry in a tight loop.
6. **No replies to the bridge.** The notification says "check the board", not "reply to this".
   Reports continue through `/send` to the boss.
7. **Off switch.** One config flag (`LOBBY_NOTIFY=off|on`) so the human can stop the office
   immediately without a redeploy.

**[A]** Cost and loop risk are the reason this is P2, not P1. The safety rules are cheap; proving them
in a live office is not.

### 10.4 Presence semantics

- **[R]** `busy` while an OpenCode turn is active for the session (the adapter already sees turn
  start and idle); `idle` when last activity is older than the turn grace window; `unknown` when the
  session has never been seen since startup.
- **[F]** The typing tracker is chat-only and ephemeral; do not overload it.
- **[R]** Presence is runtime state, never persisted, and is recomputed empty on restart. Do not
  write it to the database; stale presence is worse than none.

### 10.5 Per-project Scrum Master

**[DECISION] D-E: per-project role binding.** Options:

1. **No per-project roles.** One global role per agent; "a project's scrum master" is a convention in
   `agents.json`. Cheapest, and sufficient while each project has one office.
2. **Project membership table** (`project_agents(project_id, agent_name, role)`) with capability
   resolution per project. Correct, but it touches every capability check and the settings UI.
3. **Hybrid:** global role stays the default; a per-project override table wins when a row exists.

**[R]** Option 1 for the MVP, with one added rule: a caller acting on a task must be a member of that
task's project (by `agents.json` project, human/boss exempt). That closes the cross-project write
hole without inventing a second role system. Revisit if a second human or a shared agent across
projects appears.

---

## 11. Reliability and Security Considerations

### 11.1 Reliability findings that block autonomous execution

| # | Finding | Evidence | Recommendation | Priority |
|---|---|---|---|---|
| 1 | Health does not touch the DB | `api/routes/health.ts:4-6` | keep `/api/health` as liveness (always reachable, no business logic) and add `GET /api/ready` that runs `SELECT 1` with a short timeout and returns 503 with a named reason; the supervisor probes readiness | P0 |
| 2 | No supervisor | no pm2/nssm/service/script in repo | Windows service (nssm) or a watchdog task with restart and backoff | P0 |
| 3 | No backup of the live DB | `setup.mjs` copies `messages.db` only, unscheduled | daily `backup()`/`VACUUM INTO`, keep 7, verify integrity, off-volume | P0 |
| 4 | No single-instance guard | README rule only | lock file with pid and start time; refuse second instance on the same DB | P0 |
| 5 | Stale handle kills the process silently | audit section 0 | supervisor plus DB-aware health turns this into a restart | P0 |
| 6 | Tokens read at startup only | `config/index.ts:188` | stat the file per request or watch it; reload on mtime change | P1 |
| 7 | No `SQLITE_IOERR` handling | grep finds none | optional: on IOERR, log and exit so the supervisor restarts | P1 |
| 8 | One flaky test, 3 tsc errors | `use-messages.test.ts`, `tasks-client.test.ts` | fix both before adding tests, so green means green | P0 |
| 9 | No CI, no coverage, no lint | repo | at minimum a pre-push script: `tsc`, `vitest`; coverage later | P1 |
| 10 | `events` never pruned | `bus.ts` has no prune | policy at P3; do not prune before reporting needs history | P3 |

**[R] Ordering:** items 1-5 and 8 before any planning work. They are small, independent, and they
convert every later failure from "silent death" to "restart and continue".

**[A]** Journal mode: keep rollback journal. WAL would improve reader concurrency, but it adds `-wal`
and `-shm` files to every backup and recovery path, and the observed failure was a stale handle, not
lock contention. The single-writer model is correct at this scale.

### 11.2 Security

| Topic | Today | Assessment |
|---|---|---|
| Token isolation | every agent runs as the same OS user and can read all tokens | accepted risk, documented; must be revisited before any non-loopback bind |
| Read endpoints | `/api/messages`, `/api/agents`, `/api/events`, `/ui` are open | acceptable on loopback; a single `LOBBY_HOST` change would expose them |
| `/webhook` | open, archives a caller-supplied `from`, prompts nobody | harmless today; with board notifications it must never become a trigger |
| Cross-project writes | by-id task operations ignore project | **[F]** real hole; fix with the membership rule (D-E) or project scoping |
| Self-approval | `move` permits `For approval -> Done` by the author | **[F]** quality hole; fix with `approve` (D-D) |
| Audit trail | `task_events` complete; sprint actions would have none | add `events` rows for every sprint and item action from day one |
| New endpoints | n/a | capability checks at the service floor, author from token, project from the row |

**[R]** Do not add a second authorization system. Capabilities plus the project membership rule cover
Scrum; a per-project permission matrix would repeat the "6 roles x 6 statuses is unusable" mistake the
task spec already rejected.

### 11.3 Testing strategy for the new work

**[F]** Existing conventions: vitest, `buildApp` + `inject`, temp-file SQLite per test, direct
store-level tests for repository behavior, migration parity test, no e2e.

**[R]** Follow them exactly:

- Route tests per new endpoint, including every refusal code and capability check.
- Service tests for lifecycle: start without goal, start without items, second active sprint, complete
  with carryover, cancel, re-complete, schedule a non-ready item, schedule an item already in another
  sprint, project mismatch.
- Index tests: partial unique constraints actually refuse (a test that inserts a second active sprint
  directly through the store).
- Migration test: apply 0009/0010 to a copy of the current schema and assert the existing 722 messages
  and counts are untouched.
- One cross-project write test that fails before the membership rule and passes after.
- Fix the two known test-suite defects first, otherwise new failures hide behind the known ones.

---

## 12. Architectural Alternatives and Trade-offs

| Question | Option A | Option B | Recommendation |
|---|---|---|---|
| Backlog as an entity? | `backlogs` table per project | projection of `backlog_items` | **B**; A adds a row with no behavior |
| Item vs task | separate entity (new table) | subtype/flag on `tasks` | **A**; B pollutes every board query and gate |
| Sprint membership | items only, tasks derived | `tasks.sprint_id` as well | **A**; B creates two truths and mismatch bugs |
| Project identity | migrate tasks to `project_id` now | keep name, FK only on new tables | **B now, A on a documented trigger** (D-A) |
| Module placement | new `planning` module | extend `tasks` module | **A**; sprints and backlog are a different lifecycle; the board stays the execution view. The new module may read task rows through a port, not the task repository |
| Ceremonies | dedicated screens | two text records | **B**; screens are ceremony theatre |
| Notification | event-driven prompt with dedupe | polling the board from agents | **A**; polling burns tokens and still cannot reach an idle session |
| Presence | runtime endpoint | registry column written by agents | **A**; a self-reported column is stale and spoofable |
| Approve gate | new capability | hardcode `qa-reviewer` role | **A**; the matrix already exists and stays data-driven |
| Supervisor | nssm Windows service | pm2 | **A** on Windows; pm2's service story is weaker here, and nssm survives logoff |
| Deployment | keep one process, one DB | scale out | **current**; the single-writer constraint is a feature, not a bug at this size |

**[A]** Why a new module and not a tasks extension: the task module already owns board vocabulary,
gates, and capabilities; sprints add a second lifecycle (planned/active/completed) and a second
ordering (position) that the board does not need. Putting them in one module would make the board's
transaction boundary and the sprint's transaction boundary the same file, and they should be able to
evolve separately. The planning module reads tasks through a narrow port (list by item, list by
sprint, counts by status) so the two do not grow into one another.

**[A] Trade-off of the new module:** more wiring in `app.ts`, two services to review, and a real risk
of duplicated capability checks. Mitigate by exporting one `requireCapability` helper from the tasks
domain and reusing it, rather than copying it.

---

## 13. Prioritized Implementation Roadmap

### P0 - Foundation (do before Scrum)

| Feature | Why | Reuse | Backend | DB | Frontend | Deps | Risk | Test |
|---|---|---|---|---|---|---|---|---|
| DB-aware readiness | silence was the outage's worst part | existing route | add `/api/ready`: `SELECT 1`, 503 + reason, 1 s budget; leave `/api/health` as liveness | none | none | none | a slow DB read must not kill liveness; the supervisor probes readiness only | route test with a closed DB |
| Supervisor + restart policy | survive stale handles | OS service | none | none | none | none | double-start; pairs with the lock | manual kill test |
| Daily backup + integrity check | only copy of all history | `setup.mjs` logic | small script, scheduled | none | none | none | copy of a live journal DB; use the backup API | restore into a temp dir and compare counts |
| Single-instance lock | two writers corrupt chat capture | none | lock file with pid; refuse start | none | none | supervisor config | stale lock after a crash; verify pid | start twice, second exits |
| Fix flaky test and 3 tsc errors | green must mean green | existing tests | none | none | fix test typing | none | none | full suite twice |
| Allow `phase` edit (D-C) | agents will mis-phase; delete destroys history | existing PATCH | one field, capability `update` | none | none | none | none | patch tests |

### P1 - Core Scrum

| Feature | Why | Reuse | Backend | DB | Frontend | Deps | Risk | Test |
|---|---|---|---|---|---|---|---|---|
| Planning module skeleton | one home for backlog and sprints | module layout | service, routes, caller adapter | `0009` tables | none | P0 | duplicated capability checks; share the helper | module unit tests |
| Backlog items + ordering | the product axis does not exist | board list patterns | CRUD, move, ready rule | `backlog_items` | Backlog tab | module | ordering churn; resequence in one transaction | route + store tests |
| Sprints + lifecycle | time box and goal | state machine from task statuses | create/start/complete/cancel | `sprints` | Sprints tab | items | two active sprints; partial index | lifecycle tests |
| Sprint membership + carryover | history without loss | dependencies pattern | schedule/remove/carry | `sprint_items` | sprint detail | sprints, items | membership race; single transaction | partial index test |
| Task-item link | connect plan to execution | existing create/update | optional field, same-project | `tasks.backlog_item_id` | board filter | items | project mismatch; service check | create/update tests |
| Sprint board | see execution by time box | FlowBoard | list filter `sprint` | index | filter control | link | cross-phase grouping; group by status only | UI test |
| Sprint report | committed vs done, blockers, scope | counts | derived query | none | detail panel | membership, link | slow N+1; one aggregate query | report test with fixture |
| Review and retro notes | record ceremonies | comments pattern | two text rows | `sprint_notes` | sprint detail | sprints | none | route test |
| Approve capability (D-D) | stop self-approval | capability matrix | new constant + check + seed | 7 seed rows | capability checkbox | none | roles update; seed only when empty today, so a migration seed is needed | move tests per role |
| Minimal backlog write UI | human is Product Owner | dialogs | none | none | dialogs, list | backlog API | first write surface; validation states | UI tests |

### P2 - Agent coordination

| Feature | Why | Reuse | Backend | DB | Frontend | Deps | Risk | Test |
|---|---|---|---|---|---|---|---|---|
| Presence | know who is alive | OpenCode event stream | session state map + endpoint | none | Agents tab | none | state drift; recompute on startup | unit test with fake events |
| Notification bridge | board schedules, agents start | prompt port | notifier subscriber + triggers | `notifications` outbox | none | presence, assignment | loops and cost; trigger list + dedupe + off switch | fake port tests, duplicate event |
| Blocker notifications | stop silent stalls | same bridge | two triggers | same | none | bridge | noise; narrow triggers | event tests |
| Project membership rule (D-E) | close cross-project writes | capability helper | membership check on task actions | none | none | none | human/boss exemption | cross-project refusal tests |
| Task write UI (optional) | human hands-on work | board | none | none | card detail | none | scope creep; defer unless needed | UI tests |

### P3 - Reporting and optimization

| Feature | Why | Reuse | Backend | DB | Frontend | Deps | Risk | Test |
|---|---|---|---|---|---|---|---|---|
| Burndown from events | the only time-based truth we already store | `task_events` | derived series | none | small chart | report | misleading with mid-sprint scope change; annotate | fixture series |
| Velocity, cycle time | planning input after 3 sprints | report | derived | none | list | report | used as a target; label as history only | fixture |
| Activity timeline | project history in one place | `events` | query | index if needed | Activity tab | events | volume | query test |
| Event retention | bound the table | bus | sweep | none | none | backup | pruning breaks old reports; keep >= 90 days | sweep test |
| Coverage tooling | measure before growth | vitest | config | none | none | none | none | n/a |

---

## 14. Feature Dependencies

```mermaid
flowchart LR
  P0["P0 reliability"] --> MOD["planning module"]
  MOD --> ITEM["backlog items"]
  MOD --> SPR["sprints"]
  ITEM --> MEM["sprint membership"]
  SPR --> MEM
  ITEM --> LINK["task-item link"]
  MEM --> BOARD["sprint board"]
  LINK --> BOARD
  MEM --> REP["sprint report"]
  LINK --> REP
  SPR --> NOTES["review / retro"]
  LINK --> NOTIF["assignment notify"]
  PRES["presence"] --> NOTIF
  NOTIF --> BLOCK["blocker notify"]
  REP --> BURN["burndown"]
  REP --> VEL["velocity"]
```

- **[R]** Nothing in P1 depends on the notification bridge; the board and the pressure to notify can be
  reviewed separately.
- **[R]** The report depends on membership and link because both define the denominator.
- **[A]** Burndown without annotated scope changes is worse than no burndown; it is P3 for that reason,
  not for effort.

---

## 15. Risks and Migration Strategy

### 15.1 Risks

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| 1 | Planning work starts before P0 reliability | sprints die with the process | gate P1 behind P0 completion in the same release train |
| 2 | Notification bridge loops or floods | token cost, agent confusion | fixed trigger list, dedupe by event id, off switch, no reply-to-bridge |
| 3 | Two truths for sprint membership | reports disagree with the board | membership only through items; no `tasks.sprint_id` |
| 4 | Project identity drift | a task and item from different projects | same-project service check; membership rule; documented id trigger |
| 5 | Backlog write UI expands into full task CRUD | weeks of UI work, spec creep | ship item create/edit/order/schedule only; task UI stays deferred |
| 6 | Sprint lifecycle races | two active sprints, double carryover | partial unique index, one transaction per action, `expected_status`-style conflicts |
| 7 | `events` growth | slower replay, bigger DB | retention policy at P3, after reporting needs are known |
| 8 | New tables repeat the name-string mistake | future renames break joins | FK to `registered_projects(id)` from day one |
| 9 | Capability checks copied into the new module | divergent authorization | export one helper; review both modules together |
| 10 | No CI lets a broken migration reach the live DB | outage | pre-push script; backup before migrate; migration test on a copy |
| 11 | Ceremony screens creep in | unmaintained UI | two text records only; reject screens in review |
| 12 | Presence drift after restart | wrong "busy" state | runtime only, recomputed empty; UI shows `unknown`, not `idle` |

### 15.2 Migration strategy

**[F]** Migrations are plain drizzle SQL, applied at startup, in a transaction, with a parity test.
There is no down-migration convention.

**[R] Steps for each new migration:**

1. Write the SQL additive-only: `CREATE TABLE`, `CREATE INDEX`, `ALTER TABLE ADD COLUMN`.
2. Add the drizzle schema declaration and generate the snapshot.
3. Run the migration test against a copy of the current DB (722 messages, 3 projects, 0 tasks).
4. Back up `.data/dev.db` with the backup API before starting the server against the real file.
5. Assert after startup: message count unchanged, events head advanced only by the new rows, new
   tables empty.
6. Keep the previous DB copy until the new version has served a full day.

**[DECISION] D-F: rollback policy.** There is no down migration. Recommend documenting the restore
path instead: stop the server, restore the pre-migration copy, start the previous commit. Reason: a
hand-written down migration is untested code executed under stress, and with additive changes the
old code simply ignores the new tables.

**[A]** No data backfill is required for 0009/0010: the board is empty. This is the only reason the
planning schema can be introduced without a compatibility window, and it will not be true again.

---

## 16. Recommended Minimum Viable Scrum Scope

**[R] The smallest set that lets the office run one real sprint end to end:**

- P0 complete: DB-aware health, supervisor, daily backup, instance lock, green test suite, phase edit.
- Backlog items with title, type, estimate, acceptance criteria, order, and `open/ready/done/dropped`.
- Sprints with number, name, goal, dates, one active per project, start/complete/cancel, carryover.
- Schedule items into a sprint; one item at a time in at most one open sprint.
- Link tasks to items; sprint board across phases; board filter.
- Sprint report: committed, completed, carried, dropped, blocked, scope changes.
- Review and retro as two text records.
- Approve capability before `Done`.
- Assignment notification for linked, sprint-scoped work, behind a config flag.
- Presence on the Agents tab.

**[R] Explicitly out of the MVP:** item-level dependencies, capacity enforcement, auto-assignment, auto
completion, burndown, velocity, task write UI, per-project roles, ceremony screens, predictive
anything, multi-user, non-loopback deployment.

**[A]** With this set, one sprint can be planned, worked, reviewed, and reported with evidence, and
every failure mode that matters (dead server, dead agent, blocked work, self-approved work,
cross-project writes) has an answer or a visible signal.

---

## 17. Decisions Requiring Human Approval

| ID | Decision | Recommendation | Why it needs you |
|---|---|---|---|
| D-A | Migrate `tasks.project` to `project_id` now or later | later, on a named trigger | changes every task query and the wire derivation; not reversible in cost |
| D-B | Add a tasks-to-project FK without the id column | no | two identities is worse than one string |
| D-C | Allow `phase` to change after create | yes, for callers with `update` | reverses a recorded v1 decision |
| D-D | Add an `approve` capability for `For approval -> Done` | yes, seeded to human/boss/qa-reviewer | changes who may finish work |
| D-E | Per-project roles now, later, or never | project membership rule now; per-project roles later | changes authorization semantics |
| D-F | Rollback policy for migrations | restore, not down-migration | operational policy |
| D-G | Backlog write UI in P1 | yes, minimal (create/edit/order/schedule) | first human write surface; real scope |
| D-H | Board-to-agent notification bridge | yes, P2, flag-gated, trigger list above | token cost and loop risk are yours |
| D-I | Sprint ownership: who may start/complete | human, boss, scrum-master (`plan` capability) | authority model |
| D-J | Item deletion policy | soft-drop by default; hard delete only for never-scheduled, unlinked items | history vs cleanliness |
| D-K | Presence endpoint and UI | yes, P2 | new runtime surface |
| D-L | Docs: fix `GET /api/projects` capability claim and add `Board:` prefix to `PROTOCOL.md` | yes | agent-facing contract change |
| D-M | Scheduler at all | no | the request explicitly rejects a premature orchestration engine; a scheduler is its first component |

---

## Appendix A. What was verified, and how

- **[F]** Source: all cited files read directly today; three independent read-only sweeps.
- **[F]** Live endpoints: `/api/health` 200, `/api/auth-mode` `identity`, `/api/projects` (3 rows),
  `/api/tasks/meta` (8 phases, 6 statuses, 6 tags, 6 capabilities), `/api/tasks/counts` `{}`,
  `/api/agents` (10 agents with roles), `/api/settings/roles` 403 for a boss token.
- **[F]** Live DB through a second read-only connection: 11 tables, 9 applied migrations,
  `journal_mode delete`, 722 messages, 722 events, 0 tasks, 0 task events, 0 dependencies,
  3 registered projects, 10 agents, 39 role permissions, 6 tags, 1 stale bookmark.
- **[F]** Data anomaly: registered paths mix relative (`projects\TaskFlow`) and absolute forms.

## Appendix B. What was not verified

- **[A]** Which SQLite file the running process holds: the path is env-driven and not logged. The file
  state above comes from an independent read, not from the process.
- **[A]** Whether any OS-level supervision or scheduled backup exists outside the repository. None is
  in the repo.
- **[A]** Runtime pass count of the test suite; counts in this report are static `describe/it` counts
  from source, not a test run.
- **[A]** OpenCode's exact turn-state semantics for the presence design; the adapter's mapping should
  be read before implementing the state map.
