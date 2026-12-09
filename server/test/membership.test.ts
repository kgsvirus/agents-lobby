// Project membership: one agent, many registered projects; the second gate is
// capability-independent; unregistered names grant nothing; freshness is per
// request; warnings are once per issue.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { JsonRegistryReader } from '../src/infrastructure/registry/reader.js';
import { MembershipResolver } from '../src/infrastructure/registry/membership.js';
import { fakeOpenCode } from './chat-fakes.js';
import { makeConfig, registerProject, tempDir } from './helpers.js';

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-boss': { name: 'boss', kind: 'boss' },
    'tok-dev': { name: 'dev', kind: 'agent' },
    'tok-both': { name: 'both', kind: 'agent' },
    'tok-lead': { name: 'lead', kind: 'agent' },
  },
};

function registryFile(dir: string, extraDevProjects: string[] = []): string {
  const file = join(dir, 'agents.json');
  writeFileSync(
    file,
    JSON.stringify({
      serverUrl: 'http://localhost:4096',
      boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
      agents: [
        { name: 'dev', project: 'TaskFlow', projects: extraDevProjects, session: 'ses_dev', role: 'developer' },
        { name: 'both', project: 'TaskFlow', projects: ['Elsewhere'], session: 'ses_both', role: 'developer' },
        { name: 'lead', project: 'TaskFlow', session: 'ses_lead', role: 'scrum-master' },
      ],
    }),
  );
  return file;
}

async function setupApp(): Promise<{ app: FastifyInstance; registryPath: string }> {
  const dir = tempDir();
  const registryPath = registryFile(dir);
  const projectsDir = join(dir, 'projects');
  mkdirSync(join(projectsDir, 'TaskFlow'), { recursive: true });
  mkdirSync(join(projectsDir, 'Elsewhere'), { recursive: true });
  const peerAuthFile = join(dir, 'peer-auth.json');
  writeFileSync(peerAuthFile, JSON.stringify({ tokens: PEER_AUTH.tokens }));
  const app = buildApp(
    makeConfig(
      dir,
      { LOBBY_REGISTRY_PATH: registryPath, LOBBY_PROJECTS_DIR: projectsDir },
      join(dir, 'server.auth.json'),
      peerAuthFile,
    ),
    { opencode: fakeOpenCode().integration },
  );
  await registerProject(app, 'TaskFlow', join(projectsDir, 'TaskFlow'));
  await registerProject(app, 'Elsewhere', join(projectsDir, 'Elsewhere'));
  return { app, registryPath };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function createTask(
  app: FastifyInstance,
  project: string,
  title = 'Task',
): Promise<{ id: number }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/tasks',
    headers: auth('tok-boss'),
    payload: { project, phase: 0, title },
  });
  expect(res.statusCode).toBe(200);
  return res.json();
}

function expectForbidden(res: { statusCode: number; json: () => unknown }, membership: string[]) {
  expect(res.statusCode).toBe(403);
  const body = res.json() as { error: { code: string; details?: { membership: string[] } } };
  expect(body.error.code).toBe('project_forbidden');
  expect(body.error.details?.membership).toEqual(membership);
}

describe('membership resolver', () => {
  const entryAgent = (projects: unknown[], project = 'TaskFlow') =>
    JSON.stringify({
      agents: [{ name: 'a', project, projects, session: 's', role: 'developer' }],
    });

  function resolver(raw: string, known = ['TaskFlow', 'Elsewhere'], warn = vi.fn()) {
    const dir = tempDir();
    const file = join(dir, 'agents.json');
    writeFileSync(file, raw);
    return { resolver: new MembershipResolver(new JsonRegistryReader(file), () => known, warn), warn };
  }

  it('includes the home project and the extra projects', () => {
    const { resolver: r } = resolver(entryAgent(['Elsewhere']));
    expect(r.resolve('a')).toEqual({ role: 'developer', projects: ['TaskFlow', 'Elsewhere'] });
  });

  it('drops unregistered names and warns once per agent/project', () => {
    const warn = vi.fn();
    const { resolver: r } = resolver(entryAgent(['Ghost']), ['TaskFlow'], warn);
    const first = r.resolve('a');
    expect(first?.projects).toEqual(['TaskFlow']);
    for (let i = 0; i < 100; i += 1) r.resolve('a');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('Ghost');
  });

  it('fails closed for an unknown agent or an empty membership', () => {
    const { resolver: r } = resolver(entryAgent([], 'Ghost'));
    expect(r.resolve('ghost')).toBeNull();
    expect(r.resolve('a')).toEqual({ role: 'developer', projects: [] });
  });

  it('denies membership through duplicate entries and warns once', () => {
    const warn = vi.fn();
    const raw = JSON.stringify({
      agents: [
        { name: 'a', project: 'TaskFlow', session: 's1', role: 'developer' },
        { name: 'a', project: 'Elsewhere', session: 's2', role: 'qa-reviewer' },
      ],
    });
    const { resolver: r } = resolver(raw, ['TaskFlow', 'Elsewhere'], warn);
    expect(r.resolve('a')).toEqual({ role: 'developer', projects: [] });
    r.resolve('a');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('duplicate');
  });

  it('rejects an empty project name as a malformed registry', () => {
    const { resolver: r } = resolver(entryAgent(['']));
    expect(() => r.resolve('a')).toThrow(/registry|malformed/i);
  });

  it('maps malformed JSON to registry_unavailable, not a generic error', () => {
    const { resolver: r } = resolver('{"agents":[');
    expect(() => r.resolve('a')).toThrow(/not valid JSON/);
    try {
      r.resolve('a');
    } catch (err) {
      expect((err as { code?: string }).code).toBe('registry_unavailable');
    }
  });

  it('startup scan warns once per issue, not per call', () => {
    const warn = vi.fn();
    const { resolver: r } = resolver(entryAgent(['Ghost']), ['TaskFlow'], warn);
    r.warnUnregistered();
    r.warnUnregistered();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('Ghost');
  });

  it('reads the file per resolve: an edit applies without a restart', () => {
    const dir = tempDir();
    const file = join(dir, 'agents.json');
    writeFileSync(file, entryAgent([]));
    const r = new MembershipResolver(new JsonRegistryReader(file), () => ['TaskFlow', 'Elsewhere']);
    expect(r.resolve('a')?.projects).toEqual(['TaskFlow']);
    writeFileSync(file, entryAgent(['Elsewhere']));
    expect(r.resolve('a')?.projects).toEqual(['TaskFlow', 'Elsewhere']);
  });
});

describe('membership enforcement', () => {
  it('refuses every by-id path outside the membership set', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const foreign = await createTask(app, 'Elsewhere', 'Foreign');
      const own = await createTask(app, 'TaskFlow', 'Own');

      expectForbidden(
        await app.inject({ method: 'GET', url: `/api/tasks/${foreign.id}`, headers: auth('tok-dev') }),
        ['TaskFlow'],
      );
      expectForbidden(
        await app.inject({
          method: 'PATCH',
          url: `/api/tasks/${foreign.id}`,
          headers: auth('tok-dev'),
          payload: { title: 'Takeover' },
        }),
        ['TaskFlow'],
      );
      expectForbidden(
        await app.inject({
          method: 'POST',
          url: `/api/tasks/${foreign.id}/move`,
          headers: auth('tok-dev'),
          payload: { to_status: 'On-going', expected_status: 'To do' },
        }),
        ['TaskFlow'],
      );
      expectForbidden(
        await app.inject({
          method: 'POST',
          url: `/api/tasks/${foreign.id}/comments`,
          headers: auth('tok-dev'),
          payload: { body: 'hello' },
        }),
        ['TaskFlow'],
      );
      expectForbidden(
        await app.inject({
          method: 'POST',
          url: `/api/tasks/${foreign.id}/dependencies`,
          headers: auth('tok-dev'),
          payload: { depends_on_task_id: own.id },
        }),
        ['TaskFlow'],
      );
      expectForbidden(
        await app.inject({ method: 'DELETE', url: `/api/tasks/${foreign.id}`, headers: auth('tok-dev') }),
        ['TaskFlow'],
      );
      expectForbidden(
        await app.inject({
          method: 'GET',
          url: '/api/tasks?project=Elsewhere',
          headers: auth('tok-dev'),
        }),
        ['TaskFlow'],
      );
      expectForbidden(
        await app.inject({
          method: 'POST',
          url: '/api/tasks',
          headers: auth('tok-lead'),
          payload: { project: 'Elsewhere', phase: 0, title: 'Sneak' },
        }),
        ['TaskFlow'],
      );

      // The same paths work inside the membership set.
      const ownGet = await app.inject({
        method: 'GET',
        url: `/api/tasks/${own.id}`,
        headers: auth('tok-dev'),
      });
      expect(ownGet.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('allows an agent registered in two projects to act in both', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const elsewhere = await createTask(app, 'Elsewhere', 'Both can see');
      const res = await app.inject({
        method: 'GET',
        url: `/api/tasks/${elsewhere.id}`,
        headers: auth('tok-both'),
      });
      expect(res.statusCode).toBe(200);
      const taskflow = await createTask(app, 'TaskFlow', 'Home too');
      expect(
        (await app.inject({ method: 'GET', url: `/api/tasks/${taskflow.id}`, headers: auth('tok-both') }))
          .statusCode,
      ).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('scopes counts to the caller membership and leaves human/boss global', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      await createTask(app, 'TaskFlow');
      await createTask(app, 'Elsewhere');

      const dev = await app.inject({ method: 'GET', url: '/api/tasks/counts', headers: auth('tok-dev') });
      expect(Object.keys(dev.json() as Record<string, unknown>)).toEqual(['TaskFlow']);

      const human = await app.inject({
        method: 'GET',
        url: '/api/tasks/counts',
        headers: auth('tok-human'),
      });
      expect(Object.keys(human.json() as Record<string, unknown>).sort()).toEqual(['Elsewhere', 'TaskFlow']);

      const boss = await app.inject({ method: 'GET', url: '/api/tasks/counts', headers: auth('tok-boss') });
      expect(boss.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('returns a zero entry for a membership project with no tasks', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const dev = await app.inject({ method: 'GET', url: '/api/tasks/counts', headers: auth('tok-dev') });
      expect(dev.statusCode).toBe(200);
      const body = dev.json() as Record<string, { phases: number[]; statuses: Record<string, number> }>;
      expect(Object.keys(body)).toEqual(['TaskFlow']);
      expect(body.TaskFlow?.phases).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
      expect(Object.values(body.TaskFlow?.statuses ?? {}).every((n) => n === 0)).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('applies a registry membership edit on the next request', async () => {
    const { app, registryPath } = await setupApp();
    try {
      await app.ready();
      const elsewhere = await createTask(app, 'Elsewhere', 'Freshness');
      const before = await app.inject({
        method: 'GET',
        url: `/api/tasks/${elsewhere.id}`,
        headers: auth('tok-dev'),
      });
      expect(before.statusCode).toBe(403);

      registryFile(join(registryPath, '..'), ['Elsewhere']);

      const after = await app.inject({
        method: 'GET',
        url: `/api/tasks/${elsewhere.id}`,
        headers: auth('tok-dev'),
      });
      expect(after.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
