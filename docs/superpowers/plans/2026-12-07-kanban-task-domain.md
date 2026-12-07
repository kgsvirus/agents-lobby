# Kanban task domain Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the Projects module real work items: a task domain in SQLite, an HTTP API agents call with their principal token, role capabilities, task dependencies, tags, and a live board.

**Architecture:** New server module `modules/tasks` in the existing four layers (domain / application / infrastructure / presentation). All mutations write the task row, its `task_events` row and its bus event inside one `EventBus.transaction` on the shared better-sqlite3 handle. The web app replaces `lib/workitems.ts` and `lib/phases.ts` with a real client and refetches on `task.*` SSE events.

**Tech Stack:** Node + TypeScript + Fastify, better-sqlite3 + Drizzle (migrations at startup), zod, vitest; Next.js static export + React + shadcn/Base UI, vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-07-kanban-task-domain-design.md`

## Global Constraints

- Statuses, in order: `To do`, `On-going`, `Ready for testing`, `Testing`, `For approval`, `Done`.
- Phases, in order (index 0-7): `Planning`, `Requirements`, `System Design`, `Implementation plan`, `Implementation`, `Testing`, `Deployment`, `Maintenance`.
- Capabilities: `read`, `create`, `update`, `assign`, `move`, `comment`.
- Seeded role matrix: `human` all; `boss` all; `coordinator` all; `scrum-master` all; `product-architect` read/create/update/comment; `developer` read/update/move/comment; `qa-reviewer` read/update/move/comment; `devops-maintainer` read/move/comment.
- Error envelope is `{ error: { code, message, details? } }` via `AppError`; never invent a second shape.
- Codes used in this plan: `unauthorized`, `human_only`, `missing_capability`, `task_not_found`, `tag_not_found`, `project_not_found`, `status_conflict`, `blocked_by_dependency`, `duplicate_ref`, `dependency_cycle`, `dependency_project_mismatch`, `tag_in_use`, `duplicate_tag`, `immutable_role`.
- Auth modes mirror the chat routes: identity (bearer/cookie), shared-token (bearer = human), open (actor `local`, kind `human`).
- Every mutation is one transaction: task row + `task_events` row + bus event, or nothing.
- ASCII punctuation in code comments and docs (no typographic dashes or arrows).
- One event bus (`EventBus`), one `events` table. No second stream.
- Tests: `npm test` at the repo root runs the server suite; `npm test -w web` runs the web suite. Never let a test contact a live OpenCode server - use `fakeOpenCode()`.

## Review Focus

1. Two agents move the same card at once: the second must fail `409 status_conflict` naming the current status, never silently overwrite.
2. A forward move that jumps statuses (On-going -> Done) against a `Testing` gate, and a gate task that later slides back out of `Done`.
3. Tag deletion while in use (`409 tag_in_use`) and rename of a tag that tasks reference.
4. Open and shared-token modes: the board must work, writes must be attributed (`local` / human), Settings must be reachable.
5. Live updates: a burst of `task.*` events must coalesce into one refetch, and a hidden module must refetch nothing.

---

### Task 1: Domain vocabulary and rules

**Files:**
- Create: `server/src/modules/tasks/domain/statuses.ts`
- Create: `server/src/modules/tasks/domain/phases.ts`
- Create: `server/src/modules/tasks/domain/capabilities.ts`
- Create: `server/src/modules/tasks/domain/gates.ts`
- Test: `server/test/tasks-domain.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `STATUSES: readonly ['To do','On-going','Ready for testing','Testing','For approval','Done']`, `type Status`, `statusIndex(s: Status): number`, `isStatus(v: unknown): v is Status`
  - `PHASES: readonly string[]` (8 entries), `isPhase(n: number): boolean`
  - `CAPABILITIES: readonly ['read','create','update','assign','move','comment']`, `type Capability`, `ALL_CAPABILITIES: readonly Capability[]`
  - `interface Gate { dependsOnTaskId: number; gateStatus: Status; parentStatus: Status }`
  - `gateSatisfied(parentStatus: Status, gateStatus: Status): boolean`
  - `unsatisfiedGates(gates: readonly Gate[]): Gate[]`
  - `isForwardMove(from: Status, to: Status): boolean`
  - `createsCycle(taskId: number, newParentId: number, parentsOf: (id: number) => readonly number[]): boolean`

- [ ] **Step 1: Write the failing tests**

```ts
// server/test/tasks-domain.test.ts
import { describe, expect, it } from 'vitest';
import { STATUSES, isStatus, statusIndex } from '../src/modules/tasks/domain/statuses.js';
import { PHASES, isPhase } from '../src/modules/tasks/domain/phases.js';
import { CAPABILITIES } from '../src/modules/tasks/domain/capabilities.js';
import {
  createsCycle, gateSatisfied, isForwardMove, unsatisfiedGates,
} from '../src/modules/tasks/domain/gates.js';

describe('task domain vocabulary', () => {
  it('orders the six statuses and rejects unknown ones', () => {
    expect(STATUSES).toEqual(['To do', 'On-going', 'Ready for testing', 'Testing', 'For approval', 'Done']);
    expect(statusIndex('Testing')).toBe(3);
    expect(isStatus('Done')).toBe(true);
    expect(isStatus('done')).toBe(false);
  });

  it('has eight phases and bounds the index', () => {
    expect(PHASES).toHaveLength(8);
    expect(PHASES[7]).toBe('Maintenance');
    expect(isPhase(0)).toBe(true);
    expect(isPhase(8)).toBe(false);
    expect(isPhase(-1)).toBe(false);
  });

  it('lists the six capabilities', () => {
    expect(CAPABILITIES).toEqual(['read', 'create', 'update', 'assign', 'move', 'comment']);
  });
});

describe('task dependency gates', () => {
  it('is satisfied at or past the gate status', () => {
    expect(gateSatisfied('Testing', 'Testing')).toBe(true);
    expect(gateSatisfied('For approval', 'Testing')).toBe(true);
    expect(gateSatisfied('Done', 'Testing')).toBe(true);
    expect(gateSatisfied('On-going', 'Testing')).toBe(false);
  });

  it('reports every unsatisfied gate', () => {
    const gates = [
      { dependsOnTaskId: 1, gateStatus: 'Testing' as const, parentStatus: 'On-going' as const },
      { dependsOnTaskId: 2, gateStatus: 'Done' as const, parentStatus: 'Done' as const },
      { dependsOnTaskId: 3, gateStatus: 'For approval' as const, parentStatus: 'Testing' as const },
    ];
    expect(unsatisfiedGates(gates).map((g) => g.dependsOnTaskId)).toEqual([1, 3]);
  });

  it('gates forward moves only', () => {
    expect(isForwardMove('On-going', 'Testing')).toBe(true);
    expect(isForwardMove('Testing', 'Testing')).toBe(false);
    expect(isForwardMove('Testing', 'To do')).toBe(false);
  });

  it('detects a cycle when the new parent already depends on the task', () => {
    const graph: Record<number, number[]> = { 1: [], 2: [1], 3: [2] };
    const parentsOf = (id: number) => graph[id] ?? [];
    expect(createsCycle(1, 3, parentsOf)).toBe(true); // 3 -> 2 -> 1
    expect(createsCycle(1, 2, parentsOf)).toBe(true); // 2 -> 1
    expect(createsCycle(3, 1, parentsOf)).toBe(false); // 1 has no parents
    expect(createsCycle(1, 1, parentsOf)).toBe(true); // self
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- tasks-domain`
Expected: FAIL - cannot resolve `../src/modules/tasks/domain/statuses.js`.

- [ ] **Step 3: Implement the four domain files**

`statuses.ts`: `STATUSES` as a const tuple, `Status` from it, `statusIndex` via `indexOf`, `isStatus` via `(STATUSES as readonly string[]).includes(v)`.
`phases.ts`: `PHASES` as a const tuple of the eight names, `isPhase` as `Number.isInteger(n) && n >= 0 && n < PHASES.length`.
`capabilities.ts`: `CAPABILITIES` const tuple, `Capability`, `ALL_CAPABILITIES = CAPABILITIES`.
`gates.ts`: `gateSatisfied` compares `statusIndex(parentStatus) >= statusIndex(gateStatus)`; `isForwardMove` compares indices strictly; `unsatisfiedGates` filters `!gateSatisfied`; `createsCycle` walks `parentsOf` breadth-first from `newParentId` and returns true if it reaches `taskId` (self-dependency included because `newParentId === taskId` is reached immediately).

Add one `shortcut:` comment in `gates.ts`: the comparison assumes the six statuses stay one ordered line; replace with explicit transition rules when statuses become parallel lanes.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- tasks-domain`
Expected: PASS, 7 tests (3 vocabulary + 4 gate).

- [ ] **Step 5: Commit**

```bash
git add server/src/modules/tasks/domain server/test/tasks-domain.test.ts
git commit -m "feat (v1): task domain vocabulary and gate rules"
```

---

### Task 2: Schema, migration and first-run seeds

**Files:**
- Modify: `server/src/infrastructure/database/schema.ts`
- Create: `server/src/modules/tasks/infrastructure/seed.ts`
- Modify: `server/src/app.ts` (call the seeder after `runMigrations`)
- Create: `server/src/infrastructure/database/migrations/0007_*.sql` (generated)
- Test: `server/test/tasks-schema.test.ts`

**Interfaces:**
- Consumes: `openDatabase`, `runMigrations` (`infrastructure/database/client.ts`); `STATUSES`, `CAPABILITIES`.
- Produces: tables `tasks`, `task_dependencies`, `task_events`, `tags`, `role_permissions`; `seedTaskDefaults(sqlite: Database.Database): void` which inserts the six tags and the role matrix **only when the respective table is empty**.

- [ ] **Step 1: Write the failing test**

```ts
// server/test/tasks-schema.test.ts
import { describe, expect, it } from 'vitest';
import { openDatabase, runMigrations, migrationsFolder } from '../src/infrastructure/database/client.js';
import { seedTaskDefaults } from '../src/modules/tasks/infrastructure/seed.js';
import { join } from 'node:path';
import { tempDir } from './helpers.js';

describe('task schema and seeds', () => {
  it('creates the five tables and seeds tags and roles once', () => {
    // openDatabase returns { sqlite, db }; pass db to runMigrations, keep sqlite for SQL.
    const { sqlite, db } = openDatabase(join(tempDir(), 't.db'));
    runMigrations(db, migrationsFolder());
    seedTaskDefaults(sqlite);
    seedTaskDefaults(sqlite); // second run must not duplicate

    const tags = sqlite.prepare('SELECT name FROM tags ORDER BY name').all() as { name: string }[];
    expect(tags.map((t) => t.name)).toEqual(['api', 'docs', 'infra', 'qa', 'spec', 'ui']);

    const count = sqlite.prepare('SELECT COUNT(*) AS n FROM role_permissions').get() as { n: number };
    expect(count.n).toBe(6 + 6 + 6 + 6 + 4 + 4 + 4 + 3);
  });

  it('does not re-seed a role the human has emptied', () => {
    const { sqlite, db } = openDatabase(join(tempDir(), 't2.db'));
    runMigrations(db, migrationsFolder());
    seedTaskDefaults(sqlite);
    sqlite.prepare("DELETE FROM role_permissions WHERE role = 'boss'").run();
    seedTaskDefaults(sqlite);
    const rows = sqlite.prepare("SELECT capability FROM role_permissions WHERE role = 'boss'").all();
    expect(rows).toEqual([]);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npm test -- tasks-schema`
Expected: FAIL - `seedTaskDefaults` not found (and the tables do not exist yet).

- [ ] **Step 3: Add the tables and generate the migration**

In `schema.ts`, following the existing `sqliteTable` style: `tasks` (id integer PK autoincrement, project text, phase integer, title text, description text, assignee text, status text, tag_id integer, external_ref text, created_at text, updated_at text), a plain unique index on `(project, external_ref)` (SQLite treats NULLs as distinct, so no partial clause is needed), `task_dependencies` (task_id, depends_on_task_id, gate_status default `Done`, composite PK), `task_events` (id PK, task_id, actor, actor_kind, kind, field, old_value, new_value, body, ts), `tags` (id PK, name unique), `role_permissions` (role, capability, composite PK).

Generate: `npm run db:generate -w server` -> a new `0007_*.sql`. Read it: it must be additive (CREATE TABLE / CREATE INDEX only, no DROP of existing objects).

- [ ] **Step 4: Implement `seedTaskDefaults`**

`seed.ts` exports `seedTaskDefaults(sqlite)`: inside one transaction, `INSERT INTO tags` for the six names only when `SELECT COUNT(*) FROM tags` is 0; `INSERT INTO role_permissions` for the matrix only when `SELECT COUNT(*) FROM role_permissions` is 0. Call it in `app.ts` right after `runMigrations(db, migrationsFolder())`.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npm test -- tasks-schema`
Expected: PASS, 2 tests.

- [ ] **Step 6: Commit**

```bash
git add server/src/infrastructure/database server/src/modules/tasks/infrastructure/seed.ts server/src/app.ts server/test/tasks-schema.test.ts
git commit -m "feat (v1): task tables, migration and first-run seeds"
```

---

### Task 3: Task store

**Files:**
- Create: `server/src/modules/tasks/domain/task.ts` (record types)
- Create: `server/src/modules/tasks/application/ports.ts`
- Create: `server/src/modules/tasks/infrastructure/task-repository.ts`
- Test: `server/test/tasks-store.test.ts`

**Interfaces:**
- Consumes: `Status`, `Capability`, `statusIndex` (Task 1); the tables from Task 2.
- Produces (exact names later tasks use):
  - `interface TaskRecord { id: number; project: string; phase: number; title: string; description: string | null; assignee: string | null; status: Status; tagId: number | null; externalRef: string | null; createdAt: string; updatedAt: string }`
  - `interface NewTask { project: string; phase: number; title: string; description?: string | null; assignee?: string | null; tagId?: number | null; externalRef?: string | null }`
  - `interface TaskFilter { project: string; phase?: number; status?: Status; assignee?: string; tagId?: number }`
  - `interface DependencyRow { dependsOnTaskId: number; gateStatus: Status; parentStatus: Status }`
  - `interface NewTaskEvent { taskId: number; actor: string; actorKind: 'human' | 'boss' | 'agent'; kind: TaskEventKind; field?: string | null; oldValue?: string | null; newValue?: string | null; body?: string | null }`
  - `type TaskEventKind = 'created' | 'moved' | 'updated' | 'assigned' | 'commented' | 'dependency_added' | 'dependency_removed' | 'dependency_changed'`
  - `interface TaskEventRecord extends NewTaskEvent { id: number; ts: string }`
  - `interface Tag { id: number; name: string }`
  - `interface TaskStore` with `insert`, `findById`, `list`, `counts`, `update`, `move`, `dependenciesOf`, `addDependency`, `setGate`, `removeDependency`, `insertEvent`, `eventsOf`, `tags`, `insertTag`, `renameTag`, `deleteTag`, `tagInUse`, `roles`, `setRoleCapabilities` (signatures as named in the spec's API section).
  - `class TaskRepository implements TaskStore` with `constructor(sqlite: Database.Database)`.

- [ ] **Step 1: Write the failing store test**

```ts
// server/test/tasks-store.test.ts
// Local helper: migrations + seeds, then the repository on the raw handle.
const makeStore = (): TaskRepository => {
  const { sqlite, db } = openDatabase(join(tempDir(), 't.db'));
  runMigrations(db, migrationsFolder());
  seedTaskDefaults(sqlite);
  return new TaskRepository(sqlite);
};

it('inserts a task in To do and reads it back', () => {
  const store = makeStore();
  const task = store.insert({ project: 'TaskFlow', phase: 3, title: 'Spec the board' });
  expect(task.status).toBe('To do');
  expect(task.id).toBeGreaterThan(0);
  expect(store.findById(task.id)?.title).toBe('Spec the board');
});

it('lists by project and phase, newest last', () => { /* two inserts, filter phase */ });
it('refuses a duplicate external_ref per project', () => { /* expect a UNIQUE error, mapped to AppError by the service */ });
it('counts per project per phase and per status', () => { /* expect { TaskFlow: { phases: [...8], statuses: {...} } } */ });
it('stores dependencies with the parent status joined', () => { /* addDependency, dependenciesOf -> parentStatus */ });
it('replaces a role matrix row set', () => { /* setRoleCapabilities('developer', ['read']) -> roles() */ });
```

Write each case out fully with exact assertions before running.

- [ ] **Step 2: Run to verify it fails**

Run: `npm test -- tasks-store`
Expected: FAIL - module not found.

- [ ] **Step 3: Implement the repository**

Raw `better-sqlite3` prepared statements, mirroring `ChatMessageRepository`: snake_case columns, `created_at`/`updated_at` as ISO strings from `new Date().toISOString()`, `status` validated by the service (the store trusts its input). `update` writes only provided fields plus `updated_at`; `move` sets `status` plus `updated_at`; `counts` runs one grouped query per dimension; `dependenciesOf` joins `tasks` for `parentStatus`; `tagInUse` is a `COUNT(*)` on `tasks.tag_id`.

- [ ] **Step 4: Run to verify it passes**

Run: `npm test -- tasks-store`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add server/src/modules/tasks server/test/tasks-store.test.ts
git commit -m "feat (v1): task store over sqlite"
```

---

### Task 4: Caller resolution, capabilities, and create/list/get routes

**Files:**
- Create: `server/src/modules/tasks/application/caller.ts`
- Create: `server/src/modules/tasks/application/task-service.ts`
- Create: `server/src/modules/tasks/presentation/caller.ts`
- Create: `server/src/modules/tasks/presentation/routes.ts`
- Modify: `server/src/app.ts` (register the module)
- Test: `server/test/tasks-routes.test.ts`

**Interfaces:**
- Consumes: `TaskStore`/`TaskRepository` (Task 3); `EventBus`; `Principal`, `SessionStore`, `tokenToPrincipal`; `AppError`.
- Produces:
  - `interface Caller { name: string; kind: 'human' | 'boss' | 'agent'; role: string | null }`
  - `class TaskService` with `constructor(deps: { store: TaskStore; bus: EventBus; listProjects: () => Promise<string[]> })` and the methods `listTasks(caller, filter)`, `getTask(caller, id)`, `createTask(caller, input)`, `updateTask`, `moveTask`, `addComment`, `addDependency`, `setGate`, `removeDependency`, `counts`, `meta`, `listTags`, `createTag`, `renameTag`, `deleteTag`, `roles`, `setRoleCapabilities` - all `async` except the tag/role ones, all taking `caller` first.
  - `callerHook(opts: { principals?; sessions?; authToken?; roleOf: (name: string) => string | null })` setting `request.caller`.
  - Routes registered by `tasksRoutes(app, { service, principals, sessions, authToken, roleOf })`.

- [ ] **Step 1: Write the failing route tests**

```ts
// server/test/tasks-routes.test.ts
// Setup copies server/test/chat-peer-routes.test.ts: registry file, peer-auth.json
// { tokens: { 'tok-human': {name:'human',kind:'human'}, 'tok-dev': {name:'dev',kind:'agent'}, 'tok-boss': {name:'boss',kind:'boss'} } },
// registry agents: [{ name:'dev', project:'TaskFlow', session:'ses_dev', role:'developer' }]
// LOBBY_PROJECTS_DIR with a TaskFlow folder so project validation passes.

it('creates a task in To do and records a created event', async () => {
  const res = await app.inject({ method: 'POST', url: '/api/tasks', headers: auth('tok-boss'),
    payload: { project: 'TaskFlow', phase: 3, title: 'Spec the board' } });
  expect(res.statusCode).toBe(200);
  expect(res.json()).toMatchObject({ status: 'To do', title: 'Spec the board' });
  const detail = await app.inject({ method: 'GET', url: `/api/tasks/${res.json().id}`, headers: auth('tok-boss') });
  expect(detail.json().events.map((e: { kind: string }) => e.kind)).toEqual(['created']);
});

it('refuses create without the create capability (403 missing_capability)', async () => {
  // dev (developer) has no create
});

it('refuses an unknown project (404 project_not_found)', async () => {});
it('refuses a phase outside 0-7 (400 validation_error)', async () => {});
it('refuses a duplicate external_ref in the same project (409 duplicate_ref)', async () => {});
it('lists tasks for one project and phase', async () => {});
it('creates a task with a dependency and returns it in task detail', async () => {});
it('returns task detail with blocked_by for an unsatisfied dependency', async () => {});
it('works in open mode with actor local', async () => {
  // config with no peer-auth file and no auth file
  // create -> 200; detail events[0].actor === 'local'
});
it('works in shared-token mode as the human', async () => {
  // auth file with authToken, no peer-auth file; bearer token -> create -> 200
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -- tasks-routes`
Expected: FAIL - 404 route not found.

- [ ] **Step 3: Implement caller, service (create/list/get/meta) and routes**

`application/caller.ts`: `roleOfCaller(caller)` returns `caller.name` for human/boss and `caller.role` for agents; `capabilitiesOf(caller, matrix)` returns `new Set(matrix[roleOfCaller(caller)] ?? [])`; `requireCapability(caller, matrix, needed)` throws `AppError(403, 'missing_capability', ..., { capability: needed })`.

`presentation/caller.ts`: bearer -> `tokenToPrincipal`, else session cookie; identity mode requires one (401). Shared-token: `bearerCheck`-style comparison, caller `{ name: 'human', kind: 'human', role: 'human' }`. Open: `{ name: 'local', kind: 'human', role: 'human' }`. Agent roles come from `opts.roleOf(name)` (first registry match).

`task-service.ts`: every method starts with `requireCapability`; `createTask` validates project via `listProjects()`, phase via `isPhase`, title length 1-200, maps a unique-constraint failure on `(project, external_ref)` to `AppError(409, 'duplicate_ref', ..., { taskId })`, and runs the write in `bus.transaction((persist) => { const task = store.insert(...); store.insertEvent({ kind: 'created', ... }); persist('task.created', { taskId: task.id, project, phase, status: task.status, actor: caller.name }); return task; })`.

`routes.ts`: zod schemas per route, `callerHook` as a `preHandler`, `AppError` for refusals. Register in `app.ts` next to `projectsRoutes` with `roleOf: (name) => registry.loadSync().agents.find((a) => a.name === name)?.role ?? null` and `listProjects: () => readLocalProjects(config.projectsDir)`.

Add the six `task.*` payload schemas to `server/src/shared/schemas/events.ts` in this step (they are typed once and reused by Tasks 5-7).

- [ ] **Step 4: Run to verify they pass**

Run: `npm test -- tasks-routes`
Expected: PASS, 7 tests.

- [ ] **Step 5: Commit**

```bash
git add server/src/modules/tasks server/src/shared/schemas/events.ts server/src/app.ts server/test/tasks-routes.test.ts
git commit -m "feat (v1): task create, list and detail routes with capabilities"
```

---

### Task 5: Move with expected status and the dependency gate

**Files:**
- Modify: `server/src/modules/tasks/application/task-service.ts`
- Modify: `server/src/modules/tasks/presentation/routes.ts`
- Test: `server/test/tasks-move.test.ts`

**Interfaces:**
- Consumes: `moveTask(caller, id, to: Status, expected: Status)`; `gateSatisfied`, `unsatisfiedGates`, `isForwardMove` (Task 1); `dependenciesOf` (Task 3).
- Produces: `POST /api/tasks/:id/move` -> `TaskListItem`; failures `409 status_conflict`, `409 blocked_by_dependency`.

- [ ] **Step 1: Write the failing tests**

```ts
it('moves a task forward and records a moved event', async () => {});
it('refuses a stale expected_status with 409 status_conflict and the current status in details', async () => {});
it('allows a backward move without a gate check', async () => {});
it('blocks a forward move while a gate is unsatisfied (409 blocked_by_dependency, all blockers listed)', async () => {});
it('unblocks once the gate task reaches the gate status', async () => {});
it('still blocks a jump to Done against a Testing gate when the parent sits at On-going', async () => {});
it('does not re-block a dependent when the gate task moves back out of Done', async () => {});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -- tasks-move`
Expected: FAIL - 404 on `/move`.

- [ ] **Step 3: Implement**

`moveTask`: load the task (404 `task_not_found`), compare `expected` with `task.status` (`409 status_conflict`, details `{ status: task.status }`), require `move`, then if `isForwardMove` filter `unsatisfiedGates(store.dependenciesOf(id))` and refuse `409 blocked_by_dependency` with details `{ blockers: [{ task_id, status, gate_status }] }`. Write inside one transaction: `store.move`, `store.insertEvent({ kind: 'moved', oldValue, newValue })`, `persist('task.moved', { taskId, from, to, actor })`.

- [ ] **Step 4: Run to verify they pass**

Run: `npm test -- tasks-move`
Expected: PASS, 7 tests.

- [ ] **Step 5: Commit**

```bash
git add server/src/modules/tasks server/test/tasks-move.test.ts
git commit -m "feat (v1): task moves with status conflict and dependency gate"
```

---

### Task 6: Update, comments and dependency editing

**Files:**
- Modify: `server/src/modules/tasks/application/task-service.ts`
- Modify: `server/src/modules/tasks/presentation/routes.ts`
- Test: `server/test/tasks-edit.test.ts`

**Interfaces:**
- Consumes: `updateTask`, `addComment`, `addDependency`, `setGate`, `removeDependency`; `createsCycle` (Task 1).
- Produces: `PATCH /api/tasks/:id`, `POST /api/tasks/:id/comments`, `POST /api/tasks/:id/dependencies`, `PATCH /api/tasks/:id/dependencies/:dependsOnId`, `DELETE /api/tasks/:id/dependencies/:dependsOnId`.

- [ ] **Step 1: Write the failing tests**

```ts
it('assignee needs the assign capability while title needs update', async () => {});
it('writes one updated event per changed field', async () => {});
it('refuses a cycle (409 dependency_cycle) including self-dependency', async () => {});
it('refuses a cross-project dependency (409 dependency_project_mismatch)', async () => {});
it('changes a gate status and records dependency_changed', async () => {});
it('removes a dependency and records dependency_removed', async () => {});
it('appends a comment and returns it from task detail', async () => {});
it('refuses an empty comment body (400 validation_error)', async () => {});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -- tasks-edit`
Expected: FAIL.

- [ ] **Step 3: Implement**

`updateTask`: capability `update` for title/description/tagId, `assign` when `assignee` is present; one `updated`/`assigned` event per changed field; one transaction; `persist('task.updated', { taskId, field, actor })` per field.
`addComment`: capability `comment`, body 1-2000 chars, one `commented` event + `task.commented`.
`addDependency`: capability `update`, both tasks exist and share `project` (else `dependency_project_mismatch`), `createsCycle` refused, gate default `Done`, one `dependency_added` event + `task.dependency_added`.
`setGate` / `removeDependency`: capability `update`, row must exist (404 `task_not_found`), events as above.

- [ ] **Step 4: Run to verify they pass**

Run: `npm test -- tasks-edit`
Expected: PASS, 8 tests.

- [ ] **Step 5: Commit**

```bash
git add server/src/modules/tasks server/test/tasks-edit.test.ts
git commit -m "feat (v1): task edits, comments and dependency management"
```

---

### Task 7: Counts and meta

**Files:**
- Modify: `server/src/modules/tasks/application/task-service.ts`
- Modify: `server/src/modules/tasks/presentation/routes.ts`
- Test: `server/test/tasks-meta.test.ts`

**Interfaces:**
- Produces: `GET /api/tasks/counts` -> `{ "<project>": { phases: number[8]; statuses: Record<Status, number> } }`; `GET /api/tasks/meta` -> `{ phases: string[]; statuses: string[]; tags: Tag[]; capabilities: Capability[] }`.

- [ ] **Step 1: Write the failing tests**

```ts
it('counts per project per phase and per status', async () => {});
it('returns meta with the caller capabilities', async () => {
  // boss -> all six; developer -> read/update/move/comment
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -- tasks-meta`
Expected: FAIL.

- [ ] **Step 3: Implement** - both need only `read`; `counts` delegates to the store, `meta` composes the constants with `capabilitiesOf`.

- [ ] **Step 4: Run to verify they pass**

Run: `npm test -- tasks-meta`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add server/src/modules/tasks server/test/tasks-meta.test.ts
git commit -m "feat (v1): task counts and meta endpoints"
```

---

### Task 8: Settings - tags and role capabilities

**Files:**
- Modify: `server/src/modules/tasks/application/task-service.ts`
- Modify: `server/src/modules/tasks/presentation/routes.ts`
- Test: `server/test/tasks-settings.test.ts`

**Interfaces:**
- Produces: `GET/POST /api/settings/tags`, `PATCH/DELETE /api/settings/tags/:id`, `GET /api/settings/roles`, `PUT /api/settings/roles/:role`; all `human_only` (403) for any caller whose `kind` is not `human`.

- [ ] **Step 1: Write the failing tests**

```ts
it('creates, renames and deletes an unused tag', async () => {});
it('renames a tag that tasks reference, and the tasks show the new name', async () => {});
it('refuses to delete a tag in use (409 tag_in_use)', async () => {});
it('refuses a duplicate tag name (409 duplicate_tag)', async () => {});
it('lists known, matrix and registry roles without capabilities', async () => {});
it('upserts a role matrix row', async () => {});
it('refuses PUT for human (409 immutable_role)', async () => {});
it('refuses every settings route for an agent token (403 human_only)', async () => {});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -- tasks-settings`
Expected: FAIL.

- [ ] **Step 3: Implement** - a `requireHuman(caller)` guard at the top of each settings method; `roles()` returns one row per role in the union of `KNOWN_ROLES`, the stored matrix rows and the registry's roles with `[]` when a role has no stored rows; `setRoleCapabilities` validates each value against `CAPABILITIES` and writes the row set in one transaction (delete + insert).

- [ ] **Step 4: Run to verify they pass**

Run: `npm test -- tasks-settings`
Expected: PASS, 7 tests.

- [ ] **Step 5: Commit**

```bash
git add server/src/modules/tasks server/test/tasks-settings.test.ts
git commit -m "feat (v1): tag and role settings endpoints"
```

---

### Task 9: Web data layer, meta-driven vocabulary, real board

**Files:**
- Create: `web/src/lib/tasks.ts`
- Modify: `web/src/App.tsx`
- Modify: `web/src/components/ProjectsSidebar.tsx`
- Modify: `web/src/components/ProjectDetail.tsx`
- Modify: `web/src/components/FlowBoard.tsx`
- Delete: `web/src/lib/workitems.ts`, `web/src/lib/phases.ts`
- Test: `web/test/tasks-client.test.ts`, `web/test/ui-projects.test.tsx` (extend)

**Interfaces:**
- Consumes: `requestJson`, `API_BASE` from `lib/api.ts`; endpoints from Tasks 4-8.
- Produces:
  - `interface TaskListItem { id: number; project: string; phase: number; title: string; description: string | null; assignee: string | null; status: string; tag: { id: number; name: string } | null; created_at: string; updated_at: string; blocked_by: { id: number; status: string; gate_status: string }[] }`
  - `interface TaskMeta { phases: string[]; statuses: string[]; tags: { id: number; name: string }[]; capabilities: string[] }`
  - `type TaskCounts = Record<string, { phases: number[]; statuses: Record<string, number> }>`
  - `fetchTaskMeta()`, `fetchTaskCounts()`, `fetchTasks({ project, phase })`, `fetchTask(id)`
  - `subscribeTaskEvents(onEvent: () => void): EventSource` registering all six `task.*` types.

- [ ] **Step 1: Write the failing tests**

```ts
// web/test/tasks-client.test.ts
it('builds the list query from project and phase', async () => { /* mock fetch, assert URL */ });
it('subscribes to all six task event types and closes cleanly', () => { /* fake EventSource */ });

// web/test/ui-projects.test.tsx (extend)
it('renders the board from the API, not the seed', async () => { /* mocked meta + counts + tasks */ });
it('shows the real per-phase count in the sidebar', async () => {});
it('shows Blocked by 2 on a card with two unsatisfied dependencies', async () => {});
it('shows the offline banner when the task list read fails', async () => {});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w web -- tasks-client`
Expected: FAIL.

- [ ] **Step 3: Implement**

`lib/tasks.ts` mirrors `lib/api.ts` style (`requestJson`, typed responses).
`App.tsx`: fetch meta and counts on load and on `reloadKey`; store `meta` and `taskCounts`; pass `meta.phases` to the sidebar/detail instead of `PHASES`; clamp the phase index with `meta.phases.length`; when meta has not loaded, render the existing offline banner path rather than guessing names.
`ProjectsSidebar`: takes `phaseCounts: number[] | undefined` and `phases: string[]`; renders real counts (nothing when undefined).
`ProjectDetail`: takes `phases` and `counts`; fetches its own task list per `(project, phaseIndex)`; metrics = agents (existing), phases (`phases.length`), work items (`counts` sum), last activity (existing chat-derived stamp).
`FlowBoard`: takes `statuses` and `items: TaskListItem[]`; no local seed, no `PHASE_COUNTS`.
Delete the two seed modules; fix every import.

- [ ] **Step 4: Run to verify they pass**

Run: `npm test -w web`
Expected: PASS, whole suite.

- [ ] **Step 5: Commit**

```bash
git add web/src web/test
git commit -m "feat (v1): projects module reads real tasks"
```

---

### Task 10: Live updates

**Files:**
- Create: `web/src/hooks/useTaskEvents.ts`
- Modify: `web/src/App.tsx`
- Test: `web/test/use-task-events.test.ts`

**Interfaces:**
- Produces: `useTaskEvents(active: boolean): number` - a version counter that increments once per coalesced burst (100 ms), subscribing only while `active`, closing on unmount.

- [ ] **Step 1: Write the failing tests**

```ts
it('increments once for a burst of task events', async () => { /* two events within 100ms -> one increment */ });
it('increments again for a later event', async () => {});
it('subscribes only while active', () => { /* active=false -> no EventSource constructed */ });
it('closes the stream on unmount', () => {});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w web -- use-task-events`
Expected: FAIL.

- [ ] **Step 3: Implement** - `useEffect` keyed on `active`; construct `subscribeTaskEvents`; on event bump a ref-held timestamp and schedule one `setVersion` with `setTimeout(100)` if none is pending; cleanup closes the source and clears the timer.

Wire in `App.tsx`: `const tasksVersion = useTaskEvents(module === 'projects');` and include it in the dependency list of the counts fetch and pass it to `ProjectDetail` so its list refetches.

- [ ] **Step 4: Run to verify they pass**

Run: `npm test -w web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src web/test
git commit -m "feat (v1): live board updates from task events"
```

---

### Task 11: Settings dialog - tags and roles

**Files:**
- Create: `web/src/components/SettingsDialog.tsx`
- Modify: `web/src/components/Rail.tsx`
- Test: `web/test/ui-settings-tasks.test.tsx`

**Interfaces:**
- Consumes: `fetchTags`/`createTag`/`renameTag`/`deleteTag`/`fetchRoles`/`saveRole` (add these to `lib/tasks.ts` in this task).
- Produces: a `Dialog` opened from the rail settings menu item `Tags & roles...`, with two sections: Tags (list, add input, inline rename, delete) and Roles (one row per role, six checkboxes, save per row).

- [ ] **Step 1: Write the failing tests**

```ts
it('lists tags and creates a new one', async () => {});
it('surfaces tag_in_use on delete', async () => {});
it('renders one checkbox per capability for each role', async () => {});
it('saves a changed capability set', async () => {});
it('hides the menu entry when the principal is not human', async () => {});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm test -w web -- ui-settings-tasks`
Expected: FAIL.

- [ ] **Step 3: Implement** - use the existing `Dialog`, `Input`, `Button`, `Checkbox` components and `sonner` toasts like the rest of the app; load on open; disable the delete button while the request is in flight; keep the last good list on failure and show the error text. The rail renders the `Tags & roles...` item only when its known `identity` names the human (spec: hidden for other principals); the 403 stays as the server-side guard, not as the UI's only defence.

- [ ] **Step 4: Run to verify they pass**

Run: `npm test -w web`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add web/src web/test
git commit -m "feat (v1): settings dialog for tags and role capabilities"
```

---

### Task 12: Agent instructions in the templates

**Files:**
- Modify: `.templates/agents/coordinator.md`, `scrum-master.md`, `product-architect.md`, `developer.md`, `qa-reviewer.md`, `devops-maintainer.md`
- Test: `server/test/templates.test.ts`

**Interfaces:**
- Consumes: the endpoint list from Tasks 4-8.
- Produces: in each template, a section delimited by `<!-- task-board-ops:start -->` and `<!-- task-board-ops:end -->`, byte-identical across all six, plus one role-specific line outside the markers.

- [ ] **Step 1: Write the failing test**

```ts
// server/test/templates.test.ts
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const FILES = ['coordinator', 'scrum-master', 'product-architect', 'developer', 'qa-reviewer', 'devops-maintainer']
  .map((n) => new URL(`../../.templates/agents/${n}.md`, import.meta.url));

const section = (path: URL): string => {
  const text = readFileSync(path, 'utf8');
  const start = text.indexOf('<!-- task-board-ops:start -->');
  const end = text.indexOf('<!-- task-board-ops:end -->');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return text.slice(start, end);
};

describe('agent templates', () => {
  it('carry a byte-identical task board section', () => {
    const first = section(FILES[0]!);
    for (const file of FILES.slice(1)) expect(section(file)).toBe(first);
    expect(first).toContain('/api/tasks');
    expect(first).toContain('expected_status');
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npm test -- templates`
Expected: FAIL - markers absent.

- [ ] **Step 3: Write the section once and paste it into all six**

Content: the board address (`http://127.0.0.1:3005`), the same principal token as `/send`, the endpoint list with one `curl` example for a move, and the rules - capabilities come from your role (list them from `GET /api/tasks/meta`), forward moves need satisfied dependencies, always send `expected_status`, use `external_ref` when retrying a create, a refusal stops the task and is reported (same rule as a refused send).
Then one line per role, outside the markers: coordinator (all operations, plans work into tasks), scrum-master (creates tasks from plans, sets dependencies and gates), product-architect (creates and refines tasks, cannot assign), developer (moves own work forward, comments), qa-reviewer (moves out of Testing, comments), devops-maintainer (moves deployment-phase work, comments).

- [ ] **Step 4: Run to verify it passes**

Run: `npm test -- templates`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add .templates/agents server/test/templates.test.ts
git commit -m "docs (v1): task board operations in agent templates"
```

---

### Task 13: Docs sync and full-suite verification

**Files:**
- Modify: `README.md` (Projects module description: real tasks, agent-driven, Settings for tags and roles)
- Modify: `docs/tech-stack.md` only if a dependency was added (it should not be)

- [ ] **Step 1: Update the README** - replace the sentence that describes the flow board as seeded sample data; state that agents drive the board over the HTTP API and the human watches it live; name the Settings entry for tags and role capabilities.

- [ ] **Step 2: Run every suite**

Run: `npm test` then `npm test -w web` then `npm run build -w web`
Expected: all green; the export completes.

- [ ] **Step 3: Verify by hand**

Start the server, connect the dashboard, create one task with a boss token, move it, add a dependency, confirm the card blocks and the board updates without reloading.

- [ ] **Step 4: Commit**

```bash
git add README.md
git commit -m "docs (v1): projects module docs for the task board"
```
