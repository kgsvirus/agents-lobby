# Projects Registry Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Projects module lists projects the human registered by hand, not every folder inside `projects/`.

**Architecture:** A new `registered_projects` SQLite table (migration 0008) owned by the existing `modules/projects` module: a repository over the raw better-sqlite3 handle, a startup seed, registry rules in `ProjectsService`, and thin routes guarded by the same caller hook and `requireHuman` the task settings use. The task domain's "known projects" dependency switches from a directory listing to the registry. The web app reads the registry, and the board's dead `Add agent` chip becomes a live **Add project** dialog (available candidates, registered list, remove with confirmation).

**Tech Stack:** Fastify + zod, better-sqlite3 + drizzle migrations, React + the existing dialog/button/input primitives, vitest (server: `app.inject` on temp dirs; web: jsdom with a stubbed `fetch`).

**Spec:** `docs/superpowers/specs/2026-12-08-projects-registry-design.md`

## Global Constraints

- ASCII punctuation only in comments, docs and UI strings: `-`, `...`, no typographic dashes or ellipsis characters.
- No new dependencies.
- TDD for every task: failing test, watch it fail, implement, watch it pass, then commit.
- One commit per task, message given in the task.
- The registry table is `registered_projects`; the existing `projects` table belongs to the agents mirror and must not be touched or renamed.
- Writes (`available`, `POST`, `DELETE`) are human-only via `requireHuman`; the read is a `read`-capability route like `/api/tasks/meta`.
- A failed read keeps the last good list on screen and sets the existing failure flag; no second banner.
- Server tests: `npx vitest run server/test/<file>` from the repo root. Web tests: `npx vitest run web/test` from the repo root (`npm test -w web` is broken on this base). Typecheck: `npx tsc -p server/tsconfig.json --noEmit` prints nothing. Web build: `npm run build -w web`. Full suite: `npm test` (`web/test/use-messages.test.ts` is a known intermittent failure; re-run it in isolation).

## Review Focus

Each line names an input or condition no task's happy-path test would otherwise cover; the test that pins it lives in the task noted.

1. **Deleting the last registered project.** The detail header does not render without a selection, so an empty registry must still offer **Add project**. Pinned in Task 8.
2. **A registered folder deleted or renamed on disk.** The row must still render and its board still open (Task 6 renders a registered project whose path does not exist), and adding that vanished candidate must answer `404 project_not_found` (Task 4).
3. **An `/api/agents` read rewrites the agents mirror's own `projects` table** (`AgentMirrorRepository.replaceAll` deletes and reinserts every row). Registered projects must survive it. Pinned in Task 2.
4. **An agent creates a task in a folder that exists under `projects/` but was never registered.** It must be refused with `404 project_not_found`, not silently accepted. Pinned in Task 5.
5. **An agent token on the registry's write routes.** `POST`, `DELETE` and `available` must answer `403 human_only`. Pinned in Task 4.

---

### Task 1: `lobbyRoot` config

**Files:**
- Modify: `server/src/infrastructure/config/index.ts`
- Test: `server/test/config.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `AppConfig.lobbyRoot: string` (absolute path of the lobby repository) and `defaultLobbyRoot(): string`; `envSchema` accepts optional `LOBBY_ROOT`. Later tasks read `config.lobbyRoot`.

- [ ] **Step 1: Write the failing test**

`server/test/config.test.ts` asserts the whole config object with `toEqual`, so this addition changes two existing expectations. In both `toEqual({...})` blocks add:

```ts
lobbyRoot: defaultLobbyRoot(),
```

(import it from `../src/infrastructure/config/index.js`), and add two new cases:

```ts
it('derives lobbyRoot as the parent of the server package root', () => {
  const root = defaultLobbyRoot();
  expect(existsSync(join(root, 'server', 'package.json'))).toBe(true);
  expect(existsSync(join(root, 'package.json'))).toBe(false);
});

it('honours LOBBY_ROOT', () => {
  const dir = tempDir();
  const cfg = loadConfig({ env: { LOBBY_ROOT: dir }, authFile: join(dir, 'absent.json'), peerAuthFile: join(dir, 'absent-peer.json') });
  expect(cfg.lobbyRoot).toBe(resolve(dir));
});
```

Import `existsSync` from `node:fs`, and `join`, `resolve` from `node:path` for the two new cases (the file already imports `join`).

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run server/test/config.test.ts`
Expected: FAIL - `defaultLobbyRoot` is not exported.

- [ ] **Step 3: Implement**

In `server/src/infrastructure/config/index.ts`:

- Add to `AppConfig`, next to `projectsDir`:

```ts
/** Absolute root of the lobby repository (parent of the server package). */
readonly lobbyRoot: string;
```

- Add the exported helper (same walk-up `migrationsFolder()` uses, `server/src/infrastructure/database/client.ts:42-50`):

```ts
/** Walk up from this file to the server package.json, then take its parent.
 *  shortcut: the server package sits directly under the lobby root; holds for
 *  src (tsx) and dist (tsc) runs. An absolute LOBBY_PROJECTS_DIR does not move it. */
export function defaultLobbyRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(dir, 'package.json'))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error('Lobby root not found (no package.json above config)');
    dir = parent;
  }
  return dirname(dir);
}
```

- `envSchema`: add `LOBBY_ROOT: z.string().optional()`.
- Returned config: `lobbyRoot: env.LOBBY_ROOT === undefined ? defaultLobbyRoot() : resolve(env.LOBBY_ROOT),`

Imports: `dirname`, `join`, `resolve` from `node:path`, `existsSync` from `node:fs`, `fileURLToPath` from `node:url`.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run server/test/config.test.ts` then `npx tsc -p server/tsconfig.json --noEmit`
Expected: PASS; tsc silent.

- [ ] **Step 5: Commit**

```bash
git add server/src/infrastructure/config/index.ts server/test/config.test.ts
git commit -m "feat (v1): add the lobby root to config"
```

---

### Task 2: Registry table and repository

**Files:**
- Modify: `server/src/infrastructure/database/schema.ts`
- Create: `server/src/infrastructure/database/migrations/0008_*.sql` (generated) and its snapshot
- Create: `server/src/modules/projects/application/ports.ts`
- Create: `server/src/modules/projects/infrastructure/project-registry-repository.ts`
- Test: `server/test/projects-store.test.ts`

**Interfaces:**
- Consumes: the raw better-sqlite3 `Database` handle, same type `TaskRepository` takes.
- Produces:

```ts
// application/ports.ts - created here; infrastructure and the service both import it
export interface RegisteredProject { id: number; name: string; path: string; }
export interface ProjectCandidate { name: string; path: string; }

// infrastructure/project-registry-repository.ts
export class ProjectRegistryRepository {
  constructor(db: Database);
  all(): RegisteredProject[];                    // ORDER BY name
  names(): string[];
  count(): number;
  byId(id: number): RegisteredProject | null;
  byName(name: string): RegisteredProject | null;
  byPath(path: string): RegisteredProject | null;
  insert(row: { name: string; path: string; createdBy: string; createdAt: string }): number;
  remove(id: number): boolean;                   // true when a row was deleted
}
```

- [ ] **Step 1: Write the failing store test**

`server/test/projects-store.test.ts`, setup copied from `server/test/tasks-store.test.ts` (temp dir, `openDatabase`, `runMigrations`):

```ts
it('round-trips a project and orders the listing by name', () => { /* insert TaskFlow then Agents-Lobby; expect names() -> ['Agents-Lobby', 'TaskFlow'], byId/byName/byPath each return the row, remove(id) deletes it and count() drops */ });
it('refuses a duplicate name or path', () => { /* the second insert throws; count() stays 1 */ });
it('survives an agents-mirror refresh', () => { /* INSERT a row into `projects`, then DELETE FROM projects and reinsert (the replaceAll shape); expect all() to still hold the registered row */ });
```

The third pins Review Focus 3.

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run server/test/projects-store.test.ts`
Expected: FAIL - the repository module does not resolve.

- [ ] **Step 3: Add the table and generate the migration**

In `server/src/infrastructure/database/schema.ts`, beside the existing `projects` table (leave that one alone) with a comment saying it is the human-registered board list:

```ts
export const registeredProjects = sqliteTable('registered_projects', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  path: text('path').notNull().unique(),
  createdAt: text('created_at').notNull(),
  createdBy: text('created_by').notNull(),
});
```

Generate: `cd server; npx drizzle-kit generate --name registered_projects; cd ..`
Expected: one new `0008_*.sql` containing only `CREATE TABLE registered_projects` and its two unique indexes, plus an updated `_journal.json` and `0008_snapshot.json`. Read the SQL and confirm nothing else is emitted.

- [ ] **Step 4: Implement the ports and the repository**

Create `server/src/modules/projects/application/ports.ts` with the two interfaces from the Interfaces block (nothing else), then `server/src/modules/projects/infrastructure/project-registry-repository.ts`, prepared statements built once in the constructor, selecting only `id, name, path` and importing `RegisteredProject` from `../application/ports.js`. `insert` runs `INSERT INTO registered_projects (name, path, created_at, created_by) VALUES (?, ?, ?, ?)` and returns `Number(run(...).lastInsertRowid)`. `remove` returns `run(id).changes > 0`.

- [ ] **Step 5: Run the tests**

Run: `npx vitest run server/test/projects-store.test.ts server/test/migration.test.ts`
Expected: both PASS (the migration test upgrades an older copy through 0008).

- [ ] **Step 6: Commit**

```bash
git add server/src/infrastructure/database server/src/modules/projects/infrastructure server/test/projects-store.test.ts
git commit -m "feat (v1): registered_projects table and repository"
```

---

### Task 3: Seed the lobby root

**Files:**
- Modify: `server/src/app.ts`
- Modify: `server/test/helpers.ts` (`makeConfig` defaults `LOBBY_ROOT` to the temp dir)
- Test: `server/test/projects-seed.test.ts`

**Interfaces:**
- Consumes: `ProjectRegistryRepository` (Task 2), `config.lobbyRoot` (Task 1).
- Produces: at startup, `registered_projects` holds the lobby root whenever the table was empty.

- [ ] **Step 1: Write the failing test**

`server/test/projects-seed.test.ts` - build the app, then read the same database file with `openDatabase` + `ProjectRegistryRepository` and assert `all()`:

```ts
it('registers the lobby root when the table is empty', () => { /* all() -> [{ name: basename(lobbyRoot), path: lobbyRoot }] */ });
it('does not reseed while another project exists', () => { /* delete the seeded row, insert TaskFlow directly, build again -> only TaskFlow */ });
it('reseeds once the table is empty again', () => { /* delete every row, build again -> the lobby root is back */ });
```

Pass `LOBBY_ROOT: <temp dir>` through `makeConfig` so the test never reads the real repository.

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run server/test/projects-seed.test.ts`
Expected: FAIL - `all()` is empty.

- [ ] **Step 3: Implement**

In `server/src/app.ts`, after `runMigrations` and the `projectRegistry` construction:

```ts
// The lobby repo is a project on the board from the first run. Seeding only an
// empty table keeps a human's removal permanent while other rows exist.
if (projectRegistry.count() === 0) {
  projectRegistry.insert({
    name: basename(config.lobbyRoot),
    path: config.lobbyRoot,
    createdBy: 'human',
    createdAt: new Date().toISOString(),
  });
}
```

In `server/test/helpers.ts`, `makeConfig` gains a default `LOBBY_ROOT: dir`, merged before the caller's own env so callers still override.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run server/test/projects-seed.test.ts server/test/tasks-routes.test.ts`
Expected: PASS. Existing task tests are unaffected because the seed adds a row that no task asserts on.

- [ ] **Step 5: Commit**

```bash
git add server/src/app.ts server/test/helpers.ts server/test/projects-seed.test.ts
git commit -m "feat (v1): seed the lobby repo into the registry"
```

---

### Task 4: Registry service and routes

**Files:**
- Modify: `server/src/modules/projects/application/projects-service.ts`
- Modify: `server/src/modules/projects/presentation/routes.ts`
- Modify: `server/src/modules/tasks/infrastructure/task-repository.ts` (add `countByProject`)
- Modify: `server/src/app.ts` (hoist `TaskRepository`, wire the new deps)
- Test: `server/test/projects-routes.test.ts`

**Interfaces:**
- Consumes: `ProjectRegistryRepository` (Task 2), `requireHuman` / `capabilitiesOf` / `Caller` from `server/src/modules/tasks/application/caller.ts`, `callerHook` from `server/src/modules/tasks/presentation/caller.ts`, `config.lobbyRoot`, `config.projectsDir`, `readLocalProjects`.
- Produces:

```ts
// application/projects-service.ts - extends the existing class; imports the two
// interfaces from './ports.js' (created in Task 2)
export class ProjectsService {
  constructor(opts: {
    rootDir: string;                                        // config.projectsDir
    lobbyRoot: string;                                      // config.lobbyRoot
    reader: (dir: string) => Promise<string[]>;             // readLocalProjects
    registry: ProjectRegistryRepository;
    taskCount: (project: string) => number;                 // TaskRepository.countByProject
  });
  listLocalProjects(): Promise<string[]>;                   // unchanged compat route
  list(): RegisteredProject[];
  names(): string[];
  available(): Promise<ProjectCandidate[]>;
  register(caller: Caller, input: { name: string; path: string }): RegisteredProject;
  remove(caller: Caller, id: number): void;
}

// TaskRepository
countByProject(project: string): number;                    // SELECT COUNT(*) FROM tasks WHERE project = ?
```

Routes: `GET /api/projects` (read capability), `GET /api/projects/available`, `POST /api/projects`, `DELETE /api/projects/:id` (all human-only). `ProjectsRoutesOptions` gains `principals`, `sessions`, `authToken`, `roleOf` (the four `tasksRoutes` already takes) and `matrix: () => Readonly<Record<string, readonly Capability[]>>`.

- [ ] **Step 1: Write the failing route tests**

`server/test/projects-routes.test.ts`, setup copied from `server/test/tasks-delete.test.ts` (temp registry, peer-auth file, `mkdirSync(`${projectsDir}/TaskFlow`)`, `mkdirSync(`${projectsDir}/Extra`)`, `makeConfig(dir, { LOBBY_REGISTRY_PATH, LOBBY_PROJECTS_DIR: projectsDir, LOBBY_ROOT: dir }, ...)`), with `auth('tok-human')` / `auth('tok-dev')`. Remember the seed exists, so the lobby root is already a row.

```ts
it('lists registered projects, not folders', async () => { /* GET -> names sorted incl. the seeded lobby root; 'Extra' absent */ });
it('offers the projects-dir children and the lobby root, minus registered ones', async () => { /* also mkdir `.hidden`; available -> ['Extra', 'TaskFlow'] paths under projectsDir, no dotfolder, lobby root absent because it is seeded */ });
it('adds a candidate from the projects dir', async () => { /* POST { name: 'TaskFlow', path: `${projectsDir}/TaskFlow` } -> 201; GET now includes it */ });
it('refuses a duplicate name or path', async () => { /* same POST twice -> 409 duplicate_project */ });
it('refuses a path that is not a candidate', async () => { /* nested subdir path -> 404 project_not_found */ });
it('refuses a candidate whose folder disappeared', async () => { /* rmSync the folder, POST -> 404 project_not_found */ });
it('removes a project', async () => { /* DELETE TaskFlow id -> 204; GET no longer lists it */ });
it('refuses to remove a project that has tasks', async () => { /* create a TaskFlow task, DELETE -> 409 project_has_tasks, details { tasks: 1 }, row survives */ });
it('refuses an unknown id', async () => { /* DELETE 9999 -> 404 project_not_found */ });
it('keeps the write routes human-only', async () => { /* tok-dev on available/POST/DELETE -> 403 human_only */ });
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run server/test/projects-routes.test.ts`
Expected: FAIL - 404 on `/api/projects`.

- [ ] **Step 3: Implement**

`ProjectsService`:

- `list()` -> `registry.all()`; `names()` -> its names.
- `available()`: `reader(rootDir)` names -> `{ name, path: join(rootDir, name) }`, plus `{ name: basename(lobbyRoot), path: lobbyRoot }`; drop any candidate whose name or path is registered; sort by name.
- `register(caller, input)`: `requireHuman(caller)`; refuse with `AppError(404, 'project_not_found', ...)` unless `await available()` contains the exact `{ name, path }` pair - that one check covers both a non-candidate and a folder that vanished (Review Focus 2); then `byName(input.name) ?? byPath(input.path)` -> `AppError(409, 'duplicate_project', ...)`; then insert with `createdBy: caller.name`, `createdAt: new Date().toISOString()`.
- `remove(caller, id)`: `requireHuman(caller)`; `byId(id)` -> `404 project_not_found`; `taskCount(row.name) > 0` -> `AppError(409, 'project_has_tasks', ..., { tasks: n })`; then `registry.remove(id)`.

`routes.ts`: build the caller hook with the same options object `tasksRoutes` uses, then:

- `GET /api/projects` -> `requireCapability(request.caller!, opts.matrix(), 'read')`, return `service.list()`.
- `GET /api/projects/available` -> `service.available()`.
- `POST /api/projects` -> body `z.object({ name: z.string().min(1).max(120), path: z.string().min(1) })`, `reply.status(201).send(service.register(...))`.
- `DELETE /api/projects/:id` -> params `z.object({ id: z.coerce.number().int().positive() })`, `service.remove(...)`, `reply.status(204).send()`.

`TaskRepository.countByProject` and its store assertion.

`app.ts`: hoist `const taskStore = new TaskRepository(sqlite);` (currently constructed inline in `new TaskService`), pass `store: taskStore` to `TaskService` and `matrix: () => taskStore.roles()` to `projectsRoutes`; construct `const projectRegistry = new ProjectRegistryRepository(sqlite);` before both registrations; pass `registry`, `lobbyRoot`, and `taskCount: (p) => taskStore.countByProject(p)` to `ProjectsService`. Leave the tasks service's `listProjects` alone (Task 5 swaps it).

- [ ] **Step 4: Run the tests**

Run: `npx vitest run server/test/projects-routes.test.ts` then `npx tsc -p server/tsconfig.json --noEmit`
Expected: PASS; tsc silent.

- [ ] **Step 5: Commit**

```bash
git add server/src/modules/projects server/src/modules/tasks/infrastructure/task-repository.ts server/src/app.ts server/test/projects-routes.test.ts server/test/tasks-store.test.ts
git commit -m "feat (v1): project registry service and routes"
```

---

### Task 5: Known projects come from the registry

**Files:**
- Modify: `server/src/app.ts` (`listProjects: async () => projectRegistry.names()`)
- Modify: `server/test/helpers.ts` (add `registerProject`)
- Modify: `server/test/tasks-{routes,edit,delete,move,meta,settings}.test.ts`
- Test: `server/test/tasks-routes.test.ts`

**Interfaces:**
- Consumes: `TaskService`'s `listProjects` dependency, `registry.names()`, `POST /api/projects` (Task 4).
- Produces: `createTask` refuses any project absent from `registered_projects`; `registerProject(app, name, path): Promise<void>` in `server/test/helpers.ts`.

- [ ] **Step 1: Write the failing test**

In `server/test/tasks-routes.test.ts`:

```ts
it('refuses a task in a folder that was never registered', async () => {
  // setup also mkdirs `${projectsDir}/Unregistered`
  const res = await app.inject({ method: 'POST', url: '/api/tasks', headers: auth('tok-dev'), payload: { project: 'Unregistered', phase: 0, title: 'x' } });
  expect(res.statusCode).toBe(404);
  expect(res.json().error.code).toBe('project_not_found');
});

it('accepts a task in a registered project', async () => { /* after registerProject(app, 'TaskFlow', `${projectsDir}/TaskFlow`) -> 201 */ });
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run server/test/tasks-routes.test.ts`
Expected: FAIL - the unregistered create returns 201 today.

- [ ] **Step 3: Implement**

- `app.ts`: `listProjects: async () => projectRegistry.names()`.
- `server/test/helpers.ts`:

```ts
export async function registerProject(app: FastifyInstance, name: string, path: string): Promise<void> {
  const res = await app.inject({
    method: 'POST', url: '/api/projects',
    headers: { authorization: 'Bearer tok-human' },
    payload: { name, path },
  });
  if (res.statusCode !== 201) throw new Error(`registerProject failed: ${res.statusCode} ${res.body}`);
}
```

- Call it in every setup that creates tasks, right after `buildApp`, with `${projectsDir}/TaskFlow` (and any other project a file uses - check `tasks-meta.test.ts` and `tasks-settings.test.ts` for a second project folder).

- [ ] **Step 4: Run the suites**

Run: `npx vitest run server/test` then `npm test`
Expected: all green.

- [ ] **Step 5: Commit**

```bash
git add server/src/app.ts server/test
git commit -m "feat (v1): task creation requires a registered project"
```

---

### Task 6: Web reads the registry

**Files:**
- Create: `web/src/lib/projects.ts`
- Modify: `web/src/App.tsx`
- Test: `web/test/ui-projects.test.tsx`

**Interfaces:**
- Consumes: the routes from Task 4; `requestJson`, `writeHeaders`, `withReconnect` from `web/src/lib/api.ts`.
- Produces:

```ts
export interface RegisteredProject { id: number; name: string; path: string; }
export interface ProjectCandidate { name: string; path: string; }
export const fetchProjects: () => Promise<RegisteredProject[]>;
export const fetchAvailableProjects: () => Promise<ProjectCandidate[]>;
export const addProject: (body: ProjectCandidate) => Promise<RegisteredProject>;
export const removeProject: (id: number) => Promise<void>;
```

- [ ] **Step 1: Write the failing test**

In `web/test/ui-projects.test.tsx`, in the block that mounts the whole `App`:

```tsx
it('renders registered projects from the API, not folder names', async () => {
  // stub /api/projects -> [{ id: 1, name: 'TaskFlow', path: 'C:/x/TaskFlow' }]
  // stub /api/local-projects -> ['TaskFlow', 'TaskFlow-main-integration']
  // expect getByText('TaskFlow') present, queryByText('TaskFlow-main-integration') null
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run web/test/ui-projects.test.tsx -t "registered projects"`
Expected: FAIL - the extra folder renders.

- [ ] **Step 3: Implement**

- `web/src/lib/projects.ts`: the four helpers, each like `lib/tasks.ts` (`withReconnect(() => requestJson(...))`, `headers: writeHeaders()` on every call; `removeProject` uses `requestJson<void>`).
- `web/src/App.tsx`: replace the `localProjects` state with `projects: RegisteredProject[]` (default `[]`); the load effect calls `fetchProjects()` instead of `fetchLocalProjects()` and keeps setting `readFailures.projects`; pass `projects={projects.map((p) => p.name)}` to `ProjectsNav`. Add

```ts
const [addOpen, setAddOpen] = useState(false);
const refreshProjects = () => { fetchProjects().then(setProjects).catch(() => setReadFailures((f) => ({ ...f, projects: true }))); };
```

and remove the now-unused `fetchLocalProjects` import (leave the function in `lib/api.ts`; the compat route stays).

- [ ] **Step 4: Run the web suite**

Run: `npx vitest run web/test`
Expected: PASS, with existing sidebar tests moved from `/api/local-projects` to `/api/projects` where they assert rows.

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/projects.ts web/src/App.tsx web/test/ui-projects.test.tsx
git commit -m "feat (v1): the projects sidebar reads the registry"
```

---

### Task 7: Add project dialog

**Files:**
- Create: `web/src/components/AddProjectDialog.tsx`
- Test: `web/test/ui-add-project.test.tsx`

**Interfaces:**
- Consumes: `fetchProjects`, `fetchAvailableProjects`, `addProject`, `removeProject` (Task 6); `ApiError` from `lib/api.ts`; `Dialog`/`DialogContent`/`DialogHeader`/`DialogTitle`/`DialogDescription`, `Button` from `components/ui/`.
- Produces: `export function AddProjectDialog({ open, onOpenChange, onChanged }: { open: boolean; onOpenChange: (open: boolean) => void; onChanged: () => void })` - `onChanged` fires after a successful add or remove so App refetches.

- [ ] **Step 1: Write the failing tests**

`web/test/ui-add-project.test.tsx`, following the stub pattern in `web/test/ui-settings-tasks.test.tsx`:

```tsx
it('lists available folders and hides registered ones', async () => { /* candidates TaskFlow + Agents-Lobby, registered TaskFlow -> only Agents-Lobby listed */ });
it('adds a project and reports the change', async () => { /* click Add -> POST body {name,path}; onChanged called once */ });
it('shows an empty state when nothing is left to add', async () => { /* available [] -> the empty text renders */ });
it('asks before removing', async () => { /* Remove -> confirmation text, DELETE not called; Cancel -> still not called */ });
it('removes after confirmation', async () => { /* Confirm -> DELETE /api/projects/1; onChanged called */ });
it('surfaces a refusal as text', async () => { /* DELETE 409 project_has_tasks -> the envelope message renders, no confirm state left */ });
it('keeps controls disabled while a request is in flight', async () => { /* pending POST -> the Add button is disabled */ });
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run web/test/ui-add-project.test.tsx`
Expected: FAIL - module not found.

- [ ] **Step 3: Implement**

One component, no new state library:

- On `open`, load both lists; keep the last good values on failure and show the first rejection's `ApiError.message` (the Settings dialog's `failureText` shape).
- **Available** section: a row per candidate (`name` plus the path in muted text) with an Add action, disabled while that request is in flight; empty state text when the list is empty.
- **Added** section: a row per registered project; Remove sets `confirming: number | null`. The confirming row renders `Remove <name>? Its tasks are kept.` with Confirm/Cancel; Confirm calls `removeProject(id)`.
- On success: refresh both lists locally and call `onChanged()`.
- ASCII only.

- [ ] **Step 4: Run the tests**

Run: `npx vitest run web/test/ui-add-project.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src/components/AddProjectDialog.tsx web/test/ui-add-project.test.tsx
git commit -m "feat (v1): add project dialog"
```

---

### Task 8: Entry points

**Files:**
- Modify: `web/src/components/ProjectDetail.tsx`
- Modify: `web/src/components/ProjectsSidebar.tsx`
- Modify: `web/src/App.tsx`
- Test: `web/test/ui-projects.test.tsx`

**Interfaces:**
- Consumes: `AddProjectDialog` (Task 7), `addOpen` and `refreshProjects` (Task 6).
- Produces: `ProjectsNav` and `ProjectDetail` each take `onAddProject: () => void`; App mounts the dialog.

- [ ] **Step 1: Write the failing tests**

```tsx
it('offers Add project in the project header instead of Add agent', async () => { /* queryByText('Add agent') null; getByRole('button', { name: 'Add project' }) present */ });
it('offers Add project from the sidebar header with no project selected', async () => { /* /api/projects [] -> ALL state; the sidebar Add project button opens the dialog */ });
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run web/test/ui-projects.test.tsx`
Expected: FAIL - no such button.

- [ ] **Step 3: Implement**

- `ProjectDetail`: replace the disabled `Add agent` button with `<Button size="sm" onClick={onAddProject}>Add project</Button>` and add `onAddProject` to its props. Leave `Open folder` disabled.
- `ProjectsNav`: in the header row (title + count), add a small `Button variant="ghost" size="sm" onClick={onAddProject}>Add project</Button>` so the control exists with zero projects (Review Focus 1).
- `App`: pass `onAddProject={() => setAddOpen(true)}` to both and render `<AddProjectDialog open={addOpen} onOpenChange={setAddOpen} onChanged={refreshProjects} />` inside the Projects module block.

- [ ] **Step 4: Run the tests and the build**

Run: `npx vitest run web/test` then `npm run build -w web`
Expected: PASS; the export completes with no TypeScript errors.

- [ ] **Step 5: Commit**

```bash
git add web/src/App.tsx web/src/components/ProjectDetail.tsx web/src/components/ProjectsSidebar.tsx web/test/ui-projects.test.tsx
git commit -m "feat (v1): add project entry points on the board"
```

---

### Task 9: Docs and full verification

**Files:**
- Modify: `README.md`
- Modify: `docs/superpowers/specs/2026-12-08-projects-registry-design.md` (status line)

**Interfaces:**
- Consumes: everything above.
- Produces: docs matching the shipped behaviour; a verified tree.

- [ ] **Step 1: Update the README**

In the Projects module bullet (which currently implies every project under `projects/` appears), state that the list is what you registered with **Add project** - the folders under `projects/` plus this repo - and that folders are not picked up automatically. Keep the bullet's length and voice; ASCII only.

- [ ] **Step 2: Update the spec status**

`Status: draft for approval` -> `Status: shipped`. No other rewrites: the spec is the record.

- [ ] **Step 3: Run all four verification commands**

```
npx vitest run server/test
npx vitest run web/test
npm run build -w web
npx tsc -p server/tsconfig.json --noEmit
```

then `npm test` from the repo root.
Expected: every suite green (re-run `web/test/use-messages.test.ts` in isolation if it flakes), a clean export, tsc silent.

- [ ] **Step 4: Commit**

```bash
git add README.md docs/superpowers/specs/2026-12-08-projects-registry-design.md docs/superpowers/plans/2026-12-08-projects-registry.md
git commit -m "docs (v1): registered projects in the readme and spec"
```

The spec and the plan are still untracked on this branch (they were written before the worktree existed); adding them here is what carries them with the branch.
