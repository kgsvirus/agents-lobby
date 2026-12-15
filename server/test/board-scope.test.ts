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
  agents: [
    { name: 'qa', project: 'TaskFlow', session: 'ses_qa', role: 'qa-reviewer' },
    { name: 'dev', project: 'TaskFlow', session: 'ses_dev', role: 'developer' },
  ],
};
const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-boss': { name: 'boss', kind: 'boss' },
    'tok-qa': { name: 'qa', kind: 'agent' },
    'tok-dev': { name: 'dev', kind: 'agent' },
  },
};
async function setup(): Promise<FastifyInstance> {
  const dir = tempDir();
  writeFileSync(`${dir}/agents.json`, JSON.stringify(REGISTRY));
  const projectsDir = `${dir}/projects`;
  mkdirSync(`${projectsDir}/TaskFlow`, { recursive: true });
  writeFileSync(`${dir}/peer-auth.json`, JSON.stringify({ tokens: PEER_AUTH.tokens }));
  const config = makeConfig(
    dir,
    { LOBBY_REGISTRY_PATH: `${dir}/agents.json`, LOBBY_PROJECTS_DIR: projectsDir },
    `${dir}/server.auth.json`,
    `${dir}/peer-auth.json`,
  );
  const app = buildApp(config, { opencode: fakeOpenCode().integration });
  await registerProject(app, 'TaskFlow', join(projectsDir, 'TaskFlow'));
  return app;
}
const auth = (token = 'tok-human') => ({ authorization: `Bearer ${token}` });
const post = (app: FastifyInstance, url: string, payload: unknown) =>
  app.inject({ method: 'POST', url, headers: auth(), payload });
async function taskFor(app: FastifyInstance, itemId: number, title: string, assignee?: string) {
  // One identity: a backlog item's own work row is the task with the same id.
  const res = await app.inject({
    method: 'PATCH',
    url: `/api/tasks/${itemId}`,
    headers: auth(),
    payload: { title, ...(assignee ? { assignee } : {}) },
  });
  expect(res.statusCode).toBe(200);
  return res.json();
}
async function scope(app: FastifyInstance, id: number) {
  const res = await app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: auth() });
  return res.json();
}

describe('T5 board scope payload', () => {
  it('computes active, carried and unstarted scope plus assignee_role', async () => {
    const app = await setup();
    try {
      const mkItem = async (title: string) => {
        const id = (
          await post(app, '/api/backlog', {
            project: 'TaskFlow',
            title,
            type: 'feature',
            acceptance_criteria: 'green',
          })
        ).json().id as number;
        expect((await post(app, `/api/backlog/${id}/ready`, {})).statusCode).toBe(200);
        return id;
      };
      const x = await mkItem('X');
      const y = await mkItem('Y');
      const s1 = (await post(app, '/api/sprints', { project: 'TaskFlow', name: 'S1', goal: 'g' })).json().id as number;
      const s2 = (await post(app, '/api/sprints', { project: 'TaskFlow', name: 'S2', goal: 'g' })).json().id as number;
      const tx = await taskFor(app, x, 'X task', 'dev');
      const ty = await taskFor(app, y, 'Y task');
      expect((await post(app, `/api/sprints/${s1}/items`, { backlog_item_id: x })).statusCode).toBe(200);
      expect((await post(app, `/api/sprints/${s2}/items`, { backlog_item_id: y })).statusCode).toBe(200);
      expect((await post(app, `/api/sprints/${s1}/start`, {})).statusCode).toBe(200);
      let dx = await scope(app, tx.id);
      let dy = await scope(app, ty.id);
      expect(dx.board_scope).toBe('active');
      expect(dy.board_scope).toBeNull();
      expect(dx.assignee_role).toBe('developer');
      expect(dy.assignee_role).toBeNull();
      expect((await post(app, `/api/sprints/${s1}/complete`, { carryover_to_sprint_id: s2 })).statusCode).toBe(200);
      dx = await scope(app, tx.id);
      dy = await scope(app, ty.id);
      expect(dx.board_scope).toBe('carried');
      expect(dy.board_scope).toBeNull();
      expect((await post(app, `/api/sprints/${s2}/start`, {})).statusCode).toBe(200);
      dx = await scope(app, tx.id);
      dy = await scope(app, ty.id);
      expect(dx.board_scope).toBe('active');
      expect(dy.board_scope).toBe('active');
    } finally {
      await app.close();
    }
  });
});
