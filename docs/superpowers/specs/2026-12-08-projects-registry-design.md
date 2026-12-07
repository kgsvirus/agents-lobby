# Projects registry - design

Date: 2026-12-08
Status: shipped

## 1. Intent

Today the Projects module's list is the directory listing of `projects/`: every
folder inside it becomes a project row. That is wrong for two reasons the human
hit in practice:

- Build worktrees live as sibling folders. `projects/` holds `TaskFlow` **and**
  `TaskFlow-main-integration`, and the sidebar shows both as separate projects.
- A project that is not under `projects/` cannot appear at all - including the
  lobby repository itself.

The human's words: projects should come from an explicit **Add project** action,
"not just because I added a folder inside \projects then it reflects ... even
this Agents-lobby I can add it there." The list is chosen by hand, once.

## 2. Goals

- The Projects sidebar lists projects the human registered, not folders that
  happen to exist.
- Registering happens from the board: the dead `Add agent` button in the project
  header becomes a live **Add project** button opening a modal of available
  folders.
- Removing a project is possible, behind a confirmation dialog.
- Task creation refuses a project that is not registered, so the board and the
  agents agree on the same set.
- The lobby repository is registered from the start, so the list is never empty.

## 3. Non-goals

- No free-text paths and no server-side folder browser: the candidates are a
  fixed, small set (see section 6).
- No project rename, no reordering, no per-project settings.
- No change to how agents are registered (`config/agents.json`) or to how a task
  stores its project.
- No restyle: the modal uses the existing dialog/button/input primitives.
- No migration of existing task rows: the board has no tasks yet, and a task
  whose project is unregistered simply stays in the database (see section 9).

## 4. Anti-goals

- Silent data loss. Removing a project must never delete tasks or history, and
  must be refused while tasks still reference it.
- Two sources of truth. After this change the registry is the only list the
  module reads; the directory listing survives only as the source of candidates.
- A dead end for humans. The detail header only exists while a project is
  selected, so the sidebar must carry its own entry point - otherwise an empty
  registry leaves no way to add anything.

## 5. Current state (verified)

- `GET /api/local-projects` -> `readLocalProjects(config.projectsDir)`
  (`server/src/modules/projects/infrastructure/local-projects-reader.ts`), a
  `readdir` of non-hidden directories. Registered as a compatibility route
  (decision 2) and covered by `server/test/local-projects.test.ts`.
- `web/src/App.tsx` fetches it into `localProjects` on load and `reloadKey`;
  failures set `readFailures.projects` and feed the global offline banner.
- `ProjectsSidebar` renders one row per name, and
  `agents.filter((a) => a.project === project)` for its agent count/stamp.
- `ProjectDetail`'s header has two disabled buttons, `Open folder` and
  `Add agent`, both `title="Not wired yet"`.
- The task domain takes the list as a dependency:
  `listProjects: () => readLocalProjects(config.projectsDir)`
  (`server/src/app.ts`), used by `TaskService.createTask` to refuse an unknown
  project with `404 project_not_found`. A task stores `project` as a name string,
  and `/api/tasks/counts` is keyed by that string.
- Settings precedent: `tags` and `role_permissions` are SQLite tables written
  only by humans through `/api/settings/*`, guarded by `callerHook` +
  `requireHuman` (`server/src/modules/tasks/application/caller.ts`).

## 6. Candidates ("available to add")

A candidate is one of:

1. an immediate child directory of `projectsDir` whose name does not start with
   `.`, or
2. the lobby repository root (`config.lobbyRoot`, section 8.1).

Candidate name = the folder's basename; candidate path = the folder's absolute
path. Candidates already registered (by path or by name) are excluded.

No heuristic filtering of worktrees: `TaskFlow-main-integration` stays a
candidate and is simply not added. This is the human's decision - manual choice
replaces detection.

The lobby root is both **seeded** at startup (section 8, so it is already
registered on first open, as the human asked) and **available as a candidate
whenever it is not registered** - so removing it is reversible through the modal
rather than through a restart.

## 7. Data model

Migration `0008`, additive:

```sql
CREATE TABLE registered_projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  path TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);
```

**The table cannot be called `projects`.** A `projects` table already exists
(`schema.ts:70`, created by `0002_neat_mordo.sql`) as the agent-project mirror
from `agents.json` - a read-only projection that `AgentMirrorRepository.replaceAll`
deletes and reinserts on startup and on every `/api/agents` read. Creating a
second `projects` table would fail the migration, and sharing the name would let
an agents sync wipe every registered project. The registry is its own table.

- `name` is the task-domain key (`tasks.project`, `agents[].project`). It is
  unique, so two folders with the same basename cannot both be registered.
- `path` is the absolute folder. Unique, so one folder cannot be registered
  twice.
- No foreign key from `tasks.project`: the column already stores a name string,
  and this change does not rewrite task rows. Integrity is enforced by the
  service (create refuses unregistered projects).
- No rename in this version, so `name` is written once.

## 8. Seed and the lobby root path

At startup, after migrations, insert the lobby root **when `registered_projects`
is empty**:

- `name` = the lobby root's basename,
- `path` = `config.lobbyRoot`,
- `created_by` = `'human'`.

One rule, no persisted marker: "seed while empty". Consequences, all intended:

- First open: the lobby repo is registered, as the human asked.
- Remove it while other projects remain: it does not come back on restart, and it
  reappears in `GET /api/projects/available` so it can be added again.
- Remove it as the last remaining project: the next restart reseeds it. That is
  the same rule, not a special case; the empty-board state is recoverable without
  hand-editing the database.

### 8.1 Where the lobby root comes from

`config.lobbyRoot`, derived the way `migrationsFolder()` already resolves its
folder (`server/src/infrastructure/database/client.ts:42-50`): walk up from
`import.meta.url` to the directory holding the server `package.json`, then take
its parent. That is the lobby repository for both `tsx src` and a `dist` build,
and it does not depend on the process cwd - the `dev` script runs with cwd
`server/`, where `resolve(projectsDir, '..')` would wrongly give `server/`.

Overridable with `LOBBY_ROOT` (read through the existing `envSchema`), which is
how tests keep the real repository out of their temp databases.

## 9. API

Module home: `server/src/modules/projects` (an existing module; extend it,
do not create a second one).

| Route | Guard | Behaviour |
|---|---|---|
| `GET /api/projects` | caller with `read` | `[{ id, name, path }]` ordered by name |
| `GET /api/projects/available` | human only | candidates (section 6) minus registered |
| `POST /api/projects` | human only | body `{ name, path }` validated against the candidate set; `409 duplicate_project` on a name/path clash; `404 project_not_found` if the folder is gone |
| `DELETE /api/projects/:id` | human only | `204`; `404 project_not_found` for an unknown id; `409 project_has_tasks` while any task row has `project = name` |

- A candidate whose folder disappeared between listing and POST is a
  `404 project_not_found`, checked by statting the path at write time.
- The delete refusal is the only guard the confirmation dialog needs to explain;
  no other condition blocks it.
- Error envelope and codes follow the existing module (`AppError`,
  `{ error: { code, message, details? } }`). `project_not_found` already exists
  in the task domain; `duplicate_project` and `project_has_tasks` are new.

Reads use the same caller hook and capability resolution as `/api/tasks/meta`, so
the web read must send the principal header and go through the existing
one-shot reconnect helper (`withReconnect`, as the task reads do).

## 10. Effect on the task domain

`app.ts` injects `listProjects: async () => registry names` instead of the
readdir. That single swap makes `createTask` refuse unregistered projects; no
change to task tables, events, or the counts shape.

Counts may still contain keys for unregistered projects (tasks created before the
project was removed are impossible - delete is refused - but a task could exist
for a project removed *after* its tasks were deleted). The sidebar renders only
registered projects; unknown keys are ignored.

## 11. Web behaviour

- `App` fetches `GET /api/projects` into a `projects` list (replacing
  `localProjects`), keeps the last good list on failure, and feeds
  `readFailures.projects` / the global banner exactly as today. The list
  refetches on `reloadKey` and after a successful add or remove.
- `ProjectsSidebar` renders the registered names; the ALL row stays.
- `ProjectDetail`'s header: `Open folder` stays disabled; `Add agent` is
  replaced by a live **Add project** button.
- The sidebar header also carries an **Add project** action, and both open the
  same dialog. This is not redundancy for its own sake: `ProjectDetail` returns a
  header-less placeholder when no project is selected (`ProjectDetail.tsx:70-81`),
  so with an empty registry the detail button does not exist and the board would
  be a dead end. The sidebar header is the only control that is always on screen.
- The modal (`AddProjectDialog`) has two states:
  - **add** - the available candidates, one row each, with an Add action; an
    empty state ("No folders left to add") when everything is registered;
  - **added** - the registered projects with a Remove action, behind a
    confirmation dialog. The confirmation names the project and states that its
    tasks are kept; if the project still has tasks the remove action is disabled
    with the count shown, matching the server refusal.
- Refusals surface as readable text from the error envelope inside the dialog
  (same pattern as the Settings dialog), not as toasts.
- Controls are disabled while their request is in flight.

*Call (mine):* removal lives in the same modal as a second section, rather than
a row-level control - one dialog owns registration, matching how tags and roles
are managed.

## 12. Compatibility

`GET /api/local-projects` and `readLocalProjects` stay untouched: it remains a
guaranteed route (decision 2) and is now the candidate source. Nothing in the web
app calls it after this change, except through `GET /api/projects/available`.

## 13. Constraints

- ASCII punctuation in comments, docs and UI strings (hyphen, `...`).
- No new dependencies.
- Human-only writes, using the existing `requireHuman` guard; open mode counts
  as the human, as the settings routes already do.
- Keep the module layering: domain (pure), application (rules), infrastructure
  (SQL + fs), presentation (thin routes).

## 14. Testing

Server (real sqlite + `app.inject`, temp projects dir):

- the seed registers the lobby root when `registered_projects` is empty, does not
  reseed while another row exists, and reseeds once the table is empty again;
- `LOBBY_ROOT` keeps the real repository out of every test database;
- `GET /api/projects` returns registered rows only, ordered by name;
- `GET /api/projects/available` lists the projects-dir children plus the lobby
  root, hides dotfolders, hides already-registered ones, and returns `[]` when
  everything is registered;
- `POST` adds a candidate; duplicate name or path -> `409 duplicate_project`;
  unknown/folder-gone path -> `404 project_not_found`; a non-candidate path
  (e.g. a nested folder) is refused;
- `DELETE` removes a row and answers `204`; unknown id `404`;
  a project with tasks -> `409 project_has_tasks` and the row survives;
- `createTask` for an unregistered project -> `404 project_not_found`, and for a
  registered one succeeds (this replaces the directory-listing assumption in the
  existing task tests);
- agent token on `POST`/`DELETE`/`available` -> `403 human_only`.

Web (existing render + fetch-stub harness):

- the sidebar renders the registered names, not folder names;
- `Add project` opens the modal and lists candidates, with registered ones
  absent;
- `Add project` is reachable with an empty registry (sidebar header, ALL state);
- adding calls `POST` with the chosen name/path and the sidebar refreshes;
- Remove opens a confirmation; confirming calls `DELETE`; cancelling calls
  nothing; a project with tasks shows the disabled state and the count.

## 15. Deferred

- Rename, reordering, per-project settings, "Open folder" wiring.
- Heuristic worktree detection (` .git` file vs directory) - unnecessary once
  registration is manual.
- Registering a folder outside `projects/` other than the lobby root.
- `tasks.project` as an id with a foreign key.

## 16. Decisions taken while writing this (mine, not the human's)

| Call | Reason |
|---|---|
| Registry in SQLite, not a config file | It is mutable state written from the UI; tags and role permissions already live there |
| Table named `registered_projects`, not `projects` | A `projects` table already exists as the `agents.json` mirror and is rewritten on every registry read |
| Lobby root seeded, and also offered when unregistered | Human said it "should be included in the list"; offering it too keeps removal reversible |
| Seed whenever the table is empty | No marker needed; the empty board is self-healing, and a removed row stays removed while siblings exist |
| `lobbyRoot` from the server package location, `LOBBY_ROOT` override | cwd-relative derivation breaks under the `dev` script (cwd `server/`) and absolute project dirs |
| Add project in the sidebar header as well as the detail header | The detail header vanishes with no selection, so the empty registry would be a dead end |
| `project` stays a name string | An id refactor touches every query, payload and template for no visible gain |
| Removal inside the same modal | One dialog owns registration, like Settings owns tags/roles |
| No heuristic worktree filtering | The human's whole point is manual choice |
