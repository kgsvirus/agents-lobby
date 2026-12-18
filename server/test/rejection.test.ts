// Workflow 1:1 T4: a fail verdict is a one-act rejection - verdict, rejected
// approval, return to On-going at the last On-going owner, and the verdict as
// the handoff note all commit together. The failed pair can never be approved.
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
const get = (app: FastifyInstance, url: string, token = 'tok-human') =>
  app.inject({ method: 'GET', url, headers: auth(token) });

async function createTask(app: FastifyInstance) {
  const res = await post(app, '/api/tasks', {
    project: 'TaskFlow',
    phase: 4,
    title: 'T',
    assignee: 'dev',
    implementation_ref: 'REF-A',
  });
  expect(res.statusCode).toBe(200);
  return res.json();
}

const move = (
  app: FastifyInstance,
  id: number,
  to: string,
  expected: string,
  note?: string,
) =>
  post(app, `/api/tasks/${id}/move`, {
    to_status: to,
    expected_status: expected,
    ...(note === undefined ? {} : { note }),
  });

async function walkToTesting(app: FastifyInstance, id: number) {
  expect((await move(app, id, 'On-going', 'To do')).statusCode).toBe(200);
  expect((await move(app, id, 'Ready for testing', 'On-going', 'ready')).statusCode).toBe(200);
  expect((await move(app, id, 'Testing', 'Ready for testing')).statusCode).toBe(200);
}

const failVerdict = (app: FastifyInstance, id: number, input: Record<string, unknown> = {}) =>
  post(
    app,
    `/api/tasks/${id}/verdicts`,
    {
      decision: 'fail',
      revision: 1,
      implementation_ref: 'REF-A',
      criteria: [
        { criterion: 'tests green', passed: false, evidence: 'expected 200, got 500' },
      ],
      notes: 'tests failed',
      ...input,
    },
    'tok-qa',
  );

const passVerdict = (app: FastifyInstance, id: number, input: Record<string, unknown> = {}) =>
  post(
    app,
    `/api/tasks/${id}/verdicts`,
    {
      decision: 'pass',
      revision: 1,
      implementation_ref: 'REF-A',
      criteria: [{ criterion: 'tests green', passed: true, evidence: '39/39' }],
      notes: 'ok',
      ...input,
    },
    'tok-qa',
  );

describe('one-act rejection', () => {
  it('a fail verdict records the verdict and rejected approval, moves to On-going and carries the note', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      await walkToTesting(app, task.id);

      const res = await failVerdict(app, task.id);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        task_id: task.id,
        revision: 1,
        implementation_ref: 'REF-A',
        decision: 'fail',
        notes: 'tests failed',
        actor: 'qa',
      });

      const detail = (await get(app, `/api/tasks/${task.id}`)).json();
      expect(detail).toMatchObject({
        status: 'On-going',
        assignee: 'dev',
        handoff_note: 'tests failed',
      });
      expect(
        detail.events.some(
          (event: { kind: string; old_value: string; new_value: string; body: string }) =>
            event.kind === 'handed_off' &&
            event.old_value === 'qa' &&
            event.new_value === 'dev' &&
            event.body === 'tests failed',
        ),
      ).toBe(true);

      const db = new Database(config.dbPath, { readonly: true });
      expect(
        db
          .prepare(
            'SELECT decision, revision, implementation_ref_norm, actor FROM task_verdicts WHERE task_id = ?',
          )
          .all(task.id),
      ).toEqual([
        {
          decision: 'fail',
          revision: 1,
          implementation_ref_norm: 'REF-A',
          actor: 'qa',
        },
      ]);
      expect(
        db
          .prepare(
            'SELECT decision, revision, implementation_ref_norm, actor FROM task_approvals WHERE task_id = ?',
          )
          .all(task.id),
      ).toEqual([
        {
          decision: 'rejected',
          revision: 1,
          implementation_ref_norm: 'REF-A',
          actor: 'qa',
        },
      ]);
      db.close();
    } finally {
      await app.close();
    }
  });

  it('refuses approval of the failed pair and allows it only after a new artifact revision and pass verdict', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      await walkToTesting(app, task.id);
      const fail = await failVerdict(app, task.id);
      expect(fail.statusCode).toBe(200);

      const blocked = await post(
        app,
        `/api/tasks/${task.id}/approvals`,
        { decision: 'approved', verdict_id: fail.json().id },
        'tok-boss',
      );
      expect(blocked.statusCode).toBe(409);
      expect(blocked.json().error.code).toBe('approval_rejected');

      // Rework changes the artifact -> new revision, then a fresh verdict lets it pass.
      expect(
        (
          await app.inject({
            method: 'PATCH',
            url: `/api/tasks/${task.id}`,
            headers: auth('tok-human'),
            payload: { implementation_ref: 'REF-B' },
          })
        ).statusCode,
      ).toBe(200);
      expect((await move(app, task.id, 'Ready for testing', 'On-going', 'fixed')).statusCode).toBe(
        200,
      );
      expect(
        (await move(app, task.id, 'Testing', 'Ready for testing')).statusCode,
      ).toBe(200);
      const pass = await passVerdict(app, task.id, { revision: 2, implementation_ref: 'REF-B' });
      expect(pass.statusCode).toBe(200);
      expect((await move(app, task.id, 'For approval', 'Testing', 'ready')).statusCode).toBe(200);
      const approved = await post(
        app,
        `/api/tasks/${task.id}/approvals`,
        { decision: 'approved', verdict_id: pass.json().id },
        'tok-boss',
      );
      expect(approved.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
