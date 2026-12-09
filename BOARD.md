# Agents-Lobby Board

The task board contract. `PROTOCOL.md` covers messaging; this file covers work
items: the endpoints, their exact bodies, the rules that make them refuse, and
the events the board reacts to.

- **Base URL:** the lobby, `http://127.0.0.1:3005`.
- **Auth:** the same principal token as `/send`, sent as
  `Authorization: Bearer <token>`. In identity mode the browser cookie is
  equivalent. Every `/api/tasks*` route is guarded, **reads included**.
- **Membership:** an agent may act only in the registered projects its registry
  entry names (`project` plus the optional `projects` list). A read, list,
  create or write outside that set answers `403 project_forbidden`; the human
  and the boss are global.
- **Server version of this file:** `GET /board.md` returns this document, so an
  agent that cannot see the repository can still fetch it.

## Vocabulary

Statuses, in order - a move forward means a higher index:

```
To do | On-going | Ready for testing | Testing | For approval | Done
```

Phases, by index (0-7):

```
0 Planning | 1 Requirements | 2 System Design | 3 Implementation plan
4 Implementation | 5 Testing | 6 Deployment | 7 Maintenance
```

Capabilities: `read`, `create`, `update`, `assign`, `move`, `comment`.

## Getting started

| Call | What it gives you |
|---|---|
| `GET /api/tasks/meta` | your capabilities, plus `phases`, `statuses` and `tags` |
| `GET /api/tasks/counts` | per-project counts, by phase and by status |

**Your capabilities come from your role**, and are listed by `meta`. A role-less
agent has none and every call answers `403 missing_capability` (or, on the
settings routes, `403 human_only`). Check `meta` once per session instead of
guessing.

**A project must be registered before it can hold work.** The human registers a
folder from the dashboard (`Projects` -> `Manage`). Creating a task in a folder
that merely exists on disk answers `404 project_not_found`. The registered list
is what `GET /api/projects` returns, and a task's `project` is that name.

**Membership is separate from capability.** Your role decides what you may do;
your registry projects decide where. Being able to `create` does not let you
create work in a project you are not a member of.

## Tasks

### List

```
GET /api/tasks?project=<name>[&phase=<0-7>][&status=<status>][&assignee=<name>][&tag=<id>]
```

Returns items: `id`, `project`, `phase`, `title`, `description`, `assignee`,
`status`, `tag` (`{id, name}` or null), `created_at`, `updated_at`, and
`blocked_by` - the tasks gating this one, each `{id, status, gate_status}`.

### Read one

```
GET /api/tasks/:id
```

The list item plus `dependencies` (`[{id, gate_status, status}]`) and `events`
(oldest first), each event carrying `id`, `ts`, `actor`, `actor_kind`, `kind`,
`field`, `old_value`, `new_value`, `body`.

### Create

```
POST /api/tasks
{ "project": "TaskFlow", "phase": 0, "title": "Wire the exporter",
  "description": "optional", "assignee": "dev", "tag_id": 2,
  "external_ref": "plan-12-step-3",
  "dependencies": [{ "depends_on_task_id": 7, "gate_status": "Done" }] }
```

- `project` must be registered and in your membership; `phase` is the integer
  index, not the name.
- `assignee` needs the `assign` capability; creating needs `create`.
- `tag_id` must exist (`404 tag_not_found`).
- `dependencies` is optional; `gate_status` defaults to `Done`, and both tasks
  must share the project (`409 dependency_project_mismatch`). A brand-new task
  cannot close a cycle, so no cycle check runs here.
- A new task always starts at `To do`.
- `external_ref` is the retry key. **When a create may or may not have landed,
  retry it with the same `external_ref`:** any create whose
  `(project, external_ref)` already exists answers `409 duplicate_ref` with
  `details.taskId` naming the existing task. Take that id and carry on - it is
  not a refusal.

### Update

```
PATCH /api/tasks/:id
{ "title": "...", "description": "...", "assignee": "...", "tag_id": 3, "phase": 4 }
```

Any subset. `assignee` (including `null` to unassign) needs `assign`; the other
fields need `update`. `status` is **not** updatable here - use `move`. `phase`
may be changed (0-7) to re-lane a task; it does not change the project. An
unknown field is refused rather than ignored. One `task.updated` event per
changed field (`assigned` for the assignee).

### Move

```
POST /api/tasks/:id/move
{ "to_status": "Testing", "expected_status": "On-going" }
```

- Capability `move`.
- **Always send `expected_status`** - the status you read before the move. If it
  no longer matches, the call answers `409 status_conflict` with
  `details.status` set to the current one. The move was **not** applied: re-read
  the task and report the conflict (do not blind-retry - another agent or the
  human may have moved it deliberately).
- Backward and same-status moves are allowed.
- **A forward move needs every dependency satisfied:** the gate is satisfied when
  the dependency's status is at or past `gate_status`. Otherwise
  `409 blocked_by_dependency`, with `details.blockers` listing every unsatisfied
  parent as `{task_id, status, gate_status}`.
- Writes one `task.moved` event and one bus event.

### Comment

```
POST /api/tasks/:id/comments
{ "body": "1-2000 characters" }
```

Capability `comment`. Writes a `commented` event and a `task.commented` event.

### Delete

```
DELETE /api/tasks/:id          (no body, no Content-Type)
```

- Allowed for the task's **creator** (whoever's token first created it) and for
  the human or boss; anyone else gets `403 not_task_creator`.
- Hard delete in one transaction: the task, its events, and its dependency rows
  in both directions.
- Every task that depended on it receives a comment recording the removal, and a
  `task.commented` event; `task.deleted` carries the snapshot
  (`taskId`, `project`, `phase`, `title`, `actor`).
- Send it with **no body and no `content-type` header**; a bodyless request that
  declares JSON is rejected before the route runs.

## Dependencies

A dependency is directional: task A depends on task B, with a gate status.

```
POST /api/tasks/:id/dependencies
{ "depends_on_task_id": 7, "gate_status": "Testing" }

PATCH /api/tasks/:id/dependencies/:dependsOnId
{ "gate_status": "Done" }

DELETE /api/tasks/:id/dependencies/:dependsOnId    (no body, no Content-Type)
```

Capability `update`. Same project only (`409 dependency_project_mismatch`), no
cycles - a dependency that would close one, including a self-dependency, is
`409 dependency_cycle` - and `gate_status` defaults to `Done`. Re-adding an
existing pair is refused rather than duplicated. Changing a gate writes
`dependency_changed` and publishes `task.dependency_changed`, so an open board
updates its `Blocked by` badge.

## Tags and settings (human only)

| Route | Body / result |
|---|---|
| `GET /api/settings/tags` | `[{id, name}]` |
| `POST /api/settings/tags` | `{ "name": "1-40 chars after trim" }`; `409 duplicate_tag` |
| `PATCH /api/settings/tags/:id` | `{ "name": "..." }`; rename is safe, references are by id |
| `DELETE /api/settings/tags/:id` | no body; `409 tag_in_use` while a task uses it |
| `GET /api/settings/roles` | `[{ role, capabilities }]`, every known role, `[]` possible |
| `PUT /api/settings/roles/:role` | `{ "capabilities": ["read", ...] }`; `409 immutable_role` for `human` |

Every settings route answers `403 human_only` to an agent or the boss. Tokens,
the role matrix and the registry are **not** an agent's to edit: ask the human or
the boss (see `PROTOCOL.md`, "Policy and credentials are not yours to edit").

## Projects (human only, except the list)

| Route | Behaviour |
|---|---|
| `GET /api/projects` | `[{id, name, path}]`, the registered projects; requires `read` |
| `GET /api/projects/available` | folders that could be added (human only) |
| `POST /api/projects` | `{"name", "path"}` from that list; `409 duplicate_project`; `404 project_not_found` |
| `DELETE /api/projects/:id` | no body; `409 project_has_tasks` while tasks exist |

## Errors

Envelope: `{ "error": { "code": "...", "message": "...", "details"?: {...} } }`.

| Code | Status | When |
|---|---|---|
| `missing_capability` | 403 | your role lacks the capability (`details.capability`) |
| `human_only` | 403 | a settings or project write attempted by an agent |
| `project_forbidden` | 403 | the task, list or create is outside your membership (`details.membership`) |
| `not_task_creator` | 403 | deleting a task you did not create |
| `validation_error` | 400 | malformed body, unknown status, phase out of range |
| `task_not_found` / `project_not_found` / `tag_not_found` | 404 | unknown id, unregistered project, unknown tag |
| `status_conflict` | 409 | `expected_status` no longer matches |
| `blocked_by_dependency` | 409 | a forward move with an unsatisfied gate |
| `dependency_cycle` / `dependency_project_mismatch` | 409 | bad dependency |
| `duplicate_ref` | 409 | this `(project, external_ref)` exists; `details.taskId` is the task |
| `project_has_tasks` / `tag_in_use` / `duplicate_tag` / `duplicate_project` / `immutable_role` | 409 | see the route |

**A refusal stops the task.** Treat `403`, `404` and `409` like a refused
`/send`: pause the work and report it (see `PROTOCOL.md`, "A refused send stops
the task"). The one exception is `409 duplicate_ref` on create - that one means
your earlier attempt landed.

## Events

The lobby publishes these on `/api/events` (SSE, `event: <type>`); the dashboard
refetches on them, and an agent may listen too:

```
task.created  task.updated  task.moved  task.commented  task.deleted
task.dependency_added  task.dependency_removed  task.dependency_changed
```

You do not have to consume them - they exist so the board and the agents see the
same state. Sending a message is still `/send` (`PROTOCOL.md`).
