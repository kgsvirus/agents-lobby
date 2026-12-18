// Settings: tag CRUD (duplicate and in-use refusals) and the role matrix
// (list, upsert, immutable human) behind the human-only guard. Setup mirrors
// tasks-meta.test.ts: a temp registry, peer-auth file and projects folder. The
// registry carries a `designer` role absent from the seeded matrix.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { fakeOpenCode } from './chat-fakes.js';
import { makeConfig, registerProject, tempDir } from './helpers.js';

const REGISTRY = {
  serverUrl: 'http://localhost:4096',
  boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
  agents: [
    { name: 'dev', project: 'TaskFlow', session: 'ses_dev', role: 'developer' },
    { name: 'designer', project: 'TaskFlow', session: 'ses_designer', role: 'designer' },
  ],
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
  return { app, config };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

// The client-known vocabulary every settings save now carries (D8).
const VOCABULARY = ['read', 'create', 'update', 'assign', 'claim', 'move', 'comment', 'plan', 'approve'];

// D47 lands one policy override row in every database; settings tests see it.
const D47_OVERRIDE = { role: 'qa-reviewer', capability: 'approve', granted: 0, changed_by: 'migration:0025' };

async function tags(app: FastifyInstance): Promise<Array<{ id: number; name: string }>> {
  const res = await app.inject({
    method: 'GET',
    url: '/api/settings/tags',
    headers: auth('tok-human'),
  });
  expect(res.statusCode).toBe(200);
  return res.json();
}

async function roles(app: FastifyInstance): Promise<Array<{ role: string; capabilities: string[] }>> {
  const res = await app.inject({
    method: 'GET',
    url: '/api/settings/roles',
    headers: auth('tok-human'),
  });
  expect(res.statusCode).toBe(200);
  return res.json();
}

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

describe('settings', () => {
  it('creates, renames and deletes an unused tag', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      expect((await tags(app)).map((tag) => tag.name)).toEqual([
        'api',
        'docs',
        'infra',
        'qa',
        'spec',
        'ui',
      ]);

      const created = await app.inject({
        method: 'POST',
        url: '/api/settings/tags',
        headers: auth('tok-human'),
        payload: { name: '  spike  ' },
      });
      expect(created.statusCode).toBe(200);
      const tag = created.json();
      expect(tag.name).toBe('spike');
      expect(typeof tag.id).toBe('number');

      const renamed = await app.inject({
        method: 'PATCH',
        url: `/api/settings/tags/${tag.id}`,
        headers: auth('tok-human'),
        payload: { name: 'spike-v2' },
      });
      expect(renamed.statusCode).toBe(200);
      expect(renamed.json()).toEqual({ id: tag.id, name: 'spike-v2' });

      const deleted = await app.inject({
        method: 'DELETE',
        url: `/api/settings/tags/${tag.id}`,
        headers: auth('tok-human'),
      });
      expect(deleted.statusCode).toBe(204);
      expect((await tags(app)).some((row) => row.id === tag.id)).toBe(false);

      // A blank name (after trim) is a validation error.
      const blank = await app.inject({
        method: 'POST',
        url: '/api/settings/tags',
        headers: auth('tok-human'),
        payload: { name: '   ' },
      });
      expect(blank.statusCode).toBe(400);
      expect(blank.json().error.code).toBe('validation_error');
    } finally {
      await app.close();
    }
  });

  it('renames a tag that tasks reference, and the tasks show the new name', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const spec = (await tags(app)).find((tag) => tag.name === 'spec')!;
      const task = await createTask(app, { title: 'Spec the board', tag_id: spec.id });

      const renamed = await app.inject({
        method: 'PATCH',
        url: `/api/settings/tags/${spec.id}`,
        headers: auth('tok-human'),
        payload: { name: 'spec-v2' },
      });
      expect(renamed.statusCode).toBe(200);

      const detail = await app.inject({
        method: 'GET',
        url: `/api/tasks/${task.id}`,
        headers: auth('tok-human'),
      });
      expect(detail.statusCode).toBe(200);
      expect(detail.json().tag).toEqual({ id: spec.id, name: 'spec-v2' });
    } finally {
      await app.close();
    }
  });

  it('refuses to delete a tag in use (409 tag_in_use)', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const qa = (await tags(app)).find((tag) => tag.name === 'qa')!;
      await createTask(app, { title: 'Verify it', tag_id: qa.id });

      const refused = await app.inject({
        method: 'DELETE',
        url: `/api/settings/tags/${qa.id}`,
        headers: auth('tok-human'),
      });
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.code).toBe('tag_in_use');
      expect((await tags(app)).some((tag) => tag.id === qa.id)).toBe(true);

      const missing = await app.inject({
        method: 'DELETE',
        url: '/api/settings/tags/9999',
        headers: auth('tok-human'),
      });
      expect(missing.statusCode).toBe(404);
      expect(missing.json().error.code).toBe('tag_not_found');
    } finally {
      await app.close();
    }
  });

  it('refuses a duplicate tag name (409 duplicate_tag)', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const duplicate = await app.inject({
        method: 'POST',
        url: '/api/settings/tags',
        headers: auth('tok-human'),
        payload: { name: 'spec' },
      });
      expect(duplicate.statusCode).toBe(409);
      expect(duplicate.json().error.code).toBe('duplicate_tag');

      // The comparison is case-sensitive.
      const upper = await app.inject({
        method: 'POST',
        url: '/api/settings/tags',
        headers: auth('tok-human'),
        payload: { name: 'Spec' },
      });
      expect(upper.statusCode).toBe(200);

      const docs = (await tags(app)).find((tag) => tag.name === 'docs')!;
      const rename = await app.inject({
        method: 'PATCH',
        url: `/api/settings/tags/${docs.id}`,
        headers: auth('tok-human'),
        payload: { name: 'spec' },
      });
      expect(rename.statusCode).toBe(409);
      expect(rename.json().error.code).toBe('duplicate_tag');
    } finally {
      await app.close();
    }
  });

  it('lists matrix roles plus registry roles without capabilities', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const rows = await roles(app);
      expect(rows.map((row) => row.role)).toEqual([
        'human',
        'boss',
        'system',
        'coordinator',
        'scrum-master',
        'product-architect',
        'senior-developer',
        'developer',
        'qa-reviewer',
        'devops-maintainer',
        'designer',
      ]);
      const byRole = Object.fromEntries(rows.map((row) => [row.role, row.capabilities]));
      expect(byRole.human).toEqual(VOCABULARY.filter((capability) => capability !== 'claim'));
      expect(byRole.system).toEqual(['read', 'comment']);
      expect(byRole.developer).toEqual(['read', 'update', 'claim', 'move', 'comment']);
      expect(byRole['devops-maintainer']).toEqual(['read', 'move', 'comment']);
      expect(byRole.designer).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('upserts a role matrix row', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const put = (role: string, capabilities: string[]) =>
        app.inject({
          method: 'PUT',
          url: `/api/settings/roles/${role}`,
          headers: auth('tok-human'),
          payload: { capabilities, vocabulary: VOCABULARY },
        });

      const developer = await put('developer', ['read', 'create']);
      expect(developer.statusCode).toBe(200);
      expect(developer.json()).toEqual({ role: 'developer', capabilities: ['read', 'create'] });

      // A registry role with no matrix row gains one.
      const designer = await put('designer', ['read', 'move']);
      expect(designer.statusCode).toBe(200);
      expect(designer.json()).toEqual({ role: 'designer', capabilities: ['read', 'move'] });

      const byRole = Object.fromEntries((await roles(app)).map((row) => [row.role, row.capabilities]));
      expect(byRole.developer).toEqual(['read', 'create']);
      expect(byRole.designer).toEqual(['read', 'move']);

      // boss is editable (only human is immutable).
      const boss = await put('boss', ['read', 'assign']);
      expect(boss.statusCode).toBe(200);
      expect(boss.json()).toEqual({ role: 'boss', capabilities: ['read', 'assign'] });

      const invalid = await put('developer', ['read', 'delete']);
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json().error.code).toBe('validation_error');
      expect(Object.fromEntries((await roles(app)).map((row) => [row.role, row.capabilities])).developer).toEqual([
        'read',
        'create',
      ]);
    } finally {
      await app.close();
    }
  });

  it('refuses PUT for human (409 immutable_role)', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const refused = await app.inject({
        method: 'PUT',
        url: '/api/settings/roles/human',
        headers: auth('tok-human'),
        payload: { capabilities: ['read'], vocabulary: VOCABULARY },
      });
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.code).toBe('immutable_role');

      const human = (await roles(app)).find((row) => row.role === 'human');
      expect(human?.capabilities).toEqual(VOCABULARY.filter((capability) => capability !== 'claim'));
    } finally {
      await app.close();
    }
  });

  it('lists the system role as read and comment only, and refuses to edit it', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const system = (await roles(app)).find((row) => row.role === 'system');
      expect(system?.capabilities).toEqual(['read', 'comment']);

      const refused = await app.inject({
        method: 'PUT',
        url: '/api/settings/roles/system',
        headers: auth('tok-human'),
        payload: { capabilities: ['read', 'assign'], vocabulary: VOCABULARY },
      });
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.code).toBe('immutable_role');
    } finally {
      await app.close();
    }
  });

  it('keeps an emptied role visible in the settings matrix', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const put = (capabilities: string[]) =>
        app.inject({
          method: 'PUT',
          url: '/api/settings/roles/qa-reviewer',
          headers: auth('tok-human'),
          payload: { capabilities, vocabulary: VOCABULARY },
        });

      const cleared = await put([]);
      expect(cleared.statusCode).toBe(200);
      const afterClear = (await roles(app)).find((row) => row.role === 'qa-reviewer');
      expect(afterClear).toBeDefined();
      expect(afterClear?.capabilities).toEqual([]);

      const restored = await put(['read', 'move']);
      expect(restored.statusCode).toBe(200);
      const afterRestore = (await roles(app)).find((row) => row.role === 'qa-reviewer');
      expect(afterRestore?.capabilities).toEqual(['read', 'move']);
    } finally {
      await app.close();
    }
  });

  it('refuses a prototype-key role name on PUT (400 validation_error)', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      for (const role of ['__proto__', 'constructor']) {
        const refused = await app.inject({
          method: 'PUT',
          url: `/api/settings/roles/${role}`,
          headers: auth('tok-human'),
          payload: { capabilities: ['read'], vocabulary: VOCABULARY },
        });
        expect(refused.statusCode).toBe(400);
        expect(refused.json().error.code).toBe('validation_error');
      }

      // Nothing was persisted and the matrix still lists only real roles.
      const rows = await roles(app);
      expect(rows.some((row) => row.role === '__proto__' || row.role === 'constructor')).toBe(
        false,
      );
    } finally {
      await app.close();
    }
  });

  it('refuses every settings route for an agent token (403 human_only)', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const requests = [
        { method: 'GET' as const, url: '/api/settings/tags' },
        { method: 'POST' as const, url: '/api/settings/tags', payload: { name: 'nope' } },
        { method: 'PATCH' as const, url: '/api/settings/tags/1', payload: { name: 'nope' } },
        { method: 'DELETE' as const, url: '/api/settings/tags/1' },
        { method: 'GET' as const, url: '/api/settings/roles' },
        {
          method: 'PUT' as const,
          url: '/api/settings/roles/developer',
          payload: { capabilities: ['read'], vocabulary: VOCABULARY },
        },
      ];
      for (const request of requests) {
        const res = await app.inject({ ...request, headers: auth('tok-dev') });
        expect(res.statusCode).toBe(403);
        expect(res.json().error.code).toBe('human_only');
      }

      // The refusal wins over body validation, too.
      const malformed = await app.inject({
        method: 'POST',
        url: '/api/settings/tags',
        headers: auth('tok-dev'),
        payload: {},
      });
      expect(malformed.statusCode).toBe(403);
      expect(malformed.json().error.code).toBe('human_only');

      // The boss is not human either.
      const boss = await app.inject({
        method: 'GET',
        url: '/api/settings/tags',
        headers: auth('tok-boss'),
      });
      expect(boss.statusCode).toBe(403);
      expect(boss.json().error.code).toBe('human_only');
    } finally {
      await app.close();
    }
  });
});

describe('settings - vocabulary guard and seat overrides (D8 / R-58)', () => {
  const put = (
    app: FastifyInstance,
    role: string,
    body: Record<string, unknown>,
  ) =>
    app.inject({
      method: 'PUT',
      url: `/api/settings/roles/${role}`,
      headers: auth('tok-human'),
      payload: body,
    });

  const overrideRows = (config: ReturnType<typeof makeConfig>): Array<Record<string, unknown>> => {
    const db = new Database(config.dbPath, { readonly: true });
    try {
      return db
        .prepare('SELECT role, capability, granted, changed_by FROM role_seat_overrides ORDER BY role, capability')
        .all() as Array<Record<string, unknown>>;
    } finally {
      db.close();
    }
  };

  it('refuses a save whose vocabulary is missing a server capability (409 client_outdated)', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const res = await put(app, 'developer', { capabilities: ['read', 'create'] });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('client_outdated');
      const stale = await put(app, 'developer', {
        capabilities: ['read', 'create'],
        vocabulary: ['read', 'create', 'update', 'assign', 'move', 'comment'],
      });
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error.code).toBe('client_outdated');
      // Nothing changed and no override was written.
      const developer = (await roles(app)).find((row) => row.role === 'developer');
      expect(developer?.capabilities).toEqual(['read', 'update', 'claim', 'move', 'comment']);
      expect(overrideRows(config)).toEqual([D47_OVERRIDE]);
    } finally {
      await app.close();
    }
  });

  it('an unchanged save writes no override row', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const current = (await roles(app)).find((row) => row.role === 'scrum-master');
      expect(current).toBeDefined();
      const res = await put(app, 'scrum-master', {
        capabilities: current!.capabilities,
        vocabulary: VOCABULARY,
      });
      expect(res.statusCode).toBe(200);
      expect(overrideRows(config)).toEqual([D47_OVERRIDE]);
    } finally {
      await app.close();
    }
  });

  it('records a removal as granted=0 and an addition as granted=1', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const current = (await roles(app)).find((row) => row.role === 'scrum-master');
      const withoutPlan = current!.capabilities.filter((capability) => capability !== 'plan');
      const removed = await put(app, 'scrum-master', {
        capabilities: withoutPlan,
        vocabulary: VOCABULARY,
      });
      expect(removed.statusCode).toBe(200);
      expect(overrideRows(config)).toEqual([
        D47_OVERRIDE,
        { role: 'scrum-master', capability: 'plan', granted: 0, changed_by: 'human' },
      ]);

      const added = await put(app, 'developer', {
        capabilities: ['read', 'update', 'move', 'comment', 'claim', 'plan'],
        vocabulary: VOCABULARY,
      });
      expect(added.statusCode).toBe(200);
      expect(overrideRows(config)).toEqual([
        { role: 'developer', capability: 'plan', granted: 1, changed_by: 'human' },
        D47_OVERRIDE,
        { role: 'scrum-master', capability: 'plan', granted: 0, changed_by: 'human' },
      ]);
    } finally {
      await app.close();
    }
  });

  it('a settings revoke or grant survives a restart', async () => {
    const { app, config } = await setupApp();
    const first = app;
    await first.ready();
    const current = (await roles(first)).find((row) => row.role === 'scrum-master');
    expect(current).toBeDefined();
    const revoked = await put(first, 'scrum-master', {
      capabilities: current!.capabilities.filter((capability) => capability !== 'plan'),
      vocabulary: VOCABULARY,
    });
    expect(revoked.statusCode).toBe(200);
    const granted = await put(first, 'designer', {
      capabilities: ['read', 'plan'],
      vocabulary: VOCABULARY,
    });
    expect(granted.statusCode).toBe(200);
    await first.close();

    const second = buildApp(config, { opencode: fakeOpenCode().integration });
    try {
      await second.ready();
      const rows = await roles(second);
      expect(rows.find((row) => row.role === 'scrum-master')?.capabilities).not.toContain('plan');
      expect(rows.find((row) => row.role === 'designer')?.capabilities).toEqual(['read', 'plan']);
    } finally {
      await second.close();
    }

    // A third start is a no-op: the same override rows are applied again.
    const third = buildApp(config, { opencode: fakeOpenCode().integration });
    try {
      await third.ready();
      const rows = await roles(third);
      expect(rows.find((row) => row.role === 'scrum-master')?.capabilities).not.toContain('plan');
      expect(rows.find((row) => row.role === 'designer')?.capabilities).toEqual(['read', 'plan']);
    } finally {
      await third.close();
    }
  });
});

