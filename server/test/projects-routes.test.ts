// Projects registry routes: GET /api/projects lists registered rows,
// GET /api/projects/available offers the folders a human can add, POST
// registers a candidate and DELETE removes an empty project. Setup mirrors
// tasks-delete.test.ts: a temp registry, peer-auth file and projects folder.
// The lobby root is seeded at startup, so every app already has one row.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { fakeOpenCode } from './chat-fakes.js';
import { makeConfig, tempDir } from './helpers.js';

const REGISTRY = {
  serverUrl: 'http://localhost:4096',
  boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
  agents: [{ name: 'dev', project: 'TaskFlow', session: 'ses_dev', role: 'coordinator' }],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-dev': { name: 'dev', kind: 'agent' },
  },
};

async function setupApp() {
  const dir = tempDir();
  const registryPath = `${dir}/agents.json`;
  writeFileSync(registryPath, JSON.stringify(REGISTRY));
  const projectsDir = `${dir}/projects`;
  mkdirSync(`${projectsDir}/TaskFlow`, { recursive: true });
  mkdirSync(`${projectsDir}/Extra`, { recursive: true });
  const peerAuthFile = `${dir}/peer-auth.json`;
  writeFileSync(peerAuthFile, JSON.stringify(PEER_AUTH));
  const config = makeConfig(
    dir,
    { LOBBY_REGISTRY_PATH: registryPath, LOBBY_PROJECTS_DIR: projectsDir },
    `${dir}/server.auth.json`,
    peerAuthFile,
  );
  const app = buildApp(config, { opencode: fakeOpenCode().integration });
  return { app, projectsDir, lobbyRoot: config.lobbyRoot };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

interface ProjectJson {
  id: number;
  name: string;
  path: string;
}

function registered(app: FastifyInstance, token = 'tok-human') {
  return app.inject({ method: 'GET', url: '/api/projects', headers: auth(token) });
}

async function available(
  app: FastifyInstance,
  token = 'tok-human',
): Promise<Array<{ name: string; path: string }>> {
  const res = await app.inject({
    method: 'GET',
    url: '/api/projects/available',
    headers: auth(token),
  });
  expect(res.statusCode).toBe(200);
  return res.json();
}

function add(app: FastifyInstance, body: unknown, token = 'tok-human') {
  return app.inject({ method: 'POST', url: '/api/projects', headers: auth(token), payload: body });
}

function remove(app: FastifyInstance, id: number, token = 'tok-human') {
  return app.inject({ method: 'DELETE', url: `/api/projects/${id}`, headers: auth(token) });
}

/** Registers the projects-dir TaskFlow folder and returns its row. */
async function addTaskFlow(app: FastifyInstance): Promise<ProjectJson> {
  const candidate = (await available(app)).find((project) => project.name === 'TaskFlow');
  expect(candidate).toBeDefined();
  const res = await add(app, candidate);
  expect(res.statusCode).toBe(201);
  return res.json();
}

describe('projects registry routes', () => {
  it('lists registered projects, not folders', async () => {
    const { app, lobbyRoot } = await setupApp();
    try {
      await app.ready();
      const res = await registered(app);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([
        { id: expect.any(Number), name: basename(lobbyRoot), path: lobbyRoot },
      ]);
    } finally {
      await app.close();
    }
  });

  it('offers the projects-dir children and the lobby root, minus registered ones', async () => {
    const { app, projectsDir } = await setupApp();
    try {
      mkdirSync(join(projectsDir, '.hidden'), { recursive: true });
      await app.ready();

      const offered = await available(app);

      expect(offered).toEqual([
        { name: 'Extra', path: join(projectsDir, 'Extra') },
        { name: 'TaskFlow', path: join(projectsDir, 'TaskFlow') },
      ]);
    } finally {
      await app.close();
    }
  });

  it('adds a candidate from the projects dir', async () => {
    const { app, lobbyRoot } = await setupApp();
    try {
      await app.ready();
      const candidate = (await available(app)).find((project) => project.name === 'TaskFlow');
      expect(candidate).toBeDefined();

      const res = await add(app, candidate);

      expect(res.statusCode).toBe(201);
      expect(res.json()).toEqual({ id: expect.any(Number), ...candidate });
      const names = (await registered(app)).json().map((project: ProjectJson) => project.name);
      expect(names).toEqual(['TaskFlow', basename(lobbyRoot)]);
    } finally {
      await app.close();
    }
  });

  it('refuses a relative path (registration stores only offered absolute paths)', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const res = await add(app, { name: 'TaskFlow', path: 'projects/TaskFlow' });
      expect(res.statusCode).toBe(404);
      expect(res.json().error).toMatchObject({ code: 'project_not_found' });
      const names = (await registered(app)).json().map((row: ProjectJson) => row.name);
      expect(names).not.toContain('TaskFlow');
    } finally {
      await app.close();
    }
  });

  it('refuses a duplicate name or path', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const candidate = (await available(app)).find((project) => project.name === 'TaskFlow');
      expect(candidate).toBeDefined();

      // Both adds can pass the exists-check before either insert lands. This
      // exercises that race; the sequential test below shows the same 409 is
      // also answered without any concurrency.
      const results = await Promise.all([add(app, candidate), add(app, candidate)]);

      expect(results.map((res) => res.statusCode).sort()).toEqual([201, 409]);
      const refused = results.find((res) => res.statusCode === 409)!;
      expect(refused.json().error).toMatchObject({ code: 'duplicate_project' });
    } finally {
      await app.close();
    }
  });

  it('answers 409 when the same project is posted twice', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const candidate = (await available(app)).find((project) => project.name === 'TaskFlow');
      expect(candidate).toBeDefined();
      expect((await add(app, candidate)).statusCode).toBe(201);

      const again = await add(app, candidate);

      expect(again.statusCode).toBe(409);
      expect(again.json().error).toMatchObject({ code: 'duplicate_project' });
      const names = (await registered(app)).json().map((row: ProjectJson) => row.name);
      expect(names.filter((name) => name === 'TaskFlow')).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('answers 409 when the name is already registered at another path', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const offered = await available(app);
      const taskFlow = offered.find((project) => project.name === 'TaskFlow')!;
      const extra = offered.find((project) => project.name === 'Extra')!;
      expect((await add(app, taskFlow)).statusCode).toBe(201);

      const clash = await add(app, { name: 'TaskFlow', path: extra.path });

      expect(clash.statusCode).toBe(409);
      expect(clash.json().error).toMatchObject({ code: 'duplicate_project' });
      const names = (await registered(app)).json().map((row: ProjectJson) => row.name);
      expect(names.filter((name) => name === 'TaskFlow')).toHaveLength(1);
      expect(names).not.toContain('Extra');
    } finally {
      await app.close();
    }
  });

  it('refuses a path that is not a candidate', async () => {
    const { app, projectsDir } = await setupApp();
    try {
      await app.ready();

      const res = await add(app, {
        name: 'Nested',
        path: join(projectsDir, 'TaskFlow', 'nested'),
      });

      expect(res.statusCode).toBe(404);
      expect(res.json().error).toMatchObject({ code: 'project_not_found' });
    } finally {
      await app.close();
    }
  });

  it('refuses a candidate whose folder disappeared', async () => {
    const { app, projectsDir } = await setupApp();
    try {
      await app.ready();
      const candidate = (await available(app)).find((project) => project.name === 'TaskFlow');
      expect(candidate).toBeDefined();
      rmSync(join(projectsDir, 'TaskFlow'), { recursive: true });

      const res = await add(app, candidate);

      expect(res.statusCode).toBe(404);
      expect(res.json().error).toMatchObject({ code: 'project_not_found' });
    } finally {
      await app.close();
    }
  });

  it('refuses a bodyless DELETE that declares a JSON body', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const project = await addTaskFlow(app);

      // Fastify parses DELETE bodies, so the client must NOT send
      // Content-Type on removal (web/src/lib/projects.ts uses authHeaders);
      // this pins the parser behaviour the client avoids.
      const res = await app.inject({
        method: 'DELETE',
        url: `/api/projects/${project.id}`,
        headers: { ...auth('tok-human'), 'content-type': 'application/json' },
      });

      expect(res.statusCode).toBe(400);
      expect(res.json().error).toMatchObject({ code: 'invalid_json' });
      const names = (await registered(app)).json().map((row: ProjectJson) => row.name);
      expect(names).toContain('TaskFlow');
    } finally {
      await app.close();
    }
  });

  it('removes a project', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const project = await addTaskFlow(app);

      const res = await remove(app, project.id);

      expect(res.statusCode).toBe(204);
      const names = (await registered(app)).json().map((row: ProjectJson) => row.name);
      expect(names).not.toContain('TaskFlow');
    } finally {
      await app.close();
    }
  });

  it('refuses to remove a project that has tasks', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const project = await addTaskFlow(app);
      const created = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: auth('tok-human'),
        payload: { project: 'TaskFlow', phase: 0, title: 'Keep the folder' },
      });
      expect(created.statusCode).toBe(200);

      const res = await remove(app, project.id);

      expect(res.statusCode).toBe(409);
      expect(res.json().error).toMatchObject({ code: 'project_has_tasks', details: { tasks: 1 } });
      const names = (await registered(app)).json().map((row: ProjectJson) => row.name);
      expect(names).toContain('TaskFlow');
    } finally {
      await app.close();
    }
  });

  it('refuses an unknown id', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();

      const res = await remove(app, 9999);

      expect(res.statusCode).toBe(404);
      expect(res.json().error).toMatchObject({ code: 'project_not_found' });
    } finally {
      await app.close();
    }
  });

  it('keeps the write routes human-only', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const seed = (await registered(app)).json()[0] as ProjectJson;

      // The read capability is enough to see the registered projects.
      expect((await registered(app, 'tok-dev')).statusCode).toBe(200);

      const offered = await app.inject({
        method: 'GET',
        url: '/api/projects/available',
        headers: auth('tok-dev'),
      });
      expect(offered.statusCode).toBe(403);
      expect(offered.json().error).toMatchObject({ code: 'human_only' });

      const candidate = (await available(app)).find((project) => project.name === 'TaskFlow');
      const added = await add(app, candidate, 'tok-dev');
      expect(added.statusCode).toBe(403);
      expect(added.json().error).toMatchObject({ code: 'human_only' });

      const removed = await remove(app, seed.id, 'tok-dev');
      expect(removed.statusCode).toBe(403);
      expect(removed.json().error).toMatchObject({ code: 'human_only' });
    } finally {
      await app.close();
    }
  });
});
