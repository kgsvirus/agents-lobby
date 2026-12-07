# Kanban task domain - Projects module functionality (design)

Date: 2026-12-07
Audience: the builder of this feature. Read with `AGENTS.md` (repo), `docs/tech-stack.md`
and `docs/migration/architecture.md` for the stack and module rules.

## 1. Intent

The Projects module is today a clickable shell over deterministic sample data
(`web/src/lib/workitems.ts`). The UI is the agreed visualisation; what is missing is
everything behind it. This design gives the module real work items: a task domain the
lobby server owns, an HTTP API agents call, role-based permissions over those
operations, task dependencies, and a Settings surface for tags and role capabilities.

The human keeps reading the board. Agents do the writing. Human write actions in the
UI come later.

## 2. Goals

- Tasks, tags, dependencies, comments and an audit trail persisted in SQLite.
- Agents perform every board operation over HTTP with the principal token they already
  use for `/send`; the server is the sole authority on whether an operation is allowed.
- Role-based capabilities, editable by the human in Settings.
- Task dependencies that block forward movement only, per dependency gate status.
- The board, sidebar and metrics render real data; the sample-data modules are deleted.
- One event stream for the whole app: task events ride the existing bus and SSE feed.

## 3. Non-goals (v1)

- Human write actions in the UI: no drag-and-drop, no create/edit forms, no comments UI.
- Sprints, backlog, velocity, ceremonies.
- Per-transition permissions (role x status), task ownership scoping.
- Manual reordering of cards, cross-project dependencies.
- Project-level current phase; the aggregated ALL board.
- The Office module.
- Token provisioning for agents (out of scope: the same token as `/send` is assumed).

## 4. Anti-goals

- Task data must never depend on chat rows or sessions.
- No rule may be enforced only by the UI; the API rejects what is not allowed.
- Agents never edit policy: permissions and tags are human-writable only.
- No second event bus, no parallel activity store.
- No silent data loss: a tag in use cannot be deleted, and every mutation leaves a row.

## 5. Constraints

- Existing stack: Fastify + TypeScript server, Drizzle migrations applied at startup,
  Next.js static export for the UI, shadcn/Base UI components (D26, D37, D39).
- SQLite stays (single writer, local single-user app).
- Policy files are not agent-editable (D29). The role capability matrix is policy and
  follows the same rule; the difference is that it lives in the database and is written
  through human-authenticated endpoints only.
- Auth modes are unchanged: identity (bearer principals + browser cookie), shared-token,
  open. Task endpoints follow the same mode rules as `/send`.
- One server per database.

## 6. Domain model

### 6.1 Ordered vocabularies

Statuses, in board order (index used for comparisons):

| Index | Status |
|---|---|
| 0 | To do |
| 1 | On-going |
| 2 | Ready for testing |
| 3 | Testing |
| 4 | For approval |
| 5 | Done |

Phases, in order (index 0-7): Planning, Requirements, System Design, Implementation
plan, Implementation, Testing, Deployment, Maintenance.

Both lists live in the server domain and are exposed to clients through
`GET /api/tasks/meta`. The web app stops carrying its own copy.

### 6.2 `tasks`

| Column | Type | Rules |
|---|---|---|
| `id` | integer PK autoincrement | shown as `#<id>` |
| `project` | text not null | folder name from `projects/`; no FK |
| `phase` | integer not null | 0-7, immutable in v1 |
| `title` | text not null | 1-200 chars |
| `description` | text null | free text |
| `assignee` | text null | agent name; null = unassigned |
| `status` | text not null | one of the six; create always starts at `To do` |
| `tag_id` | integer null | FK `tags(id)` |
| `external_ref` | text null | optional caller-supplied idempotency key |
| `created_at`, `updated_at` | text ISO | `updated_at` on every mutation |

Unique index on `(project, external_ref)`, plain rather than partial: SQLite treats
NULLs as distinct, so tasks without an `external_ref` do not collide.
Column order in a board column is `created_at ASC`; there is no `position` column in v1.

### 6.3 `task_dependencies`

| Column | Type | Rules |
|---|---|---|
| `task_id` | integer not null | the blocked task |
| `depends_on_task_id` | integer not null | the gate task |
| `gate_status` | text not null default `Done` | one of the six statuses |

Primary key `(task_id, depends_on_task_id)`. Both tasks must be in the same project.
No self-dependency, no cycles (checked on write).

A dependency is **satisfied** when the gate task's status index is greater than or
equal to `gate_status`'s index. The gate is evaluated at move time only; nothing is
retro-frozen when a gate task moves backwards.

### 6.4 `task_events`

One table for the audit trail and comments.

| Column | Type | Rules |
|---|---|---|
| `id` | integer PK autoincrement | |
| `task_id` | integer not null | |
| `actor` | text not null | principal name |
| `actor_kind` | text not null | `human` / `boss` / `agent` |
| `kind` | text not null | `created` / `moved` / `updated` / `assigned` / `commented` / `dependency_added` / `dependency_removed` / `dependency_changed` |
| `field` | text null | for `updated` / `dependency_changed` |
| `old_value`, `new_value` | text null | serialised values |
| `body` | text null | comment text (`commented` only) |
| `ts` | text not null | ISO |

`commented` rows are immutable; editing a comment is out of scope.

### 6.5 `tags`

`id` integer PK, `name` text not null unique. Seeded with spec, ui, api, docs, qa,
infra. Rename is safe (references are by id). Delete is refused with
`409 tag_in_use` while any task references it.

### 6.6 `role_permissions`

`role` text, `capability` text, primary key `(role, capability)`.
Capabilities: `read`, `create`, `update`, `assign`, `move`, `comment`.

Seeded matrix (a starting point the human edits in Settings):

| Role | Capabilities |
|---|---|
| `human` | all six |
| `boss` | all six |
| `coordinator` | all six |
| `scrum-master` | all six |
| `product-architect` | read, create, update, comment |
| `developer` | read, update, move, comment |
| `qa-reviewer` | read, update, move, comment |
| `devops-maintainer` | read, move, comment |

An agent whose role is absent from the matrix has no capabilities (fail closed).
A role-less agent has no capabilities. The caller's role comes from the registry
(`agents.json`), never from the request - same rule as the peer allowlist.

## 7. Rules

1. **Actor** is derived from the authenticated principal, never from a body field.
2. **Every mutation** writes its `task_events` row, its task row and its bus event in
   one transaction (`EventBus.transaction` on the shared sqlite handle).
3. **Moves**: `to_status` must be a valid status; `expected_status` must equal the
   task's current status or the request fails with `409 status_conflict` (details carry
   the current status). Backward moves are allowed; only forward moves are gated by
   dependencies.
4. **Dependency gate** on a forward move: if any parent's status index is below its
   `gate_status` index, refuse with `409 blocked_by_dependency`, details
   `{ blockers: [{ task_id, status, gate_status }] }`. All blockers are listed.
5. **Permissions**: the required capability is checked before the dependency gate; a
   refusal is `403 missing_capability` with `{ capability }` in details.
6. **Create** always produces `status = "To do"` and one `created` event, plus one
   `dependency_added` event per parent.
7. **Update** accepts `title`, `description`, `tag_id`, `assignee` only; `status` and
   `phase` are not updatable. One `updated` row per changed field (`assignee` writes an
   `assigned` row). **`assignee` requires the `assign` capability, on `PATCH` and on
   `POST /api/tasks` alike** - the other fields require `update`. A role that can create
   but not assign creates unassigned tasks (product-architect).
8. **Read** operations need the `read` capability like any other.
9. **Validation at the boundary**: unknown project, unknown task, unknown status, phase
   out of range, cycle, cross-project dependency, duplicate `external_ref` are all
   refusals with specific codes; nothing is written.
10. **Delete** is ownership-scoped, not capability-scoped: the caller may delete a task
    it created (the actor of the task's earliest `created` event), and the human or boss
    may delete any task; anyone else gets `403 not_task_creator`. A task without a
    `created` event is human/boss-only. Deleting removes both dependency directions, the
    task's `task_events` rows and the task row in one transaction, and each task that
    depended on it receives a `commented` event with body
    `Dependency #<id> '<title>' deleted by <actor>; this task is no longer gated by it.`
    plus its `task.commented` bus event.

## 8. HTTP API

Errors use the shared envelope `{ error: { code, message, details? } }`.
Codes used by the task routes: `human_only`, `missing_capability`,
`not_task_creator`, `validation_error`, `task_not_found`, `project_not_found`,
`tag_not_found`, `status_conflict`, `blocked_by_dependency`, `duplicate_ref`,
`dependency_cycle`, `dependency_project_mismatch`, `tag_in_use`, `duplicate_tag`,
`immutable_role`.

Auth follows the chat routes' three modes, so a fresh clone still shows a working board:

| Mode | Who the caller is | Capabilities |
|---|---|---|
| identity | bearer principal or browser cookie; role from the registry | from `role_permissions` |
| shared-token | the shared token is the human (as `/api/principal` synthesises) | all six |
| open | no principal: actor `local`, kind `human` | all six |

Settings routes require kind `human` in all three modes (in open mode the local operator
is the human by definition).

| Method | Path | Body | Capability |
|---|---|---|---|
| GET | `/api/tasks/meta` | - | read |
| GET | `/api/tasks/counts` | - | read |
| GET | `/api/tasks?project=&phase=&status=&assignee=&tag=` | - | read |
| GET | `/api/tasks/:id` | - | read |
| POST | `/api/tasks` | `{ project, phase, title, description?, assignee?, tag_id?, external_ref?, dependencies?: [{ depends_on_task_id, gate_status? }] }` | create, plus assign when `assignee` is set |
| PATCH | `/api/tasks/:id` | `{ title?, description?, assignee?, tag_id? }` | update, plus assign when `assignee` is in the body |
| POST | `/api/tasks/:id/move` | `{ to_status, expected_status }` | move |
| POST | `/api/tasks/:id/comments` | `{ body }` | comment |
| POST | `/api/tasks/:id/dependencies` | `{ depends_on_task_id, gate_status? }` | update |
| PATCH | `/api/tasks/:id/dependencies/:dependsOnId` | `{ gate_status }` | update |
| DELETE | `/api/tasks/:id/dependencies/:dependsOnId` | - | update |
| DELETE | `/api/tasks/:id` | - | task creator, or human/boss (ownership) |
| GET | `/api/settings/tags` | - | human principal only |
| POST | `/api/settings/tags` | `{ name }` | human principal only |
| PATCH | `/api/settings/tags/:id` | `{ name }` | human principal only |
| DELETE | `/api/settings/tags/:id` | - | human principal only |
| GET | `/api/settings/roles` | - | human principal only |
| PUT | `/api/settings/roles/:role` | `{ capabilities: string[] }` | human principal only |

Response shapes:

- Task list item: `{ id, project, phase, title, description, assignee, status, tag, created_at, updated_at, blocked_by: [{ id, status, gate_status }] }`
  where `blocked_by` lists only unsatisfied parents (empty array otherwise).
- Task detail: the same plus `dependencies: [{ id, gate_status, status }]` and
  `events: TaskEvent[]`.
- `GET /api/tasks/counts`: `{ "<project>": { "phases": number[8], "statuses": { "<status>": number } } }`
  for every project that has tasks (one call feeds the sidebar and the metrics strip).
- `GET /api/tasks/meta`: `{ phases: string[], statuses: string[], tags: Tag[], capabilities: string[] }`
  (capabilities = the caller's).
- `GET /api/settings/roles` returns one row per role in the union of the eight
  known roles, the stored matrix rows and the registry's roles (capabilities `[]`
  when a role has no stored rows), so a role emptied through `PUT` stays visible and
  can be granted again; `PUT` upserts a row. `human` is immutable - always all six,
  `PUT` refused with `409 immutable_role` - so the board cannot be locked out of
  itself. `boss` is editable.

`external_ref` duplicate returns `409 duplicate_ref` with the existing task id.

## 9. Events (existing bus)

New event types registered in `server/src/shared/schemas/events.ts` and derived into
`server/src/shared/types/events.ts`:

- `task.created` `{ taskId, project, phase, status, actor }`
- `task.moved` `{ taskId, from, to, actor }`
- `task.updated` `{ taskId, field, actor }`
- `task.dependency_added` `{ taskId, dependsOnTaskId, gateStatus, actor }`
- `task.dependency_changed` `{ taskId, dependsOnTaskId, gateStatus, actor }`
- `task.dependency_removed` `{ taskId, dependsOnTaskId, actor }`
- `task.commented` `{ taskId, actor }`
- `task.deleted` `{ taskId, project, phase, title, actor }`

They ride the existing `events` table and SSE feed with no changes to the transport.
The board, a future Office module and any other consumer subscribe; none of them may
read task tables directly.

## 10. Frontend

- New `web/src/lib/tasks.ts`: types + fetch helpers, mirroring `lib/api.ts` style.
- Delete `web/src/lib/workitems.ts` (seed counts, titles, tags, statuses) and
  `web/src/lib/phases.ts`; vocabularies come from `/api/tasks/meta`.
- `FlowBoard`: renders real items and columns from meta; a card shows its tag and a
  `Blocked by N` badge when `blocked_by` is non-empty; counts per column are real.
  No drag, no click-through, no forms.
- `ProjectDetail`: metrics from `/api/tasks/counts` (phases, work items) plus the
  existing chat-derived agents count and last-activity stamp - that source does not
  change; the two disabled header buttons stay disabled.
- `ProjectsSidebar`: per-phase counts from the same counts call.
- Settings dialog (from the rail's settings menu, next to Connection...): two sections,
  Tags (add / rename / delete with the in-use refusal surfaced) and Roles (capability
  checkboxes per role). Human principals only; open mode counts as the human, so the
  entry is reachable in a fresh clone and hidden for any other principal.
- The ALL row keeps its current behaviour (not an aggregated board) - explicitly out
  of scope.
- The board is **live**: the Projects module subscribes to the existing SSE feed
  (`/api/events`) and, on any `task.*` event for the current project, refetches the
  visible task list and the counts. No optimistic local mutation, no per-card patching -
  the server response is the only source. Bursts coalesce into one refetch. The
  subscription only runs while the module is visible (Chat stays mounted; Projects
  mounts per selection) and resumes with one refetch when it opens.
- Read failures keep the existing pattern: last good data + Retry. One banner, not two:
  when the app-level offline banner is showing, the board suppresses its own failure
  line, and the app-level Retry refetches meta, counts and the visible list. A
  list-only failure still gets the board's own Retry.
- No edit or delete affordance in v1: humans act through the API, and the agent
  templates are the only documented write path.

## 11. Server structure

- New module `server/src/modules/tasks/` with `domain` (statuses, phases, gate logic,
  cycle detection, capability resolution - pure), `application` (TaskService),
  `infrastructure` (repository on the raw better-sqlite3 handle, like
  `ChatMessageRepository`, so writes can join `EventBus.transaction`),
  `presentation` (thin Fastify routes).
- Settings endpoints live in the same module (they are task-domain policy) under
  `/api/settings/*`, guarded by principal kind `human`.
- Wired in `server/src/app.ts` alongside the chat/agents/projects modules; principal
  middleware reused from `api/middleware/peer-auth.ts`.
- Drizzle tables added to `server/src/infrastructure/database/schema.ts`; migration
  generated with drizzle-kit (`0007_*`), additive only, applied at startup.

## 12. Agent instructions

- `.templates/agents/*.md` (coordinator, scrum-master, product-architect, developer,
  qa-reviewer, devops-maintainer) gain one **byte-identical** section
  "Task board operations": base URL, the same principal token as `/send`, the endpoint
  list, and the rules (capabilities come from your role; forward moves need satisfied
  dependencies; always send `expected_status`; use `external_ref` when retrying a
  create).
- Each file additionally carries one line naming that role's capabilities and when it
  acts (scrum-master splits plans into tasks and sets dependencies; developer moves its
  own work forward; qa-reviewer moves out of Testing; and so on).
- `PROTOCOL.md` is unchanged: it governs lobby messaging, not board operations.

## 13. Testing

- Domain unit tests: gate satisfaction by index, forward-only gating, cycle detection,
  capability lookup (unknown role, role-less agent).
- Route tests with `app.inject()` on a temp database: create, move, blocked move
  (409 + blockers), stale `expected_status` (409), missing capability (403), duplicate
  `external_ref` (409), tag delete in use (409), settings human-only (403 for agents).
- Event tests: each mutation publishes exactly one bus event and one task event, in the
  same transaction (rollback leaves neither).
- Migration test: startup against a pre-0007 database applies cleanly.
- Web: component test for the blocked badge and the counts-driven sidebar with mocked
  fetches; a live-update test that one `task.*` event causes exactly one refetch, that a
  burst coalesces, and that a hidden module refetches nothing; keep the existing suite
  green.

## 14. Calls made in this design (review these while reading)

| Call | Why |
|---|---|
| No priority, no due date | Not in any mockup; added when the workflow needs them |
| Tags as a table, editable in Settings | Human asked for it; enum would need a code change per tag |
| Tag delete refused while in use | Prevents silent data loss |
| One `task_events` table for comments + audit | One shape, one query path |
| No `position` column, `created_at` ordering | No reorder op exists in v1 |
| `phase` on the task, immutable | The board is per phase; re-phasing is not a v1 action |
| Create always starts at `To do` | One predictable entry point |
| Project referenced by name string, no FK | Projects are folders; no sync problem |
| Capabilities, not per-transition permissions | 6 roles x 6 statuses is unusable; refine when the workflow exists |
| Permission matrix in the DB, human-only writes | Needs a Settings UI; D29 satisfied by principal-kind guard |
| Actor from the token, never the body | Otherwise agents can spoof each other |
| Auth modes extended to tasks (open = local human, shared-token = human) | A fresh clone must still show a working board |
| `assign` gates `assignee` on create and update; `update` gates the rest | Otherwise `assign` is dead and the seeded matrix lies |
| `human` role immutable, `boss` editable | Removing the human's own capabilities is a lockout path |
| Last-activity metric stays chat-derived | It measures project traffic, not board edits |
| Optional `external_ref` | Cheap protection against duplicate creates on retry |
| Task delete is creator-only (or human/boss); dependents are told in a comment | Preserves the record in `task.deleted` while removing the rows |
| ALL row unchanged | Aggregated board is its own design |
| No drag-and-drop, no human write UI | Human actions come later, by explicit decision |
| Board updates live from the existing SSE feed, refetch only | Watching agents work is the module's purpose; patching cards locally would invent a second source of truth |

## 15. Deferred (recorded so it is not re-litigated)

Sprints and backlog (the sprint axis); human write actions in the UI; per-transition
permissions and ownership scoping beyond task delete; card reordering; cross-project
dependencies; project-level current phase; the aggregated ALL board; the Office module.

### 15.1 Known gaps left after the whole-branch review (do not rediscover)

- **No UI affordance for edit or delete.** Humans act through the API; a per-card delete
  button is the obvious next human-action step.
- **`move` is read-check-write**, so two processes on one DB could last-write-wins. The
  spec mandates one server per DB; a conditional `UPDATE ... WHERE status = ?` would
  remove the class entirely.
- **`#duplicateRef` matches a driver message substring** (a `shortcut:` comment records
  it); switch to the driver's constraint metadata on an upgrade.
- **Whitespace-only titles and comments are accepted**; `update({})` is a silent no-op.
- **List reads run one dependency query per card** (N+1) - fine at current scale.
- **Settings dialog polish**: Escape inside a rename input closes the dialog and drops
  the draft; refusal text is not announced (`aria-live` missing); the two loads share a
  `Promise.all` so a partial failure drops the successful half; delete has no confirm.
- **The role slug pattern is narrower than the registry's** (`_` allowed there, not in
  `PUT /api/settings/roles/:role`), so such a registry role can be listed but not edited.
- **Chart of coverage gaps**: no rollback test (rollback leaves neither row nor event),
  no App-level test for the module-refetch dependency.
- **`web/test/use-messages.test.ts` flakes** under full parallel runs on the base branch
  too; it passes in isolation. Investigate before it hides a real regression.

## 16. Known fragility

- Gate comparison assumes the six statuses stay one ordered line. A `shortcut:` comment
  belongs in the gate function: the moment statuses become parallel lanes or skip
  backwards, index comparison must be replaced by explicit transition rules.
- Agent token provisioning is unchanged and assumed to work; if an agent cannot present
  its token, no board operation is possible - that is a refusal to report, not to work
  around.
