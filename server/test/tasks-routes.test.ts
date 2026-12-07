// Task routes: caller resolution across the three auth modes, capability
// refusals, create/list/detail, external_ref idempotency and the dependency
// shape in task detail.
//
// Setup mirrors chat-peer-routes.test.ts: a temp registry, peer-auth file and
// projects folder so no test depends on this machine's gitignored files.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { fakeOpenCode } from './chat-fakes.js';
import { makeConfig, registerProject, tempDir } from './helpers.js';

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

/** Identity mode by default; `authToken` switches to shared-token mode, and
 *  omitting `peerAuth` gives open mode. */
async function setupApp(
  opts: { peerAuth?: Record<string, { name: string; kind: string }>; authToken?: string } = {
    peerAuth: PEER_AUTH.tokens,
  },
) {
  const dir = tempDir();
  const registryPath = `${dir}/agents.json`;
  writeFileSync(registryPath, JSON.stringify(REGISTRY));
  const projectsDir = `${dir}/projects`;
  mkdirSync(`${projectsDir}/TaskFlow`, { recursive: true });
  // A folder the human has on disk but never registered: create must refuse it.
  mkdirSync(`${projectsDir}/Unregistered`, { recursive: true });
  const peerAuthFile = `${dir}/peer-auth.json`;
  if (opts.peerAuth !== undefined) writeFileSync(peerAuthFile, JSON.stringify({ tokens: opts.peerAuth }));
  const authFile = `${dir}/server.auth.json`;
  if (opts.authToken !== undefined) writeFileSync(authFile, JSON.stringify({ authToken: opts.authToken }));
  const config = makeConfig(
    dir,
    { LOBBY_REGISTRY_PATH: registryPath, LOBBY_PROJECTS_DIR: projectsDir },
    authFile,
    peerAuthFile,
  );
  const app = buildApp(config, { opencode: fakeOpenCode().integration });
  // Known projects are the registry, not the folder listing.
  await registerProject(app, 'TaskFlow', join(projectsDir, 'TaskFlow'), opts.authToken ?? 'tok-human');
  return { app };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

describe('task routes', () => {
  it('creates a task in To do and records a created event', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const res = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: auth('tok-boss'),
        payload: { project: 'TaskFlow', phase: 3, title: 'Spec the board' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ status: 'To do', title: 'Spec the board' });
      const detail = await app.inject({
        method: 'GET',
        url: `/api/tasks/${res.json().id}`,
        headers: auth('tok-boss'),
      });
      expect(detail.json().events.map((e: { kind: string }) => e.kind)).toEqual(['created']);
    } finally {
      await app.close();
    }
  });

  it('refuses create without the create capability (403 missing_capability)', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const res = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: auth('tok-dev'),
        payload: { project: 'TaskFlow', phase: 3, title: 'Not mine to create' },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe('missing_capability');
      expect(res.json().error.details).toEqual({ capability: 'create' });
    } finally {
      await app.close();
    }
  });

  it('refuses an unknown project (404 project_not_found)', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const res = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: auth('tok-boss'),
        payload: { project: 'Nope', phase: 3, title: 'Nowhere' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().error.code).toBe('project_not_found');
    } finally {
      await app.close();
    }
  });

  it('refuses a task in a folder that was never registered', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const res = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: auth('tok-boss'),
        payload: { project: 'Unregistered', phase: 0, title: 'x' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().error.code).toBe('project_not_found');
    } finally {
      await app.close();
    }
  });

  it('accepts a task in a registered project', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const res = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: auth('tok-boss'),
        payload: { project: 'TaskFlow', phase: 0, title: 'x' },
      });
      expect(res.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('refuses a phase outside 0-7 (400 validation_error)', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const res = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: auth('tok-boss'),
        payload: { project: 'TaskFlow', phase: 8, title: 'Off the end' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('validation_error');
    } finally {
      await app.close();
    }
  });

  it('refuses a duplicate external_ref in the same project (409 duplicate_ref)', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const payload = { project: 'TaskFlow', phase: 3, title: 'Once', external_ref: 'req-1' };
      const first = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: auth('tok-boss'),
        payload,
      });
      expect(first.statusCode).toBe(200);
      const again = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: auth('tok-boss'),
        payload: { ...payload, title: 'Twice' },
      });
      expect(again.statusCode).toBe(409);
      expect(again.json().error.code).toBe('duplicate_ref');
      expect(again.json().error.details).toEqual({ taskId: first.json().id });
    } finally {
      await app.close();
    }
  });

  it('lists tasks for one project and phase', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      for (const [phase, title] of [
        [3, 'In the plan'],
        [4, 'In implementation'],
      ] as const) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/tasks',
          headers: auth('tok-boss'),
          payload: { project: 'TaskFlow', phase, title },
        });
        expect(res.statusCode).toBe(200);
      }
      const res = await app.inject({
        method: 'GET',
        url: '/api/tasks?project=TaskFlow&phase=3',
        headers: auth('tok-boss'),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().map((t: { title: string }) => t.title)).toEqual(['In the plan']);
    } finally {
      await app.close();
    }
  });

  it('creates a task with a dependency and returns it in task detail', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const parent = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: auth('tok-boss'),
        payload: { project: 'TaskFlow', phase: 3, title: 'Parent' },
      });
      const child = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: auth('tok-boss'),
        payload: {
          project: 'TaskFlow',
          phase: 3,
          title: 'Child',
          dependencies: [{ depends_on_task_id: parent.json().id }],
        },
      });
      expect(child.statusCode).toBe(200);
      const detail = await app.inject({
        method: 'GET',
        url: `/api/tasks/${child.json().id}`,
        headers: auth('tok-boss'),
      });
      expect(detail.json().dependencies).toEqual([
        { id: parent.json().id, gate_status: 'Done', status: 'To do' },
      ]);
    } finally {
      await app.close();
    }
  });

  it('returns task detail with blocked_by for an unsatisfied dependency', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const parent = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: auth('tok-boss'),
        payload: { project: 'TaskFlow', phase: 3, title: 'Parent' },
      });
      const child = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: auth('tok-boss'),
        payload: {
          project: 'TaskFlow',
          phase: 3,
          title: 'Child',
          dependencies: [{ depends_on_task_id: parent.json().id, gate_status: 'Done' }],
        },
      });
      const detail = await app.inject({
        method: 'GET',
        url: `/api/tasks/${child.json().id}`,
        headers: auth('tok-boss'),
      });
      expect(detail.json().blocked_by).toEqual([
        { id: parent.json().id, status: 'To do', gate_status: 'Done' },
      ]);
    } finally {
      await app.close();
    }
  });

  it('works in open mode with actor local', async () => {
    const { app } = await setupApp({});
    try {
      await app.ready();
      const res = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        payload: { project: 'TaskFlow', phase: 3, title: 'Local work' },
      });
      expect(res.statusCode).toBe(200);
      const detail = await app.inject({ method: 'GET', url: `/api/tasks/${res.json().id}` });
      expect(detail.json().events[0].actor).toBe('local');
    } finally {
      await app.close();
    }
  });

  it('works in shared-token mode as the human', async () => {
    const { app } = await setupApp({ authToken: 'shared-secret' });
    try {
      await app.ready();
      const res = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: auth('shared-secret'),
        payload: { project: 'TaskFlow', phase: 3, title: 'Token work' },
      });
      expect(res.statusCode).toBe(200);
      const detail = await app.inject({
        method: 'GET',
        url: `/api/tasks/${res.json().id}`,
        headers: auth('shared-secret'),
      });
      expect(detail.json().events[0].actor).toBe('human');
    } finally {
      await app.close();
    }
  });
});
