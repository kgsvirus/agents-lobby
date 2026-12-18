// Agent labels: the live session agent file (probe) is carried alongside the
// permission role on /api/coordination/agents, /api/agents and task payloads;
// absent/offline/probe-failure yields null so the UI falls back to the role.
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
    { name: 'Mangesh', project: 'TaskFlow', session: 'ses_mangesh', role: 'developer' },
    { name: 'Sumit', project: 'TaskFlow', session: 'ses_sumit', role: 'scrum-master' },
    { name: 'porty', project: 'TaskFlow', session: 'ses_porty' },
    { name: 'Offline', project: 'TaskFlow', session: 'ses_offline', role: 'developer' },
  ],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
  },
};

async function setupApp(): Promise<{ app: FastifyInstance; fake: ReturnType<typeof fakeOpenCode> }> {
  const dir = tempDir();
  writeFileSync(`${dir}/agents.json`, JSON.stringify(REGISTRY));
  const projectsDir = `${dir}/projects`;
  mkdirSync(`${projectsDir}/TaskFlow`, { recursive: true });
  const peerAuthFile = `${dir}/peer-auth.json`;
  writeFileSync(peerAuthFile, JSON.stringify({ tokens: PEER_AUTH.tokens }));
  const config = makeConfig(
    dir,
    { LOBBY_REGISTRY_PATH: `${dir}/agents.json`, LOBBY_PROJECTS_DIR: projectsDir },
    `${dir}/absent-auth.json`,
    peerAuthFile,
  );
  const fake = fakeOpenCode();
  const app = buildApp(config, { opencode: fake.integration });
  await registerProject(app, 'TaskFlow', join(projectsDir, 'TaskFlow'));
  return { app, fake };
}

const auth = { authorization: 'Bearer tok-human' };
const get = (app: FastifyInstance, url: string) =>
  app.inject({ method: 'GET', url, headers: auth });
const post = (app: FastifyInstance, url: string, payload: unknown) =>
  app.inject({ method: 'POST', url, headers: auth, payload });

const liveSessions = [
  { id: 'ses_mangesh', updatedAt: '2026-12-19T00:00:00.000Z', agent: 'senior-developer' },
  { id: 'ses_sumit', updatedAt: '2026-12-19T00:00:00.000Z' },
  { id: 'ses_porty', updatedAt: '2026-12-19T00:00:00.000Z', agent: 'build' },
];

describe('agent label payloads', () => {
  it('carries the live session agent on /api/coordination/agents and null when unavailable', async () => {
    const { app, fake } = await setupApp();
    try {
      await app.ready();
      fake.sessionList = liveSessions;
      const read = async () => {
        const res = await get(app, '/api/coordination/agents');
        expect(res.statusCode).toBe(200);
        const body = res.json() as { agents: Array<Record<string, any>> };
        return new Map(body.agents.map((agent) => [agent.name, agent]));
      };

      let byName = await read();
      expect(byName.get('Mangesh')).toMatchObject({
        role: 'developer',
        agent: 'senior-developer',
        presence: { state: 'idle' },
      });
      expect(byName.get('porty')).toMatchObject({ role: null, agent: 'build' });
      // A live session without an agent file yields null, not an error.
      expect(byName.get('Sumit')).toMatchObject({ role: 'scrum-master', agent: null });
      // Offline falls back to the registry role (agent null).
      expect(byName.get('Offline')).toMatchObject({ role: 'developer', agent: null });

      // A failed probe yields null for every agent (unknown presence).
      fake.sessionListError = 'probe failed';
      byName = await read();
      for (const agent of byName.values()) expect(agent.agent).toBeNull();
    } finally {
      await app.close();
    }
  });

  it('adds the live session agent to /api/agents without changing the permission role', async () => {
    const { app, fake } = await setupApp();
    try {
      await app.ready();
      fake.sessionList = liveSessions;
      const res = await get(app, '/api/agents');
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([
        { name: 'Mangesh', project: 'TaskFlow', role: 'developer', agent: 'senior-developer' },
        { name: 'Sumit', project: 'TaskFlow', role: 'scrum-master' },
        { name: 'porty', project: 'TaskFlow', agent: 'build' },
        { name: 'Offline', project: 'TaskFlow', role: 'developer' },
      ]);

      fake.sessionListError = 'probe failed';
      const failed = await get(app, '/api/agents');
      expect(failed.statusCode).toBe(200);
      expect(failed.json()).toEqual([
        { name: 'Mangesh', project: 'TaskFlow', role: 'developer' },
        { name: 'Sumit', project: 'TaskFlow', role: 'scrum-master' },
        { name: 'porty', project: 'TaskFlow' },
        { name: 'Offline', project: 'TaskFlow', role: 'developer' },
      ]);
    } finally {
      await app.close();
    }
  });

  it('adds assignee_agent alongside assignee_role on the task list and detail, with fallback null', async () => {
    const { app, fake } = await setupApp();
    try {
      await app.ready();
      fake.sessionList = liveSessions;
      const created = await post(app, '/api/tasks', {
        project: 'TaskFlow',
        phase: 4,
        title: 'Senior task',
        assignee: 'Mangesh',
      });
      expect(created.statusCode).toBe(200);
      const id = created.json().id as number;
      expect(created.json()).toMatchObject({
        assignee: 'Mangesh',
        assignee_role: 'developer',
        assignee_agent: 'senior-developer',
      });

      const detail = await get(app, `/api/tasks/${id}`);
      expect(detail.json()).toMatchObject({
        assignee_role: 'developer',
        assignee_agent: 'senior-developer',
      });
      const list = await get(app, '/api/tasks?project=TaskFlow');
      expect(list.json()).toEqual([
        expect.objectContaining({
          id,
          assignee_role: 'developer',
          assignee_agent: 'senior-developer',
        }),
      ]);

      const porty = await post(app, '/api/tasks', {
        project: 'TaskFlow',
        phase: 4,
        title: 'Role-less task',
        assignee: 'porty',
      });
      expect(porty.json()).toMatchObject({ assignee_role: null, assignee_agent: 'build' });

      const offline = await post(app, '/api/tasks', {
        project: 'TaskFlow',
        phase: 4,
        title: 'Offline task',
        assignee: 'Offline',
      });
      expect(offline.json()).toMatchObject({ assignee_role: 'developer', assignee_agent: null });

      // When the session goes offline the agent file disappears; role stays.
      fake.sessionList = [];
      const offlineRead = await get(app, `/api/tasks/${id}`);
      expect(offlineRead.json()).toMatchObject({
        assignee_role: 'developer',
        assignee_agent: null,
      });

      // A probe failure also falls back cleanly (no 500).
      fake.sessionListError = 'probe failed';
      expect((await get(app, `/api/tasks/${id}`)).statusCode).toBe(200);
      expect((await get(app, `/api/tasks/${id}`)).json().assignee_agent).toBeNull();
    } finally {
      await app.close();
    }
  });
});
