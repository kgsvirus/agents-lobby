// Task <-> backlog integration (0014): linkage through task create/patch, the
// real completion gate, sprint/backlog linked-task projections, and the
// two-connection races. Real SQLite; every refusal asserts the persisted rows.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/infrastructure/config/index.js';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { seedTaskDefaults } from '../src/modules/tasks/infrastructure/seed.js';
import type { Caller } from '../src/modules/tasks/application/caller.js';
import { PlanningService } from '../src/modules/planning/application/planning-service.js';
import { BacklogRepository } from '../src/modules/planning/infrastructure/backlog-repository.js';
import { SprintRepository } from '../src/modules/planning/infrastructure/sprint-repository.js';
import { SprintService } from '../src/modules/planning/application/sprint-service.js';
import { TaskRepository } from '../src/modules/tasks/infrastructure/task-repository.js';
import type { BacklogStore, SprintStore } from '../src/modules/planning/application/ports.js';
import { fakeOpenCode } from './chat-fakes.js';
import { issuePassVerdict, makeConfig, registerProject, tempDir } from './helpers.js';

const REGISTRY = {
  serverUrl: 'http://localhost:4096',
  boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
  agents: [
    { name: 'sm', project: 'TaskFlow', session: 'ses_sm', role: 'scrum-master' },
    { name: 'dev', project: 'TaskFlow', session: 'ses_dev', role: 'developer' },
    { name: 'sm-other', project: 'Other', session: 'ses_smo', role: 'scrum-master' },
  ],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-boss': { name: 'boss', kind: 'boss' },
    'tok-sm': { name: 'sm', kind: 'agent' },
    'tok-dev': { name: 'dev', kind: 'agent' },
    'tok-sm-other': { name: 'sm-other', kind: 'agent' },
  },
};

async function setupApp(): Promise<{ app: FastifyInstance; config: AppConfig }> {
  const dir = tempDir();
  const registryPath = `${dir}/agents.json`;
  writeFileSync(registryPath, JSON.stringify(REGISTRY));
  const projectsDir = `${dir}/projects`;
  mkdirSync(`${projectsDir}/TaskFlow`, { recursive: true });
  mkdirSync(`${projectsDir}/Other`, { recursive: true });
  const peerAuthFile = `${dir}/peer-auth.json`;
  writeFileSync(peerAuthFile, JSON.stringify({ tokens: PEER_AUTH.tokens }));
  const config = makeConfig(
    dir,
    { LOBBY_REGISTRY_PATH: registryPath, LOBBY_PROJECTS_DIR: projectsDir },
    `${dir}/server.auth.json`,
    peerAuthFile,
  );
  const app = buildApp(config, { opencode: fakeOpenCode().integration });
  await registerProject(app, 'TaskFlow', join(projectsDir, 'TaskFlow'));
  await registerProject(app, 'Other', join(projectsDir, 'Other'));
  return { app, config };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

const post = (app: FastifyInstance, url: string, payload: unknown, token = 'tok-human') =>
  app.inject({ method: 'POST', url, headers: auth(token), payload });

const patch = (app: FastifyInstance, url: string, payload: unknown, token = 'tok-human') =>
  app.inject({ method: 'PATCH', url, headers: auth(token), payload });

async function readyItem(
  app: FastifyInstance,
  title: string,
  project = 'TaskFlow',
): Promise<{ id: number; number: number }> {
  const created = await post(app, '/api/backlog', {
    project,
    title,
    type: 'feature',
    acceptance_criteria: 'green',
  });
  expect(created.statusCode).toBe(200);
  const item = created.json() as { id: number; number: number };
  expect((await post(app, `/api/backlog/${item.id}/ready`, {})).statusCode).toBe(200);
  return item;
}

async function createTask(
  app: FastifyInstance,
  title: string,
  project = 'TaskFlow',
  backlogItemId?: number,
): Promise<Record<string, any>> {
  if (backlogItemId !== undefined) {
    // One identity: a new item already carries its same-id work row.
    const existing = await app.inject({
      method: 'GET',
      url: `/api/tasks/${backlogItemId}`,
      headers: auth('tok-human'),
    });
    expect(existing.statusCode).toBe(200);
    return existing.json();
  }
  const res = await post(app, '/api/tasks', {
    project,
    phase: 0,
    title,
  });
  expect(res.statusCode).toBe(200);
  return res.json();
}

const move = async (app: FastifyInstance, id: number, to: string, expected: string) => {
  // The human creates these tasks, so the boss supplies the Done decision.
  if (to === 'Done') {
    const verdictId = await issuePassVerdict(app, id);
    await post(app, `/api/tasks/${id}/approvals`, { decision: 'approved', verdict_id: verdictId }, 'tok-boss');
  }
  return post(app, `/api/tasks/${id}/move`, { to_status: to, expected_status: expected });
};

function rows(config: AppConfig): Database.Database {
  return new Database(config.dbPath, { readonly: true });
}

describe('task-backlog linkage', () => {
  it('links on create, reads the item context, relinks and unlinks with events', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const item = await readyItem(app, 'linked item');
      const task = await createTask(app, 'task', 'TaskFlow', item.id);
      expect(task.backlog_item_id).toBe(item.id);
      expect(task.backlog_item).toMatchObject({
        id: item.id,
        number: item.number,
        title: 'linked item',
        sprint: null,
      });

      const detail = await app.inject({
        method: 'GET',
        url: `/api/tasks/${task.id}`,
        headers: auth('tok-human'),
      });
      expect(detail.json().backlog_item).toMatchObject({ id: item.id, number: item.number });

      const second = await readyItem(app, 'second item');
      const refused = await patch(app, `/api/tasks/${task.id}`, { backlog_item_id: second.id });
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.code).toBe('item_already_has_work_row');

      const unlinked = await patch(app, `/api/tasks/${task.id}`, { backlog_item_id: null });
      expect(unlinked.statusCode).toBe(200);
      expect(unlinked.json().backlog_item_id).toBeNull();
      expect(unlinked.json().backlog_item).toBeNull();

      // The own work row may carry its own item link again (task id = item id).
      const relinked = await patch(app, `/api/tasks/${task.id}`, { backlog_item_id: item.id });
      expect(relinked.statusCode).toBe(200);
      expect(relinked.json().backlog_item.id).toBe(item.id);

      const events = (
        await app.inject({ method: 'GET', url: `/api/tasks/${task.id}`, headers: auth('tok-human') })
      ).json().events as Array<{ field: string | null }>;
      expect(events.filter((event) => event.field === 'backlog_item_id')).toHaveLength(2);

      const db = rows(config);
      expect(db.prepare('SELECT backlog_item_id FROM tasks WHERE id = ?').get(task.id)).toEqual({
        backlog_item_id: item.id,
      });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('refuses a cross-project or unknown link on create and patch, writing nothing', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const otherItem = await readyItem(app, 'other item', 'Other');
      const created = await post(app, '/api/tasks', {
        project: 'TaskFlow',
        phase: 0,
        title: 'cross',
        backlog_item_id: otherItem.id,
      });
      expect(created.statusCode).toBe(409);
      expect(created.json().error.code).toBe('project_mismatch');

      const unknown = await post(app, '/api/tasks', {
        project: 'TaskFlow',
        phase: 0,
        title: 'unknown',
        backlog_item_id: 9999,
      });
      expect(unknown.statusCode).toBe(404);
      expect(unknown.json().error.code).toBe('item_not_found');

      const item = await readyItem(app, 'own item');
      const task = await createTask(app, 'task');
      const before = rows(config);
      const rowBefore = before.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
      before.close();

      const crossPatch = await patch(app, `/api/tasks/${task.id}`, {
        backlog_item_id: otherItem.id,
      });
      expect(crossPatch.statusCode).toBe(409);
      expect(crossPatch.json().error.code).toBe('project_mismatch');
      const unknownPatch = await patch(app, `/api/tasks/${task.id}`, { backlog_item_id: 9999 });
      expect(unknownPatch.statusCode).toBe(404);
      expect(unknownPatch.json().error.code).toBe('item_not_found');

      // Refusals wrote nothing: the full row is byte-identical.
      const afterRefusals = rows(config);
      expect(afterRefusals.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id)).toEqual(rowBefore);
      afterRefusals.close();

      // An item that owns its work row refuses another row's link.
      const owned = await patch(app, `/api/tasks/${task.id}`, { backlog_item_id: item.id });
      expect(owned.statusCode).toBe(409);
      expect(owned.json().error.code).toBe('item_already_has_work_row');
      const after = rows(config);
      expect(after.prepare('SELECT backlog_item_id FROM tasks WHERE id = ?').get(task.id)).toEqual({
        backlog_item_id: null,
      });
      after.close();
    } finally {
      await app.close();
    }
  });

  it('keeps project isolation on task reads', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const otherItem = await readyItem(app, 'other', 'Other');
      const otherTask = await createTask(app, 'other task', 'Other', otherItem.id);
      const cross = await app.inject({
        method: 'GET',
        url: `/api/tasks/${otherTask.id}`,
        headers: auth('tok-dev'),
      });
      expect(cross.statusCode).toBe(403);
      expect(cross.json().error.code).toBe('project_forbidden');
      const list = await app.inject({
        method: 'GET',
        url: '/api/tasks?project=Other',
        headers: auth('tok-dev'),
      });
      expect(list.statusCode).toBe(403);
      expect(list.json().error.code).toBe('project_forbidden');
    } finally {
      await app.close();
    }
  });

  it('refuses a hard delete of a linked backlog item (FK RESTRICT, no 500 path)', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const item = await readyItem(app, 'protected');
      await createTask(app, 'linked', 'TaskFlow', item.id);
      const raw = new Database(config.dbPath);
      expect(() => raw.prepare('DELETE FROM backlog_items WHERE id = ?').run(item.id)).toThrow();
      raw.close();
      const db = rows(config);
      expect(db.prepare('SELECT COUNT(*) AS n FROM backlog_items WHERE id = ?').get(item.id)).toEqual({ n: 1 });
      db.close();
    } finally {
      await app.close();
    }
  });
});

describe('completion gate', () => {
  it('completes when every linked task is Done and writes no override', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const item = await readyItem(app, 'all done');
      const task = await createTask(app, 'task', 'TaskFlow', item.id);
      expect((await move(app, task.id, 'Done', 'To do')).statusCode).toBe(200);

      const done = await post(app, `/api/backlog/${item.id}/done`, {});
      expect(done.statusCode).toBe(200);
      expect(done.json()).toMatchObject({
        status: 'done',
        done_override_actor: null,
        done_override_reason: null,
        done_override_at: null,
      });
      const db = rows(config);
      expect(
        db
          .prepare('SELECT status, done_override_actor, done_override_reason, done_override_at FROM backlog_items WHERE id = ?')
          .get(item.id),
      ).toEqual({
        status: 'done',
        done_override_actor: null,
        done_override_reason: null,
        done_override_at: null,
      });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('refuses with no_linked_tasks or open_tasks and leaves the row byte-identical', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      for (const [title, linked, reason] of [
        ['no links', false, 'no_linked_tasks'],
        ['open link', true, 'open_tasks'],
      ] as const) {
        const item = await readyItem(app, title);
        if (linked) {
          await createTask(app, 'open task', 'TaskFlow', item.id);
        } else {
          // A new item has a same-id work row; remove it to test the legacy
          // no_linked_tasks branch.
          const cleanup = new Database(config.dbPath);
          cleanup.prepare('DELETE FROM task_events WHERE task_id = ?').run(item.id);
          cleanup.prepare('DELETE FROM tasks WHERE backlog_item_id = ?').run(item.id);
          cleanup.close();
        }
        const before = rows(config);
        const rowBefore = before.prepare('SELECT * FROM backlog_items WHERE id = ?').get(item.id);
        before.close();

        const refused = await post(app, `/api/backlog/${item.id}/done`, {});
        expect(refused.statusCode).toBe(409);
        expect(refused.json().error.code).toBe('item_not_completable');
        expect(refused.json().error.details).toEqual({ reason });

        const after = rows(config);
        expect(after.prepare('SELECT * FROM backlog_items WHERE id = ?').get(item.id)).toEqual(rowBefore);
        after.close();
      }
    } finally {
      await app.close();
    }
  });

  it('accepts a human/boss override trio and refuses an agent override', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const item = await readyItem(app, 'override');
      await createTask(app, 'open task', 'TaskFlow', item.id);

      const before = rows(config);
      const rowBefore = before.prepare('SELECT * FROM backlog_items WHERE id = ?').get(item.id);
      before.close();

      const agent = await post(app, `/api/backlog/${item.id}/done`, { override_reason: 'ship' }, 'tok-sm');
      expect(agent.statusCode).toBe(403);
      expect(agent.json().error.code).toBe('override_forbidden');
      const db = rows(config);
      expect(db.prepare('SELECT * FROM backlog_items WHERE id = ?').get(item.id)).toEqual(rowBefore);
      db.close();

      const human = await post(app, `/api/backlog/${item.id}/done`, { override_reason: 'ship it' });
      expect(human.statusCode).toBe(200);
      expect(human.json()).toMatchObject({
        status: 'done',
        done_override_actor: 'human',
        done_override_reason: 'ship it',
      });
      const after = rows(config);
      expect(
        after
          .prepare('SELECT done_override_actor, done_override_reason, done_override_at FROM backlog_items WHERE id = ?')
          .get(item.id),
      ).toEqual({
        done_override_actor: 'human',
        done_override_reason: 'ship it',
        done_override_at: expect.any(String),
      });
      after.close();
    } finally {
      await app.close();
    }
  });

  it('keeps the status precedence: dropped, done and open are decided before the gate', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const dropped = await readyItem(app, 'dropped');
      await post(app, `/api/backlog/${dropped.id}/drop`, {});
      const droppedDone = await post(app, `/api/backlog/${dropped.id}/done`, {});
      expect(droppedDone.statusCode).toBe(409);
      expect(droppedDone.json().error.code).toBe('item_dropped');

      const open = await post(app, '/api/backlog', { project: 'TaskFlow', title: 'open item', type: 'feature' });
      const openDone = await post(app, `/api/backlog/${(open.json() as { id: number }).id}/done`, {});
      expect(openDone.statusCode).toBe(409);
      expect(openDone.json().error.code).toBe('item_not_ready');

      const done = await readyItem(app, 'done no-op');
      // No link, but a human override completes it; a second done is a 200 no-op.
      expect((await post(app, `/api/backlog/${done.id}/done`, { override_reason: 'x' })).statusCode).toBe(200);
      const again = await post(app, `/api/backlog/${done.id}/done`, {});
      expect(again.statusCode).toBe(200);
      expect(again.json().status).toBe('done');
    } finally {
      await app.close();
    }
  });
});

describe('sprint/task integration', () => {
  it('exposes linked-task state in sprint detail and the backlog read model', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const item = await readyItem(app, 'scheduled with task');
      const task = await createTask(app, 'done task', 'TaskFlow', item.id);
      await move(app, task.id, 'Done', 'To do');
      const sprint = await post(app, '/api/sprints', { project: 'TaskFlow', name: 'S', goal: 'g' });
      const sprintId = (sprint.json() as { id: number }).id;
      expect((await post(app, `/api/sprints/${sprintId}/items`, { backlog_item_id: item.id })).statusCode).toBe(200);

      const sprintDetail = (
        await app.inject({ method: 'GET', url: `/api/sprints/${sprintId}`, headers: auth('tok-human') })
      ).json() as { items: Array<Record<string, unknown>> };
      expect(sprintDetail.items[0]).toMatchObject({
        backlog_item_id: item.id,
        linked_tasks: 1,
        linked_tasks_done: 1,
      });

      const list = (
        await app.inject({ method: 'GET', url: '/api/backlog?project=TaskFlow', headers: auth('tok-human') })
      ).json() as Array<Record<string, any>>;
      expect(list.find((entry) => entry.id === item.id)).toMatchObject({
        linked_tasks: 1,
        linked_tasks_done: 1,
        sprint: { id: sprintId, number: 1, name: 'S', status: 'planned' },
      });
    } finally {
      await app.close();
    }
  });

  it('carryover with linked tasks preserves history and creates no task or backlog rows', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const finished = await readyItem(app, 'finished');
      const finishedTask = await createTask(app, 'finished task', 'TaskFlow', finished.id);
      const carried = await readyItem(app, 'carried');
      const carriedTask = await createTask(app, 'carried task', 'TaskFlow', carried.id);

      const sprint = (
        await post(app, '/api/sprints', { project: 'TaskFlow', name: 'closing', goal: 'g' })
      ).json() as { id: number };
      // Schedule while both items are still ready and start, then finish one
      // mid-sprint: readiness is rechecked at start.
      expect((await post(app, `/api/sprints/${sprint.id}/items`, { backlog_item_id: finished.id })).statusCode).toBe(200);
      expect((await post(app, `/api/sprints/${sprint.id}/items`, { backlog_item_id: carried.id })).statusCode).toBe(200);
      expect((await post(app, `/api/sprints/${sprint.id}/start`, {})).statusCode).toBe(200);
      expect((await move(app, finishedTask.id, 'Done', 'To do')).statusCode).toBe(200);
      expect((await post(app, `/api/backlog/${finished.id}/done`, {})).statusCode).toBe(200);
      const successor = (
        await post(app, '/api/sprints', { project: 'TaskFlow', name: 'next', goal: 'g' })
      ).json() as { id: number };

      const before = rows(config);
      const countsBefore = {
        tasks: (before.prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n,
        items: (before.prepare('SELECT COUNT(*) AS n FROM backlog_items').get() as { n: number }).n,
      };
      before.close();

      const completed = await post(app, `/api/sprints/${sprint.id}/complete`, {
        carryover_to_sprint_id: successor.id,
      });
      expect(completed.statusCode).toBe(200);

      const after = rows(config);
      expect({
        tasks: (after.prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n,
        items: (after.prepare('SELECT COUNT(*) AS n FROM backlog_items').get() as { n: number }).n,
      }).toEqual(countsBefore);
      expect(
        after.prepare('SELECT backlog_item_id, outcome FROM sprint_items WHERE sprint_id = ? ORDER BY backlog_item_id').all(sprint.id),
      ).toEqual([
        { backlog_item_id: finished.id, outcome: 'completed' },
        { backlog_item_id: carried.id, outcome: 'carried' },
      ]);
      expect(
        after.prepare('SELECT backlog_item_id FROM sprint_items WHERE sprint_id = ?').all(successor.id),
      ).toEqual([{ backlog_item_id: carried.id }]);
      // The tasks are untouched by carryover.
      expect(after.prepare('SELECT id, status, backlog_item_id FROM tasks ORDER BY id').all()).toEqual([
        { id: finishedTask.id, status: 'Done', backlog_item_id: finished.id },
        { id: carriedTask.id, status: 'To do', backlog_item_id: carried.id },
      ]);
      after.close();
    } finally {
      await app.close();
    }
  });
});

// --- Two independent better-sqlite3 connections -----------------------------

const HUMAN: Caller = { name: 'human', kind: 'human', role: 'human', projects: null };

function seededDb(config: AppConfig) {
  const handle = openDatabase(config.dbPath);
  return handle;
}

describe('two-connection concurrency', () => {
  it('loses a concurrent cross-sprint add to the unique guard, never 500', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const item = await readyItem(app, 'shared item');
      const a = (await post(app, '/api/sprints', { project: 'TaskFlow', name: 'A', goal: 'g' })).json() as {
        id: number;
      };
      const b = (await post(app, '/api/sprints', { project: 'TaskFlow', name: 'B', goal: 'g' })).json() as {
        id: number;
      };
      const projectReader = new Database(config.dbPath, { readonly: true });
      const projects = projectReader
        .prepare('SELECT id, name FROM registered_projects')
        .all() as Array<{ id: number; name: string }>;
      projectReader.close();
      const projectId = projects.find((project) => project.name === 'TaskFlow')!.id;

      const first = seededDb(config);
      const second = seededDb(config);
      const listProjects = async () => [{ id: projectId, name: 'TaskFlow' }];
      const serviceFirst = new SprintService({
        store: new SprintRepository(first.sqlite),
        backlog: new BacklogRepository(first.sqlite),
        listProjects,
      });
      const serviceSecond = new SprintService({
        store: new SprintRepository(second.sqlite),
        backlog: new BacklogRepository(second.sqlite),
        listProjects,
      });

      // Connection B commits the open membership first.
      await serviceSecond.addItem(HUMAN, b.id, item.id);

      // Connection A's pre-check is stale (the proxy returns not-found after B
      // committed); its insert must hit the real partial unique and map to 409.
      let interleaved = false;
      const staleStore = new Proxy(new SprintRepository(first.sqlite), {
        get(target, property, receiver) {
          if (property === 'findOpenMembershipForItem') {
            return () => {
              interleaved = true;
              const seen = new Database(config.dbPath, { readonly: true })
                .prepare('SELECT COUNT(*) AS n FROM sprint_items WHERE backlog_item_id = ? AND removed_at IS NULL')
                .get(item.id) as { n: number };
              expect(seen).toEqual({ n: 1 }); // B's row really exists on disk
              return null;
            };
          }
          const value = Reflect.get(target, property, receiver) as unknown;
          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      }) as SprintStore;
      const staleService = new SprintService({
        store: staleStore,
        backlog: new BacklogRepository(first.sqlite),
        listProjects,
      });

      await expect(staleService.addItem(HUMAN, a.id, item.id)).rejects.toMatchObject({
        statusCode: 409,
        code: 'item_already_scheduled',
      });
      expect(interleaved).toBe(true);

      const db = rows(config);
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM sprint_items WHERE backlog_item_id = ? AND removed_at IS NULL').get(item.id),
      ).toEqual({ n: 1 });
      expect(db.prepare('SELECT COUNT(*) AS n FROM sprint_items WHERE sprint_id = ?').get(a.id)).toEqual({ n: 0 });
      db.close();
      first.sqlite.close();
      second.sqlite.close();
    } finally {
      await app.close();
    }
  });

  it('uses the in-transaction task state for the completion gate (Done -> open flips to refusal)', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const item = await readyItem(app, 'race item');
      const task = await createTask(app, 'race task', 'TaskFlow', item.id);
      expect((await move(app, task.id, 'Done', 'To do')).statusCode).toBe(200);

      const writer = seededDb(config);
      const other = new Database(config.dbPath);
      const projects = (writer.sqlite.prepare('SELECT id, name FROM registered_projects').all() as Array<{
        id: number;
        name: string;
      }>);
      const projectId = projects.find((project) => project.name === 'TaskFlow')!.id;

      let interleaved = false;
      const store = new Proxy(new BacklogRepository(writer.sqlite), {
        get(target, property, receiver) {
          if (property === 'transaction') {
            return (fn: () => unknown) => {
              if (!interleaved) {
                interleaved = true;
                // Flip Done -> On-going between the service pre-read and the write.
                other.prepare("UPDATE tasks SET status = 'On-going' WHERE id = ?").run(task.id);
              }
              return target.transaction(fn);
            };
          }
          const value = Reflect.get(target, property, receiver) as unknown;
          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      }) as BacklogStore;
      const planning = new PlanningService({
        store,
        listProjects: async () => [{ id: projectId, name: 'TaskFlow' }],
        linkedTasksOf: (itemId) => new TaskRepository(writer.sqlite).linkedTasksOf(itemId),
        membershipsOf: () => [],
      });

      await expect(planning.done(HUMAN, item.id)).rejects.toMatchObject({
        statusCode: 409,
        code: 'item_not_completable',
        details: { reason: 'open_tasks' },
      });
      expect(interleaved).toBe(true);
      expect(writer.sqlite.prepare('SELECT status FROM tasks WHERE id = ?').get(task.id)).toEqual({
        status: 'On-going',
      });
      expect(writer.sqlite.prepare('SELECT status FROM backlog_items WHERE id = ?').get(item.id)).toEqual({
        status: 'ready',
      });
      other.close();
      writer.sqlite.close();
    } finally {
      await app.close();
    }
  });

  it('uses the in-transaction task state for the completion gate (open -> Done flips to success)', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const item = await readyItem(app, 'race item 2');
      const task = await createTask(app, 'race task 2', 'TaskFlow', item.id); // To do

      const writer = seededDb(config);
      const other = new Database(config.dbPath);
      const projects = (writer.sqlite.prepare('SELECT id, name FROM registered_projects').all() as Array<{
        id: number;
        name: string;
      }>);
      const projectId = projects.find((project) => project.name === 'TaskFlow')!.id;

      let interleaved = false;
      const store = new Proxy(new BacklogRepository(writer.sqlite), {
        get(target, property, receiver) {
          if (property === 'transaction') {
            return (fn: () => unknown) => {
              if (!interleaved) {
                interleaved = true;
                other.prepare("UPDATE tasks SET status = 'Done' WHERE id = ?").run(task.id);
              }
              return target.transaction(fn);
            };
          }
          const value = Reflect.get(target, property, receiver) as unknown;
          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      }) as BacklogStore;
      const planning = new PlanningService({
        store,
        listProjects: async () => [{ id: projectId, name: 'TaskFlow' }],
        linkedTasksOf: (itemId) => new TaskRepository(writer.sqlite).linkedTasksOf(itemId),
        membershipsOf: () => [],
      });

      const done = await planning.done(HUMAN, item.id);
      expect(done.status).toBe('done');
      expect(done.doneOverrideActor).toBeNull();
      expect(interleaved).toBe(true);
      expect(writer.sqlite.prepare('SELECT status FROM tasks WHERE id = ?').get(task.id)).toEqual({
        status: 'Done',
      });
      other.close();
      writer.sqlite.close();
    } finally {
      await app.close();
    }
  });
});
