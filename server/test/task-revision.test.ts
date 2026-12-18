// Workflow 1:1 T2: the bump matrix is the three artifact fields. Ownership
// (assignee), phase and the other non-artifact edits move without touching the
// revision or staling an approval; T18 enforces the same split at the DB.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/infrastructure/config/index.js';
import { BUMP_FIELDS } from '../src/modules/tasks/application/task-service.js';
import { fakeOpenCode } from './chat-fakes.js';
import { issuePassVerdict, makeConfig, registerProject, tempDir } from './helpers.js';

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

async function setupApp(): Promise<{ app: FastifyInstance; config: AppConfig }> {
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
  await registerProject(app, 'TaskFlow', join(projectsDir, 'TaskFlow'));
  return { app, config };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const post = (app: FastifyInstance, url: string, payload: unknown, token = 'tok-human') =>
  app.inject({ method: 'POST', url, headers: auth(token), payload });
const patch = (app: FastifyInstance, url: string, payload: unknown, token = 'tok-human') =>
  app.inject({ method: 'PATCH', url, headers: auth(token), payload });

async function createTask(app: FastifyInstance, input: Record<string, unknown> = {}) {
  const res = await post(app, '/api/tasks', { project: 'TaskFlow', phase: 0, title: 'T', ...input });
  expect(res.statusCode).toBe(200);
  return res.json();
}

const approve = async (app: FastifyInstance, id: number) => {
  const verdictId = await issuePassVerdict(app, id);
  return post(app, `/api/tasks/${id}/approvals`, { decision: 'approved', verdict_id: verdictId }, 'tok-boss');
};

const move = (app: FastifyInstance, id: number, to: string, expected: string) =>
  post(app, `/api/tasks/${id}/move`, { to_status: to, expected_status: expected });

describe('bump matrix shrinks to the artifact fields', () => {
  it('assignee and phase changes do not increment the revision or stale an approval', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      for (const [field, payload] of [
        ['assignee', { assignee: 'dev' }],
        ['phase', { phase: 4 }],
      ] as const) {
        const task = await createTask(app);
        expect((await approve(app, task.id)).statusCode, field).toBe(200);
        const patched = await patch(app, `/api/tasks/${task.id}`, payload);
        expect(patched.statusCode, field).toBe(200);
        expect(patched.json().revision, field).toBe(1);
        expect(patched.json().approval, field).toMatchObject({
          revision: 1,
          decision: 'approved',
        });
        // The approval still covers the pair, so Done is allowed.
        const done = await move(app, task.id, 'Done', 'To do');
        expect(done.statusCode, field).toBe(200);
        expect(done.json().revision, field).toBe(1);
      }
    } finally {
      await app.close();
    }
  });

  it('title, description and implementation_ref increment the revision and stale an approval', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      expect(BUMP_FIELDS).toEqual([
        'title',
        'description',
        'acceptance_criteria',
        'implementation_ref',
      ]);
      for (const [field, payload] of [
        ['title', { title: 'renamed' }],
        ['description', { description: 'detail' }],
        ['implementation_ref', { implementation_ref: 'REF-B' }],
      ] as const) {
        const task = await createTask(app);
        expect((await approve(app, task.id)).statusCode, field).toBe(200);
        const patched = await patch(app, `/api/tasks/${task.id}`, payload);
        expect(patched.statusCode, field).toBe(200);
        expect(patched.json().revision, field).toBe(2);
        expect(patched.json().approval.decision, field).toBeNull();
        const done = await move(app, task.id, 'Done', 'To do');
        expect(done.statusCode, field).toBe(409);
        expect(done.json().error.code, field).toBe('approval_stale');
      }
    } finally {
      await app.close();
    }
  });

  it('T18 drift: DB behaviour matches BUMP_FIELDS across all seven previously-guarded columns', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const item = (
        await post(app, '/api/backlog', { project: 'TaskFlow', title: 'item', type: 'feature' })
      ).json() as { id: number };
      const tags = (
        await app.inject({ method: 'GET', url: '/api/settings/tags', headers: auth('tok-human') })
      ).json() as Array<{ id: number }>;
      const tagId = tags[0]!.id;
      const db = new Database(config.dbPath);
      const handled = new Set<string>();
      const columns: Array<{
        column: string;
        first: string;
        second: string;
        params: (value: string) => Array<unknown>;
      }> = [
        { column: 'title', first: 'x', second: 'y', params: (v) => [v] },
        { column: 'description', first: 'd1', second: 'd2', params: (v) => [v] },
        { column: 'implementation_ref', first: 'ref1', second: 'ref2', params: (v) => [v] },
        { column: 'assignee', first: 'dev', second: 'qa', params: (v) => [v] },
        { column: 'tag_id', first: String(tagId), second: 'NULL', params: (v) => (v === 'NULL' ? [] : [tagId]) },
        { column: 'phase', first: '2', second: '3', params: (v) => [Number(v)] },
        {
          column: 'backlog_item_id',
          first: String(item.id),
          second: 'NULL',
          params: (v) => (v === 'NULL' ? [] : [item.id]),
        },
      ];
      for (const { column, first, second, params } of columns) {
        const artifact = (BUMP_FIELDS as readonly string[]).includes(column);
        handled.add(column);
        const task = await createTask(app);
        const set = (value: string) => {
          if (column === 'implementation_ref' && value !== 'NULL') {
            return 'implementation_ref = ?, implementation_ref_norm = ?';
          }
          return value === 'NULL' ? `${column} = NULL` : `${column} = ?`;
        };
        const values = (value: string) =>
          column === 'implementation_ref' && value !== 'NULL'
            ? [value, value]
            : params(value);

        if (artifact) {
          // An artifact change without a bump is refused.
          expect(
            () => db.prepare(`UPDATE tasks SET ${set(first)} WHERE id = ?`).run(...values(first), task.id),
            `${column} without bump`,
          ).toThrow();
          expect(
            db.prepare(`SELECT ${column} AS v, revision FROM tasks WHERE id = ?`).get(task.id),
          ).toEqual({ v: task[column] ?? null, revision: 1 });

          // The paired artifact change + bump commits.
          expect(() =>
            db
              .prepare(`UPDATE tasks SET ${set(first)}, revision = revision + 1 WHERE id = ?`)
              .run(...values(first), task.id),
          ).not.toThrow();
          expect(
            db.prepare(`SELECT revision FROM tasks WHERE id = ?`).get(task.id),
          ).toEqual({ revision: 2 });
        } else {
          // A non-artifact change without a bump is allowed.
          expect(() =>
            db.prepare(`UPDATE tasks SET ${set(first)} WHERE id = ?`).run(...values(first), task.id),
          ).not.toThrow();
          expect(
            db.prepare(`SELECT revision FROM tasks WHERE id = ?`).get(task.id),
          ).toEqual({ revision: 1 });

          // A phantom bump with only that non-artifact change is refused.
          expect(
            () =>
              db
                .prepare(`UPDATE tasks SET ${set(second)}, revision = revision + 1 WHERE id = ?`)
                .run(...values(second), task.id),
            `${column} with bump`,
          ).toThrow();
          expect(
            db.prepare(`SELECT revision FROM tasks WHERE id = ?`).get(task.id),
          ).toEqual({ revision: 1 });
        }
      }
      expect([...handled].sort()).toEqual(
        [
          'assignee',
          'backlog_item_id',
          'description',
          'implementation_ref',
          'phase',
          'tag_id',
          'title',
        ].sort(),
      );
      db.close();
    } finally {
      await app.close();
    }
  });
});
