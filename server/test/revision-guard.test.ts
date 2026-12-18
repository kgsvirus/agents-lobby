// Revision invariant (0016/T18, narrowed in 0021): every artifact bump-matrix
// field bumps revision in the same UPDATE; ownership, phase and other
// non-artifact edits do not; a no-op or a status-only move does not; direct SQL
// cannot under-bump or spuriously bump. Real SQLite, persisted rows.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/infrastructure/config/index.js';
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
  post(app, `/api/tasks/${id}/move`, {
    to_status: to,
    expected_status: expected,
    ...(to === 'Ready for testing' ||
    to === 'For approval' ||
    (to === 'On-going' && expected === 'For approval')
      ? { note: 'handoff' }
      : {}),
  });

function raw(config: AppConfig): Database.Database {
  return new Database(config.dbPath);
}

describe('revision matrix (service path)', () => {
  it('bumps revision and stales an approval for artifact fields; non-artifact edits do neither', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const item = (await post(app, '/api/backlog', { project: 'TaskFlow', title: 'item', type: 'feature' })).json() as {
        id: number;
      };
      // An item without its own work row can still take a link (legacy shape);
      // the link is not an artifact field and must not bump the revision.
      const cleanup = raw(config);
      cleanup.prepare('DELETE FROM task_events WHERE task_id = ?').run(item.id);
      cleanup.prepare('DELETE FROM tasks WHERE id = ?').run(item.id);
      cleanup.close();
      const tags = (await app.inject({ method: 'GET', url: '/api/settings/tags', headers: auth('tok-human') })).json() as Array<{
        id: number;
      }>;
      const cases: Array<[string, Record<string, unknown>, boolean]> = [
        ['title', { title: 'renamed' }, true],
        ['description', { description: 'detail' }, true],
        ['implementation_ref', { implementation_ref: 'REF-B' }, true],
        ['assignee', { assignee: 'dev' }, false],
        ['tag_id', { tag_id: tags[0]!.id }, false],
        ['phase', { phase: 2 }, false],
        ['backlog_item_id', { backlog_item_id: item.id }, false],
      ];
      for (const [field, payload, artifact] of cases) {
        const task = await createTask(app);
        expect((await approve(app, task.id)).statusCode).toBe(200);
        const patched = await patch(app, `/api/tasks/${task.id}`, payload);
        expect(patched.statusCode, field).toBe(200);
        expect(patched.json().revision, field).toBe(artifact ? 2 : 1);
        if (field === 'implementation_ref') {
          expect(patched.json().implementation_ref_norm).toBe('REF-B');
        }
        expect(patched.json().approval.decision, field).toBe(artifact ? null : 'approved');
        // The rev-1 approval satisfies the pair only when nothing bumped it.
        const done = await move(app, task.id, 'Done', 'To do');
        expect(done.statusCode, field).toBe(artifact ? 409 : 200);
        if (artifact) expect(done.json().error.code, field).toBe('approval_stale');
      }
    } finally {
      await app.close();
    }
  });

  it('does not bump on a no-op patch or a status-only move', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app, { title: 'same' });
      expect((await approve(app, task.id)).statusCode).toBe(200);
      const noop = await patch(app, `/api/tasks/${task.id}`, { title: 'same' });
      expect(noop.statusCode).toBe(200);
      expect(noop.json().revision).toBe(1);

      // Status-only moves are outside the bump matrix, through the declared walk.
      expect((await move(app, task.id, 'On-going', 'To do')).json().revision).toBe(1);
      expect((await move(app, task.id, 'Ready for testing', 'On-going')).json().revision).toBe(1);
      expect((await move(app, task.id, 'Testing', 'Ready for testing')).json().revision).toBe(1);
      expect((await move(app, task.id, 'For approval', 'Testing')).json().revision).toBe(1);
      // The approval recorded for (revision 1, no ref) still covers the pair.
      const done = await move(app, task.id, 'Done', 'For approval');
      expect(done.statusCode).toBe(200);
      expect(done.json().revision).toBe(1);

      const db = raw(config);
      expect(db.prepare('SELECT revision FROM tasks WHERE id = ?').get(task.id)).toEqual({ revision: 1 });
      db.close();
    } finally {
      await app.close();
    }
  });
});

describe('revision matrix (direct SQL / T18)', () => {
  it('aborts an under-bump, a spurious bump and a multi-step bump', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      const db = raw(config);
      const before = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);

      expect(() => db.prepare("UPDATE tasks SET title = 'x' WHERE id = ?").run(task.id)).toThrow();
      expect(() => db.prepare('UPDATE tasks SET revision = revision + 1 WHERE id = ?').run(task.id)).toThrow();
      expect(() =>
        db.prepare("UPDATE tasks SET description = 'd', revision = revision + 2 WHERE id = ?").run(task.id),
      ).toThrow();
      // The failed statements are atomic: the row is unchanged.
      expect(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id)).toEqual(before);

      // A paired change commits.
      expect(() =>
        db.prepare("UPDATE tasks SET title = 'ok', revision = revision + 1 WHERE id = ?").run(task.id),
      ).not.toThrow();
      expect(db.prepare('SELECT title, revision FROM tasks WHERE id = ?').get(task.id)).toEqual({
        title: 'ok',
        revision: 2,
      });
      // Null-safe no-op and status-only updates stay allowed.
      expect(() => db.prepare('UPDATE tasks SET assignee = NULL WHERE id = ?').run(task.id)).not.toThrow();
      expect(() => db.prepare("UPDATE tasks SET status = 'Done' WHERE id = ?").run(task.id)).not.toThrow();
      expect(db.prepare('SELECT status, revision FROM tasks WHERE id = ?').get(task.id)).toEqual({
        status: 'Done',
        revision: 2,
      });
      db.close();
    } finally {
      await app.close();
    }
  });
});
