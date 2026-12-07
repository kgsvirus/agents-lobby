// Task deletion: ownership instead of a capability, the `task.deleted`
// snapshot, dependent notifications and the rows that must go with the task.
// Setup mirrors tasks-edit.test.ts: a temp registry, peer-auth file and
// projects folder.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { openDatabase } from '../src/infrastructure/database/client.js';
import { fakeOpenCode } from './chat-fakes.js';
import { makeConfig, registerProject, tempDir } from './helpers.js';

const REGISTRY = {
  serverUrl: 'http://localhost:4096',
  boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
  agents: [
    { name: 'dev', project: 'TaskFlow', session: 'ses_dev', role: 'coordinator' },
    { name: 'other', project: 'TaskFlow', session: 'ses_other', role: 'developer' },
  ],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-dev': { name: 'dev', kind: 'agent' },
    'tok-other': { name: 'other', kind: 'agent' },
    'tok-boss': { name: 'boss', kind: 'boss' },
  },
};

async function setupApp() {
  const dir = tempDir();
  const registryPath = `${dir}/agents.json`;
  writeFileSync(registryPath, JSON.stringify(REGISTRY));
  const projectsDir = `${dir}/projects`;
  mkdirSync(`${projectsDir}/TaskFlow`, { recursive: true });
  const peerAuthFile = `${dir}/peer-auth.json`;
  writeFileSync(peerAuthFile, JSON.stringify({ tokens: PEER_AUTH.tokens }));
  const config = makeConfig(
    dir,
    { LOBBY_REGISTRY_PATH: registryPath, LOBBY_PROJECTS_DIR: projectsDir },
    `${dir}/server.auth.json`,
    peerAuthFile,
  );
  const app = buildApp(config, { opencode: fakeOpenCode().integration });
  // Known projects are the registry, not the folder listing.
  await registerProject(app, 'TaskFlow', join(projectsDir, 'TaskFlow'));
  return { app, dbPath: config.dbPath };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

interface CreatedTask {
  id: number;
  status: string;
}

async function createTask(
  app: FastifyInstance,
  token: string,
  payload: Record<string, unknown>,
): Promise<CreatedTask> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/tasks',
    headers: auth(token),
    payload: { project: 'TaskFlow', phase: 3, ...payload },
  });
  expect(res.statusCode).toBe(200);
  return res.json();
}

function deleteTask(app: FastifyInstance, id: number, token: string) {
  return app.inject({ method: 'DELETE', url: `/api/tasks/${id}`, headers: auth(token) });
}

function detail(app: FastifyInstance, id: number) {
  return app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: auth('tok-boss') });
}

function move(app: FastifyInstance, id: number, to: string, expected: string) {
  return app.inject({
    method: 'POST',
    url: `/api/tasks/${id}/move`,
    headers: auth('tok-boss'),
    payload: { to_status: to, expected_status: expected },
  });
}

/** Writes on a second connection to the same temp database. */
function runDb(dbPath: string, sql: string, ...params: unknown[]): void {
  const { sqlite } = openDatabase(dbPath);
  try {
    sqlite.prepare(sql).run(...params);
  } finally {
    sqlite.close();
  }
}

/** Counts rows on a second connection to the same temp database. */
function countRows(dbPath: string, sql: string, ...params: unknown[]): number {
  const { sqlite } = openDatabase(dbPath);
  try {
    return (sqlite.prepare(sql).get(...params) as { n: number }).n;
  } finally {
    sqlite.close();
  }
}

interface TaskEventJson {
  kind: string;
  body: string | null;
  actor: string;
}

describe('task delete', () => {
  it('lets the creator delete its own task and publishes the snapshot', async () => {
    const { app, dbPath } = await setupApp();
    try {
      await app.ready();
      const busEvents: Array<{ type: string; payload: unknown }> = [];
      app.bus.subscribe((event) => {
        if (event.type === 'task.deleted') busEvents.push({ type: event.type, payload: event.payload });
      });
      const task = await createTask(app, 'tok-dev', { title: 'Dev owned' });

      const res = await deleteTask(app, task.id, 'tok-dev');

      expect(res.statusCode).toBe(204);
      expect((await detail(app, task.id)).statusCode).toBe(404);
      expect(busEvents).toEqual([
        {
          type: 'task.deleted',
          payload: {
            taskId: task.id,
            project: 'TaskFlow',
            phase: 3,
            title: 'Dev owned',
            actor: 'dev',
          },
        },
      ]);
      expect(
        countRows(dbPath, 'SELECT COUNT(*) AS n FROM task_events WHERE task_id = ?', task.id),
      ).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('refuses a different agent and writes nothing', async () => {
    const { app, dbPath } = await setupApp();
    try {
      await app.ready();
      const busEvents: string[] = [];
      app.bus.subscribe((event) => {
        if (event.type === 'task.deleted') busEvents.push(event.type);
      });
      const task = await createTask(app, 'tok-dev', { title: 'Not yours' });
      const before = countRows(
        dbPath,
        'SELECT COUNT(*) AS n FROM task_events WHERE task_id = ?',
        task.id,
      );

      const res = await deleteTask(app, task.id, 'tok-other');

      expect(res.statusCode).toBe(403);
      expect(res.json().error).toMatchObject({ code: 'not_task_creator' });
      expect((await detail(app, task.id)).statusCode).toBe(200);
      expect(
        countRows(dbPath, 'SELECT COUNT(*) AS n FROM task_events WHERE task_id = ?', task.id),
      ).toBe(before);
      expect(busEvents).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('lets the human delete an agent-created task', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app, 'tok-dev', { title: 'Human removes' });

      const res = await deleteTask(app, task.id, 'tok-human');

      expect(res.statusCode).toBe(204);
      expect((await detail(app, task.id)).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('comments on the dependent, ungates it and removes the gate dependency rows', async () => {
    const { app, dbPath } = await setupApp();
    try {
      await app.ready();
      const commented: Array<{ type: string; payload: unknown }> = [];
      app.bus.subscribe((event) => {
        if (event.type === 'task.commented') {
          commented.push({ type: event.type, payload: event.payload });
        }
      });
      const root = await createTask(app, 'tok-boss', { title: 'Root gate' });
      const gate = await createTask(app, 'tok-dev', {
        title: 'The gate',
        dependencies: [{ depends_on_task_id: root.id }],
      });
      const dependent = await createTask(app, 'tok-boss', {
        title: 'Waiting',
        dependencies: [{ depends_on_task_id: gate.id }],
      });

      // The deleted task is itself the blocked side of a dependency, so the
      // task_id half of the delete has a row to remove.
      expect(
        countRows(
          dbPath,
          'SELECT COUNT(*) AS n FROM task_dependencies WHERE task_id = ?',
          gate.id,
        ),
      ).toBe(1);

      const blocked = await move(app, dependent.id, 'On-going', 'To do');
      expect(blocked.statusCode).toBe(409);
      expect(blocked.json().error.code).toBe('blocked_by_dependency');

      const res = await deleteTask(app, gate.id, 'tok-dev');
      expect(res.statusCode).toBe(204);

      const after = (await detail(app, dependent.id)).json();
      expect(after.dependencies).toEqual([]);
      const comments: TaskEventJson[] = after.events.filter((event) => event.kind === 'commented');
      expect(comments).toHaveLength(1);
      expect(comments[0]).toMatchObject({
        kind: 'commented',
        actor: 'dev',
        body: `Dependency #${gate.id} 'The gate' deleted by dev; this task is no longer gated by it.`,
      });
      expect(commented).toEqual([
        { type: 'task.commented', payload: { taskId: dependent.id, actor: 'dev' } },
      ]);
      expect(
        countRows(
          dbPath,
          'SELECT COUNT(*) AS n FROM task_dependencies WHERE depends_on_task_id = ?',
          gate.id,
        ),
      ).toBe(0);
      expect(
        countRows(
          dbPath,
          'SELECT COUNT(*) AS n FROM task_dependencies WHERE task_id = ?',
          gate.id,
        ),
      ).toBe(0);

      const unblocked = await move(app, dependent.id, 'On-going', 'To do');
      expect(unblocked.statusCode).toBe(200);
      expect(unblocked.json()).toMatchObject({ id: dependent.id, status: 'On-going' });
    } finally {
      await app.close();
    }
  });

  it('deletes a task with no created event only for the human or boss', async () => {
    const { app, dbPath } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app, 'tok-dev', { title: 'No creator row' });
      runDb(dbPath, "DELETE FROM task_events WHERE task_id = ? AND kind = 'created'", task.id);

      const refused = await deleteTask(app, task.id, 'tok-dev');
      expect(refused.statusCode).toBe(403);
      expect(refused.json().error).toMatchObject({ code: 'not_task_creator' });
      expect((await detail(app, task.id)).statusCode).toBe(200);

      const human = await deleteTask(app, task.id, 'tok-human');
      expect(human.statusCode).toBe(204);
      expect((await detail(app, task.id)).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('answers 404 for an unknown task id', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const res = await deleteTask(app, 999_999, 'tok-human');
      expect(res.statusCode).toBe(404);
      expect(res.json().error).toMatchObject({ code: 'task_not_found' });
    } finally {
      await app.close();
    }
  });
});
