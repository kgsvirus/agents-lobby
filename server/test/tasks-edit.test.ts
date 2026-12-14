// Task edits: capability split between title and assignee, one event per
// changed field, dependency add/gate/remove with cycle and project checks,
// and comments. Setup mirrors tasks-move.test.ts: a temp registry, peer-auth
// file and projects folder.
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
  agents: [
    { name: 'dev', project: 'TaskFlow', session: 'ses_dev', role: 'developer' },
    // devops-maintainer carries neither update nor assign: the narrow
    // implementation_ref write is the only edit it can make.
    { name: 'ops', project: 'TaskFlow', session: 'ses_ops', role: 'devops-maintainer' },
    { name: 'ops2', project: 'TaskFlow', session: 'ses_ops2', role: 'devops-maintainer' },
  ],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-dev': { name: 'dev', kind: 'agent' },
    'tok-ops': { name: 'ops', kind: 'agent' },
    'tok-ops2': { name: 'ops2', kind: 'agent' },
    'tok-boss': { name: 'boss', kind: 'boss' },
  },
};

async function setupApp() {
  const dir = tempDir();
  const registryPath = `${dir}/agents.json`;
  writeFileSync(registryPath, JSON.stringify(REGISTRY));
  const projectsDir = `${dir}/projects`;
  mkdirSync(`${projectsDir}/TaskFlow`, { recursive: true });
  mkdirSync(`${projectsDir}/Elsewhere`, { recursive: true });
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
  await registerProject(app, 'Elsewhere', join(projectsDir, 'Elsewhere'));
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

function patchTask(
  app: FastifyInstance,
  id: number,
  payload: Record<string, unknown>,
  token = 'tok-boss',
) {
  return app.inject({
    method: 'PATCH',
    url: `/api/tasks/${id}`,
    headers: auth(token),
    payload,
  });
}

function addDependency(
  app: FastifyInstance,
  id: number,
  dependsOnTaskId: number,
  gateStatus?: string,
  token = 'tok-boss',
) {
  return app.inject({
    method: 'POST',
    url: `/api/tasks/${id}/dependencies`,
    headers: auth(token),
    payload: {
      depends_on_task_id: dependsOnTaskId,
      ...(gateStatus === undefined ? {} : { gate_status: gateStatus }),
    },
  });
}

function setGate(
  app: FastifyInstance,
  id: number,
  dependsOnId: number,
  gateStatus: string,
  token = 'tok-boss',
) {
  return app.inject({
    method: 'PATCH',
    url: `/api/tasks/${id}/dependencies/${dependsOnId}`,
    headers: auth(token),
    payload: { gate_status: gateStatus },
  });
}

function removeDependency(
  app: FastifyInstance,
  id: number,
  dependsOnId: number,
  token = 'tok-boss',
) {
  return app.inject({
    method: 'DELETE',
    url: `/api/tasks/${id}/dependencies/${dependsOnId}`,
    headers: auth(token),
  });
}

function comment(app: FastifyInstance, id: number, body: unknown, token = 'tok-boss') {
  return app.inject({
    method: 'POST',
    url: `/api/tasks/${id}/comments`,
    headers: auth(token),
    payload: { body },
  });
}

async function detail(app: FastifyInstance, id: number) {
  const res = await app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: auth('tok-boss') });
  expect(res.statusCode).toBe(200);
  return res.json();
}

interface TaskEventJson {
  kind: string;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
  body: string | null;
  actor: string;
}

describe('task edits', () => {
  it('assignee needs the assign capability while title needs update', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app, { title: 'Refine me' });

      // The developer role carries update but not assign.
      const titleOnly = await patchTask(app, task.id, { title: 'Refined by dev' }, 'tok-dev');
      expect(titleOnly.statusCode).toBe(200);
      expect(titleOnly.json()).toMatchObject({ title: 'Refined by dev' });

      const assignOnly = await patchTask(app, task.id, { assignee: 'dev' }, 'tok-dev');
      expect(assignOnly.statusCode).toBe(403);
      expect(assignOnly.json().error).toMatchObject({
        code: 'missing_capability',
        details: { capability: 'assign' },
      });

      // All-or-nothing: a mixed patch that lacks assign writes nothing.
      const mixed = await patchTask(app, task.id, { title: 'Half applied', assignee: 'dev' }, 'tok-dev');
      expect(mixed.statusCode).toBe(403);
      const afterRefusals = await detail(app, task.id);
      expect(afterRefusals.title).toBe('Refined by dev');
      expect(afterRefusals.assignee).toBeNull();

      const assigned = await patchTask(app, task.id, { assignee: 'dev' });
      expect(assigned.statusCode).toBe(200);
      expect(assigned.json()).toMatchObject({ assignee: 'dev' });
      expect(
        (await detail(app, task.id)).events.map((e: TaskEventJson) => e.kind),
      ).toEqual(['created', 'updated', 'assigned']);
    } finally {
      await app.close();
    }
  });

  it('lets the current assignee record implementation_ref without the update capability', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app, { title: 'Needs a ref', assignee: 'ops' });

      const res = await patchTask(app, task.id, { implementation_ref: 'abc1234' }, 'tok-ops');

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ implementation_ref: 'abc1234', revision: 2, assignee: 'ops' });
      const after = await detail(app, task.id);
      expect(after).toMatchObject({ implementation_ref: 'abc1234', revision: 2 });
      expect(after.events.at(-1)).toMatchObject({
        kind: 'updated',
        field: 'implementation_ref',
        old_value: null,
        new_value: 'abc1234',
        actor: 'ops',
      });
    } finally {
      await app.close();
    }
  });

  it('refuses implementation_ref from a non-assignee without update, and the narrow path writes no other field', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app, { title: 'Owned by ops', assignee: 'ops' });

      const outsider = await patchTask(app, task.id, { implementation_ref: 'abc1234' }, 'tok-ops2');
      expect(outsider.statusCode).toBe(403);
      expect(outsider.json().error).toMatchObject({
        code: 'missing_capability',
        details: { capability: 'update' },
      });

      // The assignee's narrow path accepts implementation_ref and nothing else.
      const mixed = await patchTask(
        app,
        task.id,
        { implementation_ref: 'abc1234', title: 'Smuggled' },
        'tok-ops',
      );
      expect(mixed.statusCode).toBe(403);
      expect(mixed.json().error).toMatchObject({
        code: 'missing_capability',
        details: { capability: 'update' },
      });

      const after = await detail(app, task.id);
      expect(after).toMatchObject({ implementation_ref: null, title: 'Owned by ops', revision: 1 });
      expect(after.events).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('the assignee ref write bumps the revision and stales an approval for the old pair', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app, {
        title: 'Approved then re-refed',
        assignee: 'ops',
        implementation_ref: 'aaaaaaa',
      });
      const approved = await app.inject({
        method: 'POST',
        url: `/api/tasks/${task.id}/approvals`,
        headers: auth('tok-human'),
        payload: { decision: 'approved', verdict_id: await issuePassVerdict(app, task.id) },
      });
      expect([200, 201]).toContain(approved.statusCode);

      const res = await patchTask(app, task.id, { implementation_ref: 'bbbbbbb' }, 'tok-ops');
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ implementation_ref: 'bbbbbbb', revision: 2 });

      const done = await app.inject({
        method: 'POST',
        url: `/api/tasks/${task.id}/move`,
        headers: auth('tok-boss'),
        payload: { to_status: 'Done', expected_status: 'To do' },
      });
      expect(done.statusCode).toBe(409);
      expect(done.json().error.code).toBe('approval_stale');
    } finally {
      await app.close();
    }
  });

  it('writes one updated event per changed field', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const busEvents: Array<{ type: string; payload: unknown }> = [];
      app.bus.subscribe((event) => {
        if (event.type === 'task.updated') busEvents.push({ type: event.type, payload: event.payload });
      });
      const task = await createTask(app, { title: 'Original' });

      const res = await patchTask(app, task.id, {
        title: 'Renamed',
        description: 'Now described',
        tag_id: 1,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        title: 'Renamed',
        description: 'Now described',
        tag: { id: 1, name: 'spec' },
      });
      const events: TaskEventJson[] = (await detail(app, task.id)).events;
      expect(events.map((e) => e.kind)).toEqual(['created', 'updated', 'updated', 'updated']);
      expect(events.slice(1)).toEqual([
        expect.objectContaining({
          kind: 'updated',
          field: 'title',
          old_value: 'Original',
          new_value: 'Renamed',
          actor: 'boss',
        }),
        expect.objectContaining({
          kind: 'updated',
          field: 'description',
          old_value: null,
          new_value: 'Now described',
          actor: 'boss',
        }),
        expect.objectContaining({
          kind: 'updated',
          field: 'tag_id',
          old_value: null,
          new_value: '1',
          actor: 'boss',
        }),
      ]);
      expect(busEvents).toEqual([
        { type: 'task.updated', payload: { taskId: task.id, field: 'title', actor: 'boss' } },
        { type: 'task.updated', payload: { taskId: task.id, field: 'description', actor: 'boss' } },
        { type: 'task.updated', payload: { taskId: task.id, field: 'tag_id', actor: 'boss' } },
      ]);

      // Re-sending unchanged values writes nothing.
      expect(
        (await patchTask(app, task.id, { title: 'Renamed', description: 'Now described', tag_id: 1 }))
          .statusCode,
      ).toBe(200);
      expect((await detail(app, task.id)).events).toHaveLength(4);
      expect(busEvents).toHaveLength(3);

      // An unknown tag is refused on update and on create before anything writes.
      const badTag = await patchTask(app, task.id, { tag_id: 9999 });
      expect(badTag.statusCode).toBe(404);
      expect(badTag.json().error.code).toBe('tag_not_found');
      // A missing task reports task_not_found before the tag is validated.
      const missingTask = await patchTask(app, 9999, { tag_id: 9999 });
      expect(missingTask.statusCode).toBe(404);
      expect(missingTask.json().error.code).toBe('task_not_found');
      const createBadTag = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: auth('tok-boss'),
        payload: { project: 'TaskFlow', phase: 3, title: 'Tagless', tag_id: 9999 },
      });
      expect(createBadTag.statusCode).toBe(404);
      expect(createBadTag.json().error.code).toBe('tag_not_found');
    } finally {
      await app.close();
    }
  });

  it('refuses a cycle (409 dependency_cycle) including self-dependency', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const a = await createTask(app, { title: 'A' });
      const b = await createTask(app, { title: 'B' });
      const c = await createTask(app, { title: 'C' });

      expect((await addDependency(app, c.id, b.id)).statusCode).toBe(200);
      expect((await addDependency(app, b.id, a.id)).statusCode).toBe(200);

      const cycle = await addDependency(app, a.id, c.id);
      expect(cycle.statusCode).toBe(409);
      expect(cycle.json().error.code).toBe('dependency_cycle');
      expect((await detail(app, a.id)).dependencies).toEqual([]);

      const self = await addDependency(app, a.id, a.id);
      expect(self.statusCode).toBe(409);
      expect(self.json().error.code).toBe('dependency_cycle');

      // A repeated parent in one create is refused instead of hitting the
      // composite primary key as an opaque 500.
      const duplicate = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: auth('tok-boss'),
        payload: {
          project: 'TaskFlow',
          phase: 3,
          title: 'Duplicate dependencies',
          dependencies: [{ depends_on_task_id: a.id }, { depends_on_task_id: a.id }],
        },
      });
      expect(duplicate.statusCode).toBe(400);
      expect(duplicate.json().error.code).toBe('validation_error');

      // Adding a pair that already exists is refused the same way.
      const again = await addDependency(app, c.id, b.id);
      expect(again.statusCode).toBe(400);
      expect(again.json().error.code).toBe('validation_error');
    } finally {
      await app.close();
    }
  });

  it('refuses a cross-project dependency (409 dependency_project_mismatch)', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const mine = await createTask(app, { title: 'Mine' });
      const foreign = await createTask(app, { project: 'Elsewhere', title: 'Foreign' });

      const res = await addDependency(app, mine.id, foreign.id);
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('dependency_project_mismatch');
      expect((await detail(app, mine.id)).dependencies).toEqual([]);

      const createRes = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: auth('tok-boss'),
        payload: {
          project: 'TaskFlow',
          phase: 3,
          title: 'Cross-project at create',
          dependencies: [{ depends_on_task_id: foreign.id }],
        },
      });
      expect(createRes.statusCode).toBe(409);
      expect(createRes.json().error.code).toBe('dependency_project_mismatch');
    } finally {
      await app.close();
    }
  });

  it('changes a gate status and records dependency_changed', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const parent = await createTask(app, { title: 'Gate parent' });
      const child = await createTask(app, {
        title: 'Gate child',
        dependencies: [{ depends_on_task_id: parent.id }],
      });
      const busEvents: Array<{ type: string; payload: unknown }> = [];
      app.bus.subscribe((event) => {
        if (event.type.startsWith('task.')) busEvents.push({ type: event.type, payload: event.payload });
      });

      const res = await setGate(app, child.id, parent.id, 'Testing');

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ id: parent.id, gate_status: 'Testing', status: 'To do' });
      const events: TaskEventJson[] = (await detail(app, child.id)).events;
      expect(events.at(-1)).toMatchObject({
        kind: 'dependency_changed',
        field: 'gate_status',
        old_value: 'Done',
        new_value: 'Testing',
        actor: 'boss',
      });
      expect(events.filter((e) => e.kind === 'dependency_added')).toHaveLength(1);
      expect(events.filter((e) => e.kind === 'dependency_changed')).toHaveLength(1);
      expect(busEvents).toEqual([
        {
          type: 'task.dependency_changed',
          payload: {
            taskId: child.id,
            dependsOnTaskId: parent.id,
            gateStatus: 'Testing',
            actor: 'boss',
          },
        },
      ]);

      // Re-sending the same gate writes nothing.
      expect((await setGate(app, child.id, parent.id, 'Testing')).statusCode).toBe(200);
      expect((await detail(app, child.id)).events).toHaveLength(events.length);
      expect(busEvents).toHaveLength(1);

      const missing = await setGate(app, child.id, 9999, 'Testing');
      expect(missing.statusCode).toBe(404);
      expect(missing.json().error.code).toBe('task_not_found');
    } finally {
      await app.close();
    }
  });

  it('removes a dependency and records dependency_removed', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const parent = await createTask(app, { title: 'Parent' });
      const child = await createTask(app, {
        title: 'Child',
        dependencies: [{ depends_on_task_id: parent.id, gate_status: 'Testing' }],
      });
      const busEvents: Array<{ type: string; payload: unknown }> = [];
      app.bus.subscribe((event) => {
        if (event.type.startsWith('task.')) busEvents.push({ type: event.type, payload: event.payload });
      });

      const res = await removeDependency(app, child.id, parent.id);

      expect(res.statusCode).toBe(204);
      expect(busEvents).toEqual([
        {
          type: 'task.dependency_removed',
          payload: { taskId: child.id, dependsOnTaskId: parent.id, actor: 'boss' },
        },
      ]);
      const after = await detail(app, child.id);
      expect(after.dependencies).toEqual([]);
      expect(after.events.at(-1)).toMatchObject({
        kind: 'dependency_removed',
        field: 'depends_on_task_id',
        old_value: String(parent.id),
        actor: 'boss',
      });

      const again = await removeDependency(app, child.id, parent.id);
      expect(again.statusCode).toBe(404);
      expect(again.json().error.code).toBe('task_not_found');
    } finally {
      await app.close();
    }
  });

  it('appends a comment and returns it from task detail', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app, { title: 'Discuss me' });
      const busEvents: Array<{ type: string; payload: unknown }> = [];
      app.bus.subscribe((event) => {
        if (event.type === 'task.commented') busEvents.push({ type: event.type, payload: event.payload });
      });

      // The developer role carries the comment capability.
      const res = await comment(app, task.id, 'Looks good to me', 'tok-dev');

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        kind: 'commented',
        field: null,
        old_value: null,
        new_value: null,
        body: 'Looks good to me',
        actor: 'dev',
      });
      const events: TaskEventJson[] = (await detail(app, task.id)).events;
      expect(events.at(-1)).toMatchObject({ kind: 'commented', body: 'Looks good to me', actor: 'dev' });
      expect(busEvents).toEqual([
        { type: 'task.commented', payload: { taskId: task.id, actor: 'dev' } },
      ]);

      const missing = await comment(app, 9999, 'Ghost');
      expect(missing.statusCode).toBe(404);
      expect(missing.json().error.code).toBe('task_not_found');
    } finally {
      await app.close();
    }
  });

  it('refuses an empty comment body (400 validation_error)', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app, { title: 'No chatter' });

      const empty = await comment(app, task.id, '');
      expect(empty.statusCode).toBe(400);
      expect(empty.json().error.code).toBe('validation_error');

      const missing = await app.inject({
        method: 'POST',
        url: `/api/tasks/${task.id}/comments`,
        headers: auth('tok-boss'),
        payload: {},
      });
      expect(missing.statusCode).toBe(400);
      expect(missing.json().error.code).toBe('validation_error');

      const tooLong = await comment(app, task.id, 'x'.repeat(2001));
      expect(tooLong.statusCode).toBe(400);
      expect(tooLong.json().error.code).toBe('validation_error');

      expect((await detail(app, task.id)).events).toHaveLength(1);
    } finally {
      await app.close();
    }
  });
});

describe('phase edits', () => {
  it('allows a phase change and records one event', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app, { title: 'Mis-phased' });

      const res = await patchTask(app, task.id, { phase: 5 });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ phase: 5, title: 'Mis-phased' });

      const after = await detail(app, task.id);
      const event = (after.events as TaskEventJson[]).at(-1)!;
      expect(event).toMatchObject({
        kind: 'updated',
        field: 'phase',
        old_value: '3',
        new_value: '5',
      });
    } finally {
      await app.close();
    }
  });

  it('rejects an out-of-range phase in the same shape as create', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app, { title: 'Keep my phase' });

      const res = await patchTask(app, task.id, { phase: 8 });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('validation_error');
      expect((await detail(app, task.id)).phase).toBe(3);
    } finally {
      await app.close();
    }
  });
});