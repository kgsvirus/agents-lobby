// Backlog (planning Stage 1): numbering, ordering, lifecycle and the refusal
// codes, over a real SQLite database. Reads assert persisted rows, not only
// response bodies.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/infrastructure/config/index.js';
import { fakeOpenCode } from './chat-fakes.js';
import { makeConfig, registerProject, tempDir } from './helpers.js';

const REGISTRY = {
  serverUrl: 'http://localhost:4096',
  boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
  agents: [
    { name: 'sm', project: 'TaskFlow', session: 'ses_sm', role: 'scrum-master' },
    { name: 'dev', project: 'TaskFlow', session: 'ses_dev', role: 'developer' },
    { name: 'coord', project: 'TaskFlow', session: 'ses_coord', role: 'coordinator' },
    { name: 'outsider', project: 'Other', session: 'ses_out', role: 'developer' },
    { name: 'sm-other', project: 'Other', session: 'ses_smo', role: 'scrum-master' },
  ],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-boss': { name: 'boss', kind: 'boss' },
    'tok-sm': { name: 'sm', kind: 'agent' },
    'tok-dev': { name: 'dev', kind: 'agent' },
    'tok-coord': { name: 'coord', kind: 'agent' },
    'tok-outsider': { name: 'outsider', kind: 'agent' },
    'tok-sm-other': { name: 'sm-other', kind: 'agent' },
  },
};

interface Setup {
  app: FastifyInstance;
  config: AppConfig;
}

async function setupApp(): Promise<Setup> {
  const dir = tempDir();
  const registryPath = `${dir}/agents.json`;
  writeFileSync(registryPath, JSON.stringify(REGISTRY));
  const projectsDir = `${dir}/projects`;
  mkdirSync(`${projectsDir}/TaskFlow`, { recursive: true });
  mkdirSync(`${projectsDir}/Other`, { recursive: true });
  const peerAuthFile = `${dir}/peer-auth.json`;
  writeFileSync(peerAuthFile, JSON.stringify({ tokens: PEER_AUTH.tokens }));
  const config = makeConfig(
    dir,
    { LOBBY_REGISTRY_PATH: registryPath, LOBBY_PROJECTS_DIR: projectsDir },
    `${dir}/server.auth.json`,
    peerAuthFile,
  );
  const app = buildApp(config, { opencode: fakeOpenCode().integration });
  await registerProject(app, 'TaskFlow', join(projectsDir, 'TaskFlow'));
  await registerProject(app, 'Other', join(projectsDir, 'Other'));
  return { app, config };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

interface Item {
  id: number;
  project: string;
  number: number;
  position: number;
  title: string;
  description: string | null;
  acceptance_criteria: string | null;
  type: string;
  estimate: number | null;
  status: string;
  done_override_actor: string | null;
  done_override_reason: string | null;
  done_override_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  dropped_at: string | null;
  dropped_reason: string | null;
}

async function create(
  app: FastifyInstance,
  payload: Record<string, unknown>,
  token = 'tok-human',
): Promise<Item> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/backlog',
    headers: auth(token),
    payload: { project: 'TaskFlow', type: 'feature', ...payload },
  });
  expect(res.statusCode).toBe(200);
  return res.json();
}

const list = (app: FastifyInstance, query: string, token = 'tok-human') =>
  app.inject({ method: 'GET', url: `/api/backlog?${query}`, headers: auth(token) });

/** Read-only second handle on the app's database: assertions see the rows. */
function rows(config: AppConfig): Database.Database {
  return new Database(config.dbPath, { readonly: true });
}

describe('backlog - identity, numbering and order', () => {
  it('creates an open item as number 1, position 1 and persists it', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const item = await create(app, { title: 'First item' });
      expect(item).toMatchObject({
        project: 'TaskFlow',
        number: 1,
        position: 1,
        title: 'First item',
        type: 'feature',
        status: 'open',
        created_by: 'human',
      });
      const db = rows(config);
      expect(db.prepare('SELECT project_id, number, position, status FROM backlog_items').all()).toEqual([
        { project_id: expect.any(Number), number: 1, position: 1, status: 'open' },
      ]);
      expect(db.prepare('SELECT next_item_number FROM project_counters pc JOIN registered_projects rp ON rp.id = pc.project_id WHERE rp.name = ?').get('TaskFlow')).toEqual({ next_item_number: 2 });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('numbers per project and never reuses a number after a hard delete', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const one = await create(app, { title: 'one' });
      await create(app, { title: 'two' });
      const other = await create(app, { project: 'Other', title: 'other one' });
      expect([one.number, other.number]).toEqual([1, 1]);

      const db = new Database(config.dbPath);
      // The item owns a same-id work row; remove it before the hard delete.
      db.prepare('DELETE FROM task_events WHERE task_id = ?').run(one.id);
      db.prepare('DELETE FROM tasks WHERE backlog_item_id = ?').run(one.id);
      db.prepare('DELETE FROM backlog_items WHERE id = ?').run(one.id);
      db.close();
      const three = await create(app, { title: 'three' });
      expect(three.number).toBe(3);
    } finally {
      await app.close();
    }
  });

  it('appends at MAX(position)+1 and numbers stay stable across a move', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const a = await create(app, { title: 'a' });
      const b = await create(app, { title: 'b' });
      const c = await create(app, { title: 'c' });
      expect([a.position, b.position, c.position]).toEqual([1, 2, 3]);

      const moved = await app.inject({
        method: 'POST',
        url: `/api/backlog/${c.id}/move`,
        headers: auth('tok-human'),
        payload: { after_id: null },
      });
      expect(moved.statusCode).toBe(200);
      const ordered = (await list(app, 'project=TaskFlow')).json() as Item[];
      expect(ordered.map((item) => item.title)).toEqual(['c', 'a', 'b']);
      expect(ordered.map((item) => item.position)).toEqual([1, 2, 3]);
      expect(ordered.map((item) => item.number)).toEqual([3, 1, 2]);
    } finally {
      await app.close();
    }
  });

  it('keeps other projects isolated when moving', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const one = await create(app, { project: 'Other', title: 'other' });
      expect(one.position).toBe(1);
      const mov = await app.inject({
        method: 'POST',
        url: `/api/backlog/${one.id}/move`,
        headers: auth('tok-human'),
        payload: { after_id: null },
      });
      expect(mov.statusCode).toBe(200);
      expect((await list(app, 'project=TaskFlow')).json()).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('filters and paginates the list by position', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const a = await create(app, { title: 'a', type: 'bug' });
      await create(app, { title: 'b' });
      const c = await create(app, { title: 'c', type: 'bug' });

      expect(((await list(app, 'project=TaskFlow&type=bug')).json() as Item[]).map((i) => i.title)).toEqual([
        'a',
        'c',
      ]);
      expect(((await list(app, 'project=TaskFlow&status=open')).json() as Item[]).length).toBe(3);
      expect(((await list(app, 'project=TaskFlow&status=done')).json() as Item[]).length).toBe(0);
      const page = (await list(app, `project=TaskFlow&after_position=1&limit=1`)).json() as Item[];
      expect(page.map((i) => i.title)).toEqual(['b']);
      const afterId = (await list(app, `project=TaskFlow&after_id=${a.id}&limit=10`)).json() as Item[];
      expect(afterId.map((i) => i.title)).toEqual(['b', 'c']);
      expect(c.position).toBe(3);
    } finally {
      await app.close();
    }
  });

  it('treats status=active as open+ready across pages while bare statuses stay literal', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const openOld = await create(app, { title: 'open old', acceptance_criteria: 'green' });
      const ready = await create(app, { title: 'ready item', acceptance_criteria: 'green' });
      const done = await create(app, { title: 'done item', acceptance_criteria: 'green' });
      const dropped = await create(app, { title: 'dropped item' });
      const openNew = await create(app, { title: 'open new', acceptance_criteria: 'green' });
      const action = (path: string, payload: unknown) =>
        app.inject({
          method: 'POST',
          url: path,
          headers: auth('tok-human'),
          payload,
        });

      expect((await action(`/api/backlog/${ready.id}/ready`, {})).statusCode).toBe(200);
      expect((await action(`/api/backlog/${done.id}/ready`, {})).statusCode).toBe(200);
      expect((await action(`/api/backlog/${done.id}/done`, { override_reason: 'done' })).statusCode).toBe(
        200,
      );
      expect((await action(`/api/backlog/${dropped.id}/drop`, {})).statusCode).toBe(200);

      const titlesOf = (res: { json: () => unknown }) =>
        (res.json() as Array<{ title: string }>).map((item) => item.title);

      // No status parameter keeps today's response: every status, position ASC.
      expect(titlesOf(await list(app, 'project=TaskFlow'))).toEqual([
        'open old',
        'ready item',
        'done item',
        'dropped item',
        'open new',
      ]);

      // active is the Open work queue: open plus ready, in position order.
      expect(titlesOf(await list(app, 'project=TaskFlow&status=active'))).toEqual([
        'open old',
        'ready item',
        'open new',
      ]);
      expect(titlesOf(await list(app, 'project=TaskFlow&status=open'))).toEqual([
        'open old',
        'open new',
      ]);
      expect(titlesOf(await list(app, 'project=TaskFlow&status=ready'))).toEqual(['ready item']);
      expect(titlesOf(await list(app, 'project=TaskFlow&status=done'))).toEqual(['done item']);
      expect(titlesOf(await list(app, 'project=TaskFlow&status=dropped'))).toEqual(['dropped item']);

      // Position cursor + limit apply after the filter.
      expect(
        titlesOf(
          await list(
            app,
            `project=TaskFlow&status=active&after_position=${openOld.position}&limit=2`,
          ),
        ),
      ).toEqual(['ready item', 'open new']);

      // Created-at keyset paging holds the filter across pages: newest first
      // skips the done and dropped rows between the active rows.
      const pageOne = (await list(app, 'project=TaskFlow&status=active&sort=newest&limit=1')).json() as Array<{
        id: number;
        title: string;
        created_at: string;
      }>;
      expect(pageOne.map((item) => item.title)).toEqual(['open new']);
      const afterOne = pageOne[0]!;
      const pageTwoRes = await list(
        app,
        `project=TaskFlow&status=active&sort=newest&limit=1&after_created_at=${encodeURIComponent(afterOne.created_at)}&after_id=${afterOne.id}`,
      );
      const pageTwo = pageTwoRes.json() as Array<{ id: number; title: string; created_at: string }>;
      expect(pageTwo.map((item) => item.title)).toEqual(['ready item']);
      const pageThree = (
        await list(
          app,
          `project=TaskFlow&status=active&sort=newest&limit=1&after_created_at=${encodeURIComponent(pageTwo[0]!.created_at)}&after_id=${pageTwo[0]!.id}`,
        )
      ).json() as Array<{ title: string }>;
      expect(pageThree.map((item) => item.title)).toEqual(['open old']);
    } finally {
      await app.close();
    }
  });

  it('defaults the list limit to 25 and caps it at 100', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      for (let index = 0; index < 26; index += 1) {
        await create(app, { title: `item ${index + 1}` });
      }
      const page = (await list(app, 'project=TaskFlow')).json() as Item[];
      expect(page).toHaveLength(25);
      expect(page.map((item) => item.position)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));

      const capped = await list(app, 'project=TaskFlow&limit=101');
      expect(capped.statusCode).toBe(400);
      expect(capped.json().error.code).toBe('validation_error');
      const full = (await list(app, 'project=TaskFlow&limit=100')).json() as Item[];
      expect(full).toHaveLength(26);
    } finally {
      await app.close();
    }
  });

  it('requires the project query and refuses an unknown project', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const missing = await app.inject({ method: 'GET', url: '/api/backlog', headers: auth('tok-human') });
      expect(missing.statusCode).toBe(400);
      expect(missing.json().error.code).toBe('validation_error');
      const unknown = await list(app, 'project=Nope');
      expect(unknown.statusCode).toBe(404);
      expect(unknown.json().error.code).toBe('project_not_found');
    } finally {
      await app.close();
    }
  });
});

describe('backlog - CRUD and payload validation', () => {
  it('creates with every optional field, reads it back and edits it', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const item = await create(app, {
        title: 'Full item',
        type: 'research',
        description: 'notes',
        acceptance_criteria: 'It works',
        estimate: 8,
      });
      expect(item).toMatchObject({
        type: 'research',
        description: 'notes',
        acceptance_criteria: 'It works',
        estimate: 8,
      });
      const patched = await app.inject({
        method: 'PATCH',
        url: `/api/backlog/${item.id}`,
        headers: auth('tok-human'),
        payload: { title: 'Renamed', estimate: 13, acceptance_criteria: 'Done means green' },
      });
      expect(patched.statusCode).toBe(200);
      expect(patched.json()).toMatchObject({
        title: 'Renamed',
        estimate: 13,
        acceptance_criteria: 'Done means green',
      });
    } finally {
      await app.close();
    }
  });

  it('refuses a status field on PATCH and unknown fields (400 validation_error)', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const item = await create(app, { title: 'x' });
      for (const payload of [{ status: 'done' }, { project: 'Other' }, { nope: 1 }]) {
        const res = await app.inject({
          method: 'PATCH',
          url: `/api/backlog/${item.id}`,
          headers: auth('tok-human'),
          payload,
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe('validation_error');
      }
      expect(((await list(app, 'project=TaskFlow')).json() as Item[])[0]?.status).toBe('open');
    } finally {
      await app.close();
    }
  });

  it('refuses a patch that would leave a ready item without an acceptance criterion, atomically', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const item = await create(app, { title: 'original title', acceptance_criteria: 'original AC' });
      await app.inject({
        method: 'POST',
        url: `/api/backlog/${item.id}/ready`,
        headers: auth('tok-human'),
        payload: {},
      });

      for (const criteria of [null, '   ']) {
        const res = await app.inject({
          method: 'PATCH',
          url: `/api/backlog/${item.id}`,
          headers: auth('tok-human'),
          payload: { title: 'changed title', acceptance_criteria: criteria },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe('validation_error');
        const db = rows(config);
        expect(
          db
            .prepare('SELECT title, acceptance_criteria, status FROM backlog_items WHERE id = ?')
            .get(item.id),
        ).toEqual({
          title: 'original title',
          acceptance_criteria: 'original AC',
          status: 'ready',
        });
        db.close();
      }

      // A valid multi-field patch commits every field together.
      const ok = await app.inject({
        method: 'PATCH',
        url: `/api/backlog/${item.id}`,
        headers: auth('tok-human'),
        payload: { title: 'new title', acceptance_criteria: 'new AC', estimate: 5 },
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toMatchObject({
        title: 'new title',
        acceptance_criteria: 'new AC',
        estimate: 5,
        status: 'ready',
      });
    } finally {
      await app.close();
    }
  });

  it('refuses invalid create payloads and unknown ids', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const invalid = [
        { title: '' },
        { title: 'x', type: 'epic' },
        { title: 'x', estimate: 0 },
        { title: 'x', estimate: 14 },
        { title: 'x', estimate: 2.5 },
        { title: 'x', acceptance_criteria: 7 },
      ];
      for (const payload of invalid) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/backlog',
          headers: auth('tok-human'),
          payload: { project: 'TaskFlow', type: 'feature', ...payload },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe('validation_error');
      }
      const patch = await app.inject({
        method: 'PATCH',
        url: '/api/backlog/9999',
        headers: auth('tok-human'),
        payload: { title: 'x' },
      });
      expect(patch.statusCode).toBe(404);
      expect(patch.json().error.code).toBe('item_not_found');
    } finally {
      await app.close();
    }
  });
});

describe('backlog - authorization and isolation', () => {
  it('reads need read; writes need plan (403 missing_capability)', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const item = await create(app, { title: 'x' });
      const writeAttempts = [
        { method: 'POST' as const, url: '/api/backlog', payload: { project: 'TaskFlow', title: 'y', type: 'feature' } },
        { method: 'PATCH' as const, url: `/api/backlog/${item.id}`, payload: { title: 'y' } },
        { method: 'POST' as const, url: `/api/backlog/${item.id}/move`, payload: { after_id: null } },
        { method: 'POST' as const, url: `/api/backlog/${item.id}/ready`, payload: {} },
        { method: 'POST' as const, url: `/api/backlog/${item.id}/drop`, payload: {} },
        { method: 'POST' as const, url: `/api/backlog/${item.id}/done`, payload: {} },
        { method: 'POST' as const, url: `/api/backlog/${item.id}/reopen`, payload: {} },
      ];
      for (const [token, capability] of [
        ['tok-dev', 'plan'],
        ['tok-coord', 'plan'],
      ] as const) {
        for (const request of writeAttempts) {
          const res = await app.inject({ ...request, headers: auth(token) });
          expect(res.statusCode).toBe(403);
          expect(res.json().error.code).toBe('missing_capability');
          expect(res.json().error.details).toEqual({ capability });
        }
      }
      // Every seeded planning role keeps the read path.
      for (const token of ['tok-sm', 'tok-human', 'tok-boss']) {
        expect((await list(app, 'project=TaskFlow', token)).statusCode).toBe(200);
      }
    } finally {
      await app.close();
    }
  });

  it('requires a credential in identity mode (401 unauthorized)', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const res = await app.inject({ method: 'GET', url: '/api/backlog?project=TaskFlow' });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe('unauthorized');
    } finally {
      await app.close();
    }
  });

  it('refuses an agent outside its membership and allows the scrum-master', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const refused = await app.inject({
        method: 'POST',
        url: '/api/backlog',
        headers: auth('tok-sm-other'),
        payload: { project: 'TaskFlow', title: 'not mine', type: 'feature' },
      });
      expect(refused.statusCode).toBe(403);
      expect(refused.json().error.code).toBe('project_forbidden');
      // The outsider's developer role has no plan; the capability refusal wins.
      const noPlan = await app.inject({
        method: 'POST',
        url: '/api/backlog',
        headers: auth('tok-outsider'),
        payload: { project: 'Other', title: 'no plan', type: 'feature' },
      });
      expect(noPlan.statusCode).toBe(403);
      expect(noPlan.json().error.code).toBe('missing_capability');
      // The scrum-master is a member and carries `plan`.
      const allowed = await create(app, { title: 'mine', project: 'Other' }, 'tok-sm-other');
      expect(allowed.project).toBe('Other');
      const sm = await create(app, { title: 'planned by sm' }, 'tok-sm');
      expect(sm.id).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });
});

describe('backlog - move and resequencing', () => {
  it('reorders 1..N, treats a self-move as a no-op and refuses unknown or cross-project anchors', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const a = await create(app, { title: 'a' });
      const b = await create(app, { title: 'b' });
      const c = await create(app, { title: 'c' });

      const selfMove = await app.inject({
        method: 'POST',
        url: `/api/backlog/${b.id}/move`,
        headers: auth('tok-human'),
        payload: { after_id: b.id },
      });
      expect(selfMove.statusCode).toBe(200);
      expect(selfMove.json().position).toBe(2);

      const move = await app.inject({
        method: 'POST',
        url: `/api/backlog/${a.id}/move`,
        headers: auth('tok-human'),
        payload: { after_id: c.id },
      });
      expect(move.statusCode).toBe(200);
      const ordered = (await list(app, 'project=TaskFlow')).json() as Item[];
      expect(ordered.map((item) => item.id)).toEqual([b.id, c.id, a.id]);
      expect(ordered.map((item) => item.position)).toEqual([1, 2, 3]);

      const unknown = await app.inject({
        method: 'POST',
        url: `/api/backlog/${a.id}/move`,
        headers: auth('tok-human'),
        payload: { after_id: 9999 },
      });
      expect(unknown.statusCode).toBe(404);
      expect(unknown.json().error.code).toBe('item_not_found');

      const other = await create(app, { project: 'Other', title: 'other' });
      const cross = await app.inject({
        method: 'POST',
        url: `/api/backlog/${a.id}/move`,
        headers: auth('tok-human'),
        payload: { after_id: other.id },
      });
      expect(cross.statusCode).toBe(404);
      expect(cross.json().error.code).toBe('item_not_found');
    } finally {
      await app.close();
    }
  });

  it('refuses to move a dropped item (409 item_dropped)', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const item = await create(app, { title: 'drop me' });
      await app.inject({
        method: 'POST',
        url: `/api/backlog/${item.id}/drop`,
        headers: auth('tok-human'),
        payload: {},
      });
      const res = await app.inject({
        method: 'POST',
        url: `/api/backlog/${item.id}/move`,
        headers: auth('tok-human'),
        payload: { after_id: null },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('item_dropped');
    } finally {
      await app.close();
    }
  });

  it('leaves a unique 1..N sequence after many sequential moves', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const items: Item[] = [];
      for (const title of ['a', 'b', 'c', 'd']) items.push(await create(app, { title }));
      const sequence = [items[3]!, null, items[0]!, items[1]!];
      for (const [index, anchor] of sequence.entries()) {
        const res = await app.inject({
          method: 'POST',
          url: `/api/backlog/${items[index % items.length]!.id}/move`,
          headers: auth('tok-human'),
          payload: { after_id: anchor === null ? null : anchor.id },
        });
        expect(res.statusCode).toBe(200);
      }
      const db = rows(config);
      expect(db.prepare('SELECT position FROM backlog_items ORDER BY position').all()).toEqual([
        { position: 1 },
        { position: 2 },
        { position: 3 },
        { position: 4 },
      ]);
      db.close();
    } finally {
      await app.close();
    }
  });
});

describe('backlog - item lifecycle', () => {
  it('ready needs a non-empty acceptance criterion', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const bare = await create(app, { title: 'bare' });
      const refused = await app.inject({
        method: 'POST',
        url: `/api/backlog/${bare.id}/ready`,
        headers: auth('tok-human'),
        payload: {},
      });
      expect(refused.statusCode).toBe(400);
      expect(refused.json().error.code).toBe('validation_error');

      const withAc = await create(app, { title: 'with ac', acceptance_criteria: 'signs off' });
      const ready = await app.inject({
        method: 'POST',
        url: `/api/backlog/${withAc.id}/ready`,
        headers: auth('tok-human'),
        payload: {},
      });
      expect(ready.statusCode).toBe(200);
      expect(ready.json().status).toBe('ready');
      // Same status is a no-op.
      const again = await app.inject({
        method: 'POST',
        url: `/api/backlog/${withAc.id}/ready`,
        headers: auth('tok-human'),
        payload: {},
      });
      expect(again.statusCode).toBe(200);
      expect(again.json().status).toBe('ready');
    } finally {
      await app.close();
    }
  });

  it('refuses ready by status before the acceptance-criterion gate', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      // A dropped item with no AC must answer 409 item_dropped, not 400.
      const dropped = await create(app, { title: 'dropped bare' });
      await app.inject({
        method: 'POST',
        url: `/api/backlog/${dropped.id}/drop`,
        headers: auth('tok-human'),
        payload: {},
      });
      const droppedReady = await app.inject({
        method: 'POST',
        url: `/api/backlog/${dropped.id}/ready`,
        headers: auth('tok-human'),
        payload: {},
      });
      expect(droppedReady.statusCode).toBe(409);
      expect(droppedReady.json().error.code).toBe('item_dropped');

      // A done item with no AC must answer 409 status_conflict, not 400.
      const done = await create(app, { title: 'done bare', acceptance_criteria: 'done ac' });
      await app.inject({
        method: 'POST',
        url: `/api/backlog/${done.id}/ready`,
        headers: auth('tok-human'),
        payload: {},
      });
      await app.inject({
        method: 'POST',
        url: `/api/backlog/${done.id}/done`,
        headers: auth('tok-human'),
        payload: { override_reason: 'closed without work' },
      });
      // Clear the AC while the item is done (allowed: the ready gate does not apply).
      const cleared = await app.inject({
        method: 'PATCH',
        url: `/api/backlog/${done.id}`,
        headers: auth('tok-human'),
        payload: { acceptance_criteria: null },
      });
      expect(cleared.statusCode).toBe(200);
      const doneReady = await app.inject({
        method: 'POST',
        url: `/api/backlog/${done.id}/ready`,
        headers: auth('tok-human'),
        payload: {},
      });
      expect(doneReady.statusCode).toBe(409);
      expect(doneReady.json().error.code).toBe('status_conflict');

    } finally {
      await app.close();
    }
  });

  it('pages newest and oldest with a (created_at, id) cursor over rows sharing a timestamp', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const created = [];
      for (let index = 1; index <= 4; index += 1) {
        created.push(await create(app, { title: `tie ${index}` }));
      }
      // Force one shared created_at: created_at alone would repeat or skip rows.
      const raw = new Database(config.dbPath);
      raw
        .prepare('UPDATE backlog_items SET created_at = ?')
        .run('2026-12-01T00:00:00.000Z');
      raw.close();
      const tie = '2026-12-01T00:00:00.000Z';
      const list = async (query: string): Promise<number[]> => {
        const res = await app.inject({
          method: 'GET',
          url: `/api/backlog?project=TaskFlow&${query}`,
          headers: auth('tok-human'),
        });
        expect(res.statusCode).toBe(200);
        return (res.json() as Item[]).map((item) => item.id);
      };

      // Newest: created_at DESC, id DESC - the higher id wins the tie.
      expect(await list('sort=newest&limit=2')).toEqual([created[3]!.id, created[2]!.id]);
      const newestNext = await list(
        `sort=newest&limit=2&after_created_at=${encodeURIComponent(tie)}&after_id=${created[2]!.id}`,
      );
      expect(newestNext).toEqual([created[1]!.id, created[0]!.id]);

      // Oldest: ASC, id ASC, and its cursor pages forward without a gap.
      expect(await list('sort=oldest&limit=2')).toEqual([created[0]!.id, created[1]!.id]);
      const oldestNext = await list(
        `sort=oldest&limit=2&after_created_at=${encodeURIComponent(tie)}&after_id=${created[1]!.id}`,
      );
      expect(oldestNext).toEqual([created[2]!.id, created[3]!.id]);

      // The pair is required together, and the old position cursor cannot
      // silently mix with the new order.
      for (const query of [
        `sort=newest&after_id=${created[0]!.id}`,
        `sort=newest&after_created_at=${encodeURIComponent(tie)}`,
        'sort=newest&after_position=1',
      ]) {
        const res = await app.inject({
          method: 'GET',
          url: `/api/backlog?project=TaskFlow&${query}`,
          headers: auth('tok-human'),
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe('validation_error');
      }
    } finally {
      await app.close();
    }
  });

  it("returns today's response when no new parameter is sent", async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const first = await create(app, { title: 'one' });
      const second = await create(app, { title: 'two' });
      const third = await create(app, { title: 'three' });

      const plain = await app.inject({
        method: 'GET',
        url: '/api/backlog?project=TaskFlow',
        headers: auth('tok-human'),
      });
      expect(plain.statusCode).toBe(200);
      const items = plain.json() as Item[];
      // Today's shape (a bare array) and order (position ASC).
      expect(Array.isArray(items)).toBe(true);
      expect(items.map((item) => item.id)).toEqual([first.id, second.id, third.id]);
      expect(items.map((item) => item.position)).toEqual([1, 2, 3]);

      // Byte-for-byte: the no-parameter call equals the explicit default window.
      const explicit = await app.inject({
        method: 'GET',
        url: '/api/backlog?project=TaskFlow&limit=25',
        headers: auth('tok-human'),
      });
      expect(explicit.statusCode).toBe(200);
      expect(items).toEqual(explicit.json() as Item[]);

      // The old position cursor and the filters behave exactly as before.
      const afterPosition = await app.inject({
        method: 'GET',
        url: '/api/backlog?project=TaskFlow&after_position=2',
        headers: auth('tok-human'),
      });
      expect((afterPosition.json() as Item[]).map((item) => item.id)).toEqual([third.id]);
      const openOnly = await app.inject({
        method: 'GET',
        url: '/api/backlog?project=TaskFlow&status=open&limit=2',
        headers: auth('tok-human'),
      });
      expect((openOnly.json() as Item[]).map((item) => item.id)).toEqual([first.id, second.id]);
    } finally {
      await app.close();
    }
  });

  it('drops from open or ready, stores dropped_at, and is idempotent', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const item = await create(app, { title: 'drop me' });
      const dropped = await app.inject({
        method: 'POST',
        url: `/api/backlog/${item.id}/drop`,
        headers: auth('tok-human'),
        payload: {},
      });
      expect(dropped.statusCode).toBe(200);
      expect(dropped.json().status).toBe('dropped');
      expect(dropped.json().dropped_at).toEqual(expect.any(String));
      const again = await app.inject({
        method: 'POST',
        url: `/api/backlog/${item.id}/drop`,
        headers: auth('tok-human'),
        payload: {},
      });
      expect(again.statusCode).toBe(200);
      const db = rows(config);
      expect(db.prepare('SELECT status, dropped_at FROM backlog_items WHERE id = ?').get(item.id)).toEqual({
        status: 'dropped',
        dropped_at: expect.any(String),
      });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('stores a drop reason and returns it in the payload', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const withReason = await create(app, { title: 'superseded' });
      const dropped = await app.inject({
        method: 'POST',
        url: `/api/backlog/${withReason.id}/drop`,
        headers: auth('tok-human'),
        payload: { reason: 'superseded by #12' },
      });
      expect(dropped.statusCode).toBe(200);
      expect(dropped.json()).toMatchObject({
        status: 'dropped',
        dropped_reason: 'superseded by #12',
        dropped_at: expect.any(String),
      });

      const list = await app.inject({
        method: 'GET',
        url: '/api/backlog?project=TaskFlow',
        headers: auth('tok-human'),
      });
      expect(list.statusCode).toBe(200);
      const fromList = (list.json() as Item[]).find((entry) => entry.id === withReason.id)!;
      expect(fromList.dropped_reason).toBe('superseded by #12');

      // No reason (and no body at all): the drop still works and stores none.
      const bare = await create(app, { title: 'no reason' });
      const bareDrop = await app.inject({
        method: 'POST',
        url: `/api/backlog/${bare.id}/drop`,
        headers: auth('tok-human'),
      });
      expect(bareDrop.statusCode).toBe(200);
      expect(bareDrop.json().dropped_reason).toBeNull();

      // A blank reason is no reason.
      const blank = await create(app, { title: 'blank reason' });
      const blankDrop = await app.inject({
        method: 'POST',
        url: `/api/backlog/${blank.id}/drop`,
        headers: auth('tok-human'),
        payload: { reason: '   ' },
      });
      expect(blankDrop.statusCode).toBe(200);
      expect(blankDrop.json().dropped_reason).toBeNull();

      const db = rows(config);
      expect(db.prepare('SELECT dropped_reason FROM backlog_items WHERE id = ?').get(withReason.id)).toEqual({
        dropped_reason: 'superseded by #12',
      });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('done refuses without linked tasks, forbids an agent override, and accepts a human override', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const item = await create(app, { title: 'reach done', acceptance_criteria: 'green' });
      const ready = await app.inject({
        method: 'POST',
        url: `/api/backlog/${item.id}/ready`,
        headers: auth('tok-human'),
        payload: {},
      });
      expect(ready.statusCode).toBe(200);

      // Every new item has a same-id work row; drop that row to exercise the
      // no_linked_tasks branch (legacy items without a work row).
      const cleanup = new Database(config.dbPath);
      cleanup.prepare('DELETE FROM task_events WHERE task_id = ?').run(item.id);
      cleanup.prepare('DELETE FROM tasks WHERE backlog_item_id = ?').run(item.id);
      cleanup.close();

      const refused = await app.inject({
        method: 'POST',
        url: `/api/backlog/${item.id}/done`,
        headers: auth('tok-boss'),
        payload: {},
      });
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.code).toBe('item_not_completable');
      expect(refused.json().error.details).toEqual({ reason: 'no_linked_tasks' });

      const agentOverride = await app.inject({
        method: 'POST',
        url: `/api/backlog/${item.id}/done`,
        headers: auth('tok-sm'),
        payload: { override_reason: 'shipping' },
      });
      expect(agentOverride.statusCode).toBe(403);
      expect(agentOverride.json().error.code).toBe('override_forbidden');

      const done = await app.inject({
        method: 'POST',
        url: `/api/backlog/${item.id}/done`,
        headers: auth('tok-human'),
        payload: { override_reason: 'shipping' },
      });
      expect(done.statusCode).toBe(200);
      expect(done.json()).toMatchObject({
        status: 'done',
        done_override_actor: 'human',
        done_override_reason: 'shipping',
        done_override_at: expect.any(String),
      });
      const db = rows(config);
      expect(
        db
          .prepare(
            'SELECT status, done_override_actor, done_override_reason, done_override_at FROM backlog_items WHERE id = ?',
          )
          .get(item.id),
      ).toEqual({
        status: 'done',
        done_override_actor: 'human',
        done_override_reason: 'shipping',
        done_override_at: expect.any(String),
      });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('done from open refuses (409 item_not_ready)', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const item = await create(app, { title: 'not ready', acceptance_criteria: 'green' });
      const res = await app.inject({
        method: 'POST',
        url: `/api/backlog/${item.id}/done`,
        headers: auth('tok-human'),
        payload: { override_reason: 'x' },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('item_not_ready');
    } finally {
      await app.close();
    }
  });

  it('reopens done and dropped items for human/boss only, clearing the trio and dropped_at', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const item = await create(app, { title: 'reopen', acceptance_criteria: 'green' });
      await app.inject({ method: 'POST', url: `/api/backlog/${item.id}/ready`, headers: auth('tok-human'), payload: {} });
      await app.inject({
        method: 'POST',
        url: `/api/backlog/${item.id}/done`,
        headers: auth('tok-human'),
        payload: { override_reason: 'ship' },
      });

      const refused = await app.inject({
        method: 'POST',
        url: `/api/backlog/${item.id}/reopen`,
        headers: auth('tok-sm'),
        payload: {},
      });
      expect(refused.statusCode).toBe(403);
      expect(refused.json().error.code).toBe('human_only');

      const reopened = await app.inject({
        method: 'POST',
        url: `/api/backlog/${item.id}/reopen`,
        headers: auth('tok-boss'),
        payload: {},
      });
      expect(reopened.statusCode).toBe(200);
      expect(reopened.json()).toMatchObject({
        status: 'open',
        done_override_actor: null,
        done_override_reason: null,
        done_override_at: null,
        dropped_at: null,
      });

      const dropped = await create(app, { title: 'dropped' });
      await app.inject({ method: 'POST', url: `/api/backlog/${dropped.id}/drop`, headers: auth('tok-human'), payload: {} });
      const back = await app.inject({
        method: 'POST',
        url: `/api/backlog/${dropped.id}/reopen`,
        headers: auth('tok-human'),
        payload: {},
      });
      expect(back.statusCode).toBe(200);
      expect(back.json()).toMatchObject({ status: 'open', dropped_at: null });
    } finally {
      await app.close();
    }
  });

  it('reports refused transitions with their planning code', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const item = await create(app, { title: 'settled', acceptance_criteria: 'green' });
      await app.inject({ method: 'POST', url: `/api/backlog/${item.id}/ready`, headers: auth('tok-human'), payload: {} });
      await app.inject({
        method: 'POST',
        url: `/api/backlog/${item.id}/done`,
        headers: auth('tok-human'),
        payload: { override_reason: 'ship' },
      });
      for (const action of ['ready', 'drop'] as const) {
        const res = await app.inject({
          method: 'POST',
          url: `/api/backlog/${item.id}/${action}`,
          headers: auth('tok-human'),
          payload: {},
        });
        expect(res.statusCode).toBe(409);
        expect(res.json().error.code).toBe('status_conflict');
      }
    } finally {
      await app.close();
    }
  });
});

describe('backlog - project removal guard', () => {
  it('refuses to remove a project that still holds planning data (409 project_has_planning_data)', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const item = await create(app, { title: 'keep me' });
      // The item owns a work row; remove it so only planning data remains.
      const cleanup = new Database(config.dbPath);
      cleanup.prepare('DELETE FROM task_events WHERE task_id = ?').run(item.id);
      cleanup.prepare('DELETE FROM tasks WHERE backlog_item_id = ?').run(item.id);
      cleanup.close();
      const projects = (
        await app.inject({ method: 'GET', url: '/api/projects', headers: auth('tok-human') })
      ).json() as Array<{ id: number; name: string }>;
      const id = projects.find((project) => project.name === 'TaskFlow')!.id;
      const res = await app.inject({
        method: 'DELETE',
        url: `/api/projects/${id}`,
        headers: auth('tok-human'),
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('project_has_planning_data');
      expect(res.json().error.details).toEqual({ backlogItems: 1, sprints: 0 });
      const db = rows(config);
      expect(db.prepare('SELECT COUNT(*) AS n FROM backlog_items').get()).toEqual({ n: 1 });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('keeps the task guard ahead of the planning guard', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      await create(app, { title: 'planning data' });
      const task = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: auth('tok-human'),
        payload: { project: 'TaskFlow', phase: 3, title: 'task data' },
      });
      expect(task.statusCode).toBe(200);
      const projects = (
        await app.inject({ method: 'GET', url: '/api/projects', headers: auth('tok-human') })
      ).json() as Array<{ id: number; name: string }>;
      const id = projects.find((project) => project.name === 'TaskFlow')!.id;
      const res = await app.inject({
        method: 'DELETE',
        url: `/api/projects/${id}`,
        headers: auth('tok-human'),
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('project_has_tasks');
    } finally {
      await app.close();
    }
  });
});

describe('backlog - meta', () => {
  it('reports the vocabulary and the caller capabilities', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const human = await app.inject({ method: 'GET', url: '/api/planning/meta', headers: auth('tok-human') });
      expect(human.statusCode).toBe(200);
      expect(human.json()).toMatchObject({
        types: ['feature', 'bug', 'chore', 'research', 'deploy'],
        statuses: ['open', 'ready', 'done', 'dropped'],
      });
      expect(human.json().capabilities).toEqual([
        'read',
        'create',
        'update',
        'assign',
        'move',
        'comment',
        'plan',
        'approve',
      ]);
      expect(human.json().caller_kind).toBe('human');

      const developer = await app.inject({ method: 'GET', url: '/api/planning/meta', headers: auth('tok-dev') });
      expect(developer.json().capabilities).toEqual(['read', 'update', 'claim', 'move', 'comment']);
      expect(developer.json().caller_kind).toBe('agent');
    } finally {
      await app.close();
    }
  });
});
