// Task counts and meta: per-project phase/status totals and the constants the
// board needs, with capabilities resolved for the caller. Setup mirrors
// tasks-edit.test.ts: a temp registry, peer-auth file and projects folder.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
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
  // Known projects are the registry, not the folder listing: register what the
  // tests create tasks in (the lobby root is seeded by buildApp).
  await registerProject(app, 'TaskFlow', join(projectsDir, 'TaskFlow'));
  await registerProject(app, 'Elsewhere', join(projectsDir, 'Elsewhere'));
  return { app };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function createTask(
  app: FastifyInstance,
  payload: Record<string, unknown>,
): Promise<{ id: number }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/tasks',
    headers: auth('tok-boss'),
    payload: { project: 'TaskFlow', phase: 3, title: 'Task', ...payload },
  });
  expect(res.statusCode).toBe(200);
  return res.json();
}

function move(app: FastifyInstance, id: number, to: string) {
  return app.inject({
    method: 'POST',
    url: `/api/tasks/${id}/move`,
    headers: auth('tok-boss'),
    payload: { to_status: to, expected_status: 'To do' },
  });
}

const emptyStatuses = {
  'To do': 0,
  'On-going': 0,
  'Ready for testing': 0,
  Testing: 0,
  'For approval': 0,
  Done: 0,
};

describe('task counts and meta', () => {
  it('counts per project per phase and per status', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      await createTask(app, { phase: 3, title: 'A' });
      await createTask(app, { phase: 3, title: 'B' });
      const moved = await createTask(app, { phase: 5, title: 'C' });
      await createTask(app, { project: 'Elsewhere', phase: 0, title: 'D' });
      expect((await move(app, moved.id, 'On-going')).statusCode).toBe(200);

      const agent = await app.inject({
        method: 'GET',
        url: '/api/tasks/counts',
        headers: auth('tok-dev'),
      });

      // An agent sees its own membership only (0009 phase: project isolation).
      expect(agent.statusCode).toBe(200);
      expect(agent.json()).toEqual({
        TaskFlow: {
          // C moved To do -> On-going: the code profile advances it to phase 4.
          phases: [0, 0, 0, 2, 1, 0, 0, 0],
          statuses: { ...emptyStatuses, 'To do': 2, 'On-going': 1 },
        },
      });

      const human = await app.inject({
        method: 'GET',
        url: '/api/tasks/counts',
        headers: auth('tok-human'),
      });
      expect(human.statusCode).toBe(200);
      expect(human.json()).toEqual({
        TaskFlow: {
          phases: [0, 0, 0, 2, 1, 0, 0, 0],
          statuses: { ...emptyStatuses, 'To do': 2, 'On-going': 1 },
        },
        Elsewhere: {
          phases: [1, 0, 0, 0, 0, 0, 0, 0],
          statuses: { ...emptyStatuses, 'To do': 1 },
        },
      });
    } finally {
      await app.close();
    }
  });

  it('returns meta with the caller capabilities', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const meta = async (token: string) => {
        const res = await app.inject({
          method: 'GET',
          url: '/api/tasks/meta',
          headers: auth(token),
        });
        expect(res.statusCode).toBe(200);
        return res.json();
      };

      const boss = await meta('tok-boss');
      expect(boss.phases).toEqual([
        'Planning',
        'Requirements',
        'System Design',
        'Implementation plan',
        'Implementation',
        'Testing',
        'Deployment',
        'Maintenance',
      ]);
      expect(boss.statuses).toEqual([
        'To do',
        'On-going',
        'Ready for testing',
        'Testing',
        'For approval',
        'Done',
      ]);
      expect(boss.tags.map((tag: { name: string }) => tag.name)).toEqual([
        'api',
        'docs',
        'infra',
        'qa',
        'spec',
        'ui',
      ]);
      expect(boss.capabilities).toEqual([
        'read',
        'create',
        'update',
        'assign',
        'move',
        'comment',
        'plan',
        'approve',
      ]);

      // The developer role carries a subset, returned in canonical order.
      expect((await meta('tok-dev')).capabilities).toEqual([
        'read',
        'update',
        'claim',
        'move',
        'comment',
      ]);
    } finally {
      await app.close();
    }
  });
});
