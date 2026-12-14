// Task moves: expected-status conflict, the dependency gate on forward moves,
// backward moves, and the moved event. Setup mirrors tasks-routes.test.ts: a
// temp registry, peer-auth file and projects folder.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { fakeOpenCode } from './chat-fakes.js';
import { issuePassVerdict, makeConfig, registerProject, tempDir } from './helpers.js';

const REGISTRY = {
  serverUrl: 'http://localhost:4096',
  boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
  agents: [{ name: 'dev', project: 'TaskFlow', session: 'ses_dev', role: 'developer' }],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-dev': { name: 'dev', kind: 'agent' },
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
  return { app };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

interface CreatedTask {
  id: number;
  status: string;
}

async function createTask(
  app: FastifyInstance,
  payload: Record<string, unknown>,
): Promise<CreatedTask> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/tasks',
    headers: auth('tok-boss'),
    payload: { project: 'TaskFlow', phase: 3, ...payload },
  });
  expect(res.statusCode).toBe(200);
  return res.json();
}

async function move(
  app: FastifyInstance,
  id: number,
  to: string,
  expected: string,
  token = 'tok-boss',
) {
  // A Done transition needs a decision for the current pair. The boss creates
  // these fixtures, so the human records the approval (never self-approval).
  if (to === 'For approval') {
    await issuePassVerdict(app, id);
  }
  if (to === 'Done') {
    await app.inject({
      method: 'POST',
      url: `/api/tasks/${id}/approvals`,
      headers: auth('tok-human'),
      payload: { decision: 'approved', verdict_id: await issuePassVerdict(app, id) },
    });
  }
  return app.inject({
    method: 'POST',
    url: `/api/tasks/${id}/move`,
    headers: auth(token),
    payload: { to_status: to, expected_status: expected },
  });
}

async function detail(app: FastifyInstance, id: number) {
  const res = await app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: auth('tok-boss') });
  expect(res.statusCode).toBe(200);
  return res.json();
}

describe('task moves', () => {
  it('moves a task forward and records a moved event', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const busEvents: Array<{ type: string; payload: unknown }> = [];
      app.bus.subscribe((event) => {
        if (event.type === 'task.moved') busEvents.push({ type: event.type, payload: event.payload });
      });
      const task = await createTask(app, { title: 'Move me' });

      const res = await move(app, task.id, 'On-going', 'To do');

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ id: task.id, status: 'On-going' });
      const events = (await detail(app, task.id)).events;
      expect(events.map((e: { kind: string }) => e.kind)).toEqual([
        'created',
        'moved',
        'handed_off',
      ]);
      expect(events[1]).toMatchObject({
        kind: 'moved',
        old_value: 'To do',
        new_value: 'On-going',
        actor: 'boss',
      });
      expect(events[2]).toMatchObject({
        kind: 'handed_off',
        field: 'assignee',
        old_value: null,
        new_value: null,
        body: null,
      });
      expect(busEvents).toContainEqual({
        type: 'task.moved',
        payload: { taskId: task.id, from: 'To do', to: 'On-going', actor: 'boss' },
      });
    } finally {
      await app.close();
    }
  });

  it('refuses a stale expected_status with 409 status_conflict and the current status in details', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app, { title: 'Contended' });
      expect((await move(app, task.id, 'On-going', 'To do')).statusCode).toBe(200);

      const res = await move(app, task.id, 'Ready for testing', 'To do');

      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('status_conflict');
      expect(res.json().error.details).toEqual({ status: 'On-going' });
      expect((await detail(app, task.id)).status).toBe('On-going');
    } finally {
      await app.close();
    }
  });

  it('refuses an arbitrary backward move and allows the declared ones without a gate check', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const parent = await createTask(app, { title: 'Gate parent' });
      // Walk the parent to Testing, the gate status the child waits on.
      expect((await move(app, parent.id, 'On-going', 'To do')).statusCode).toBe(200);
      expect((await move(app, parent.id, 'Ready for testing', 'On-going')).statusCode).toBe(200);
      expect((await move(app, parent.id, 'Testing', 'Ready for testing')).statusCode).toBe(200);
      const child = await createTask(app, {
        title: 'Gated child',
        dependencies: [{ depends_on_task_id: parent.id, gate_status: 'Testing' }],
      });
      // Work starts at On-going (#27): reach Testing through the normal path.
      expect((await move(app, child.id, 'On-going', 'To do')).statusCode).toBe(200);
      expect((await move(app, child.id, 'Ready for testing', 'On-going')).statusCode).toBe(200);
      expect((await move(app, child.id, 'Testing', 'Ready for testing')).statusCode).toBe(200);
      // Break the gate: the parent is unscheduled to To do (a declared move).
      expect((await move(app, parent.id, 'To do', 'Testing')).statusCode).toBe(200);
      // The gate now blocks a forward move ...
      expect((await move(app, child.id, 'For approval', 'Testing')).statusCode).toBe(409);
      // An arbitrary backward move is not declared at all.
      const arbitrary = await move(app, child.id, 'Ready for testing', 'Testing');
      expect(arbitrary.statusCode).toBe(409);
      expect(arbitrary.json().error.code).toBe('stage_not_allowed');
      // ... but the declared backward form (a failed test) skips the gate.
      const backward = await move(app, child.id, 'On-going', 'Testing');
      expect(backward.statusCode).toBe(200);
      expect(backward.json()).toMatchObject({ status: 'On-going' });
    } finally {
      await app.close();
    }
  });

  it('refuses a To do jump to Ready for testing, Testing or For approval (409 work_not_started)', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      for (const target of ['Ready for testing', 'Testing', 'For approval']) {
        const task = await createTask(app, { title: `skip start ${target}` });
        const res = await move(app, task.id, target, 'To do');
        expect(res.statusCode).toBe(409);
        expect(res.json().error.code).toBe('work_not_started');
        // Refused means nothing changed: status, revision and events.
        const after = await detail(app, task.id);
        expect(after.status).toBe('To do');
        expect(after.revision).toBe(1);
        expect(after.events.map((event: { kind: string }) => event.kind)).toEqual(['created']);
      }

      // The allowed start, and every move from On-going onward, still works.
      const started = await createTask(app, { title: 'started properly' });
      expect((await move(app, started.id, 'On-going', 'To do')).statusCode).toBe(200);
      expect((await move(app, started.id, 'Ready for testing', 'On-going')).statusCode).toBe(200);
      expect((await move(app, started.id, 'Testing', 'Ready for testing')).statusCode).toBe(200);
      expect((await move(app, started.id, 'For approval', 'Testing')).statusCode).toBe(200);
      // A backward move from beyond On-going is untouched.
      const backward = await move(app, started.id, 'On-going', 'For approval');
      expect(backward.statusCode).toBe(200);
      expect(backward.json()).toMatchObject({ status: 'On-going' });
    } finally {
      await app.close();
    }
  });

  it('blocks a forward move while a gate is unsatisfied (409 blocked_by_dependency, all blockers listed)', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const first = await createTask(app, { title: 'Parent one' });
      const second = await createTask(app, { title: 'Parent two' });
      const child = await createTask(app, {
        title: 'Blocked child',
        dependencies: [
          { depends_on_task_id: first.id, gate_status: 'Done' },
          { depends_on_task_id: second.id, gate_status: 'On-going' },
        ],
      });

      const res = await move(app, child.id, 'On-going', 'To do');

      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('blocked_by_dependency');
      expect(res.json().error.details).toEqual({
        blockers: [
          { task_id: first.id, status: 'To do', gate_status: 'Done' },
          { task_id: second.id, status: 'To do', gate_status: 'On-going' },
        ],
      });
      expect((await detail(app, child.id)).status).toBe('To do');
    } finally {
      await app.close();
    }
  });

  it('unblocks once the gate task reaches the gate status', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const parent = await createTask(app, { title: 'Parent' });
      const child = await createTask(app, {
        title: 'Waiting child',
        dependencies: [{ depends_on_task_id: parent.id, gate_status: 'On-going' }],
      });
      expect((await move(app, child.id, 'On-going', 'To do')).statusCode).toBe(409);

      expect((await move(app, parent.id, 'On-going', 'To do')).statusCode).toBe(200);
      const res = await move(app, child.id, 'On-going', 'To do');

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ status: 'On-going' });
    } finally {
      await app.close();
    }
  });

  it('still blocks a jump to Done against a Testing gate when the parent sits at On-going', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const parent = await createTask(app, { title: 'Parent at On-going' });
      expect((await move(app, parent.id, 'On-going', 'To do')).statusCode).toBe(200);
      const child = await createTask(app, {
        title: 'Jumper',
        dependencies: [{ depends_on_task_id: parent.id, gate_status: 'Testing' }],
      });

      const res = await move(app, child.id, 'Done', 'To do');

      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('blocked_by_dependency');
      expect(res.json().error.details).toEqual({
        blockers: [{ task_id: parent.id, status: 'On-going', gate_status: 'Testing' }],
      });
      expect((await detail(app, child.id)).status).toBe('To do');
    } finally {
      await app.close();
    }
  });

  it('refuses to leave Done by an arbitrary move', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const parent = await createTask(app, { title: 'Gate owner' });
      expect((await move(app, parent.id, 'Done', 'To do')).statusCode).toBe(200);
      const child = await createTask(app, {
        title: 'Advanced child',
        dependencies: [{ depends_on_task_id: parent.id, gate_status: 'Done' }],
      });
      expect((await move(app, child.id, 'On-going', 'To do')).statusCode).toBe(200);

      // Done is terminal: no arbitrary backward move out of it is declared.
      const res = await move(app, parent.id, 'Testing', 'Done');
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('stage_not_allowed');
      expect((await detail(app, parent.id)).status).toBe('Done');
      expect((await detail(app, child.id)).status).toBe('On-going');
    } finally {
      await app.close();
    }
  });
});
