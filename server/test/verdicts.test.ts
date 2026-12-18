// Workflow 1:1 T4: verdicts are append-only records bound to the exact pair,
// Testing -> For approval needs a pass verdict, and an approval cites one.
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
    { name: 'ops', project: 'TaskFlow', session: 'ses_ops', role: 'devops-maintainer' },
  ],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-boss': { name: 'boss', kind: 'boss' },
    'tok-qa': { name: 'qa', kind: 'agent' },
    'tok-dev': { name: 'dev', kind: 'agent' },
    'tok-ops': { name: 'ops', kind: 'agent' },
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

async function createTask(app: FastifyInstance, input: Record<string, unknown> = {}) {
  const res = await post(app, '/api/tasks', {
    project: 'TaskFlow',
    phase: 4,
    title: 'T',
    assignee: 'dev',
    implementation_ref: 'REF-A',
    ...input,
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

const verdict = (
  app: FastifyInstance,
  id: number,
  input: Record<string, unknown> = {},
  token = 'tok-qa',
) =>
  post(
    app,
    `/api/tasks/${id}/verdicts`,
    {
      decision: 'pass',
      revision: 1,
      implementation_ref: 'REF-A',
      criteria: [{ criterion: 'tests green', passed: true, evidence: '39/39' }],
      notes: 'verified',
      ...input,
    },
    token,
  );

describe('verdicts', () => {
  it('records an append-only pass verdict bound to the pair', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      await walkToTesting(app, task.id);

      const res = await verdict(app, task.id);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        task_id: task.id,
        revision: 1,
        implementation_ref: 'REF-A',
        implementation_ref_norm: 'REF-A',
        decision: 'pass',
        notes: 'verified',
        actor: 'qa',
        actor_kind: 'agent',
        criteria: [{ criterion: 'tests green', passed: true, evidence: '39/39' }],
      });

      const db = new Database(config.dbPath, { readonly: true });
      const row = db
        .prepare('SELECT * FROM task_verdicts WHERE id = ?')
        .get(res.json().id) as Record<string, unknown>;
      expect(row).toMatchObject({
        task_id: task.id,
        revision: 1,
        implementation_ref: 'REF-A',
        implementation_ref_norm: 'REF-A',
        decision: 'pass',
        notes: 'verified',
        actor: 'qa',
        actor_kind: 'agent',
      });
      expect(JSON.parse(String(row.criteria_json))).toEqual([
        { criterion: 'tests green', passed: true, evidence: '39/39' },
      ]);
      db.close();

      // Append-only: duplicates and direct rewrites are refused.
      const duplicate = await verdict(app, task.id);
      expect(duplicate.statusCode).toBe(409);
      expect(duplicate.json().error.code).toBe('verdict_exists');
      const raw = new Database(config.dbPath);
      expect(() =>
        raw.prepare("UPDATE task_verdicts SET notes = 'changed' WHERE id = ?").run(res.json().id),
      ).toThrow();
      expect(() =>
        raw.prepare('DELETE FROM task_verdicts WHERE id = ?').run(res.json().id),
      ).toThrow();
      raw.close();
    } finally {
      await app.close();
    }
  });

  it('requires a pass verdict for the current pair before Testing -> For approval', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      await walkToTesting(app, task.id);

      const missing = await move(app, task.id, 'For approval', 'Testing', 'ready to sign');
      expect(missing.statusCode).toBe(409);
      expect(missing.json().error.code).toBe('verdict_required');
      expect((await get(app, `/api/tasks/${task.id}`)).json().status).toBe('Testing');

      expect((await verdict(app, task.id)).statusCode).toBe(200);
      const moved = await move(app, task.id, 'For approval', 'Testing', 'ready to sign');
      expect(moved.statusCode).toBe(200);
      expect(moved.json().status).toBe('For approval');
    } finally {
      await app.close();
    }
  });

  it('approval requires and cites the verdict, and refuses another pair verdict', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      await walkToTesting(app, task.id);
      const pass = await verdict(app, task.id);
      expect(pass.statusCode).toBe(200);
      expect((await move(app, task.id, 'For approval', 'Testing', 'ready to sign')).statusCode).toBe(
        200,
      );

      const noVerdict = await post(
        app,
        `/api/tasks/${task.id}/approvals`,
        { decision: 'approved' },
        'tok-boss',
      );
      expect(noVerdict.statusCode).toBe(409);
      expect(noVerdict.json().error.code).toBe('verdict_required');

      const approved = await post(
        app,
        `/api/tasks/${task.id}/approvals`,
        { decision: 'approved', verdict_id: pass.json().id },
        'tok-boss',
      );
      expect(approved.statusCode).toBe(200);
      expect(approved.json()).toMatchObject({
        decision: 'approved',
        verdict_id: pass.json().id,
      });

      // Another revision's verdict does not fit the current pair.
      const other = await createTask(app, { title: 'Old pair', implementation_ref: 'REF-OLD' });
      await walkToTesting(app, other.id);
      const oldPass = await verdict(app, other.id, { implementation_ref: 'REF-OLD' });
      expect(oldPass.statusCode).toBe(200);
      expect(
        (
          await app.inject({
            method: 'PATCH',
            url: `/api/tasks/${other.id}`,
            headers: auth('tok-human'),
            payload: { implementation_ref: 'REF-NEW' },
          })
        ).statusCode,
      ).toBe(200);
      // A valid pass verdict for the new pair gets the task to For approval, so
      // the mismatch is the only refusal left.
      const newPass = await verdict(app, other.id, {
        revision: 2,
        implementation_ref: 'REF-NEW',
      });
      expect(newPass.statusCode).toBe(200);
      expect((await move(app, other.id, 'For approval', 'Testing', 'ready')).statusCode).toBe(200);
      const moved = await post(
        app,
        `/api/tasks/${other.id}/approvals`,
        { decision: 'approved', verdict_id: oldPass.json().id },
        'tok-boss',
      );
      expect(moved.statusCode).toBe(409);
      expect(moved.json().error.code).toBe('verdict_mismatch');
      const db = new Database(config.dbPath, { readonly: true });
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM task_approvals WHERE task_id = ?').get(other.id),
      ).toEqual({ n: 0 });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('refuses a verdict whose decision contradicts its criteria results', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      await walkToTesting(app, task.id);

      const passWithFail = await verdict(app, task.id, {
        decision: 'pass',
        criteria: [
          { criterion: 'a', passed: true, evidence: 'ok' },
          { criterion: 'b', passed: false, evidence: 'broken' },
        ],
      });
      expect(passWithFail.statusCode).toBe(409);
      expect(passWithFail.json().error.code).toBe('verdict_criteria_mismatch');

      const failWithPass = await verdict(app, task.id, {
        decision: 'fail',
        criteria: [
          { criterion: 'a', passed: true, evidence: 'ok' },
          { criterion: 'b', passed: true, evidence: 'ok' },
        ],
      });
      expect(failWithPass.statusCode).toBe(409);
      expect(failWithPass.json().error.code).toBe('verdict_criteria_mismatch');

      const db = new Database(config.dbPath, { readonly: true });
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM task_verdicts WHERE task_id = ?').get(task.id),
      ).toEqual({ n: 0 });
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM task_approvals WHERE task_id = ?').get(task.id),
      ).toEqual({ n: 0 });
      db.close();
      expect((await get(app, `/api/tasks/${task.id}`)).json().status).toBe('Testing');

      // Valid pass (all true) and valid fail (at least one false) still commit.
      const pass = await verdict(app, task.id);
      expect(pass.statusCode).toBe(200);
      expect(pass.json().decision).toBe('pass');

      const second = await createTask(app, { title: 'Mixed verdict' });
      await walkToTesting(app, second.id);
      const fail = await verdict(app, second.id, {
        decision: 'fail',
        criteria: [
          { criterion: 'a', passed: true, evidence: 'ok' },
          { criterion: 'b', passed: false, evidence: 'broken' },
        ],
      });
      expect(fail.statusCode).toBe(200);
      expect(fail.json().decision).toBe('fail');
      expect((await get(app, `/api/tasks/${second.id}`)).json().status).toBe('On-going');
    } finally {
      await app.close();
    }
  });

  it('exposes derived failed_verdicts on the item and work-row payloads without gating transitions', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const created = await post(app, '/api/backlog', {
        project: 'TaskFlow',
        title: 'Visible item',
        type: 'feature',
        acceptance_criteria: 'green',
      });
      expect(created.statusCode).toBe(200);
      const itemId = created.json().id as number;
      const setup = await app.inject({
        method: 'PATCH',
        url: `/api/tasks/${itemId}`,
        headers: auth('tok-human'),
        payload: { phase: 4, assignee: 'dev', implementation_ref: 'REF-A' },
      });
      expect(setup.statusCode).toBe(200);
      let revision = setup.json().revision as number;
      expect(revision).toBe(2);

      const readTask = async () =>
        (await get(app, `/api/tasks/${itemId}`)).json() as Record<string, any>;
      const readItem = async () => {
        const rows = (await get(app, '/api/backlog?project=TaskFlow')).json() as Array<
          Record<string, any>
        >;
        return rows.find((row) => row.id === itemId)!;
      };

      // Zero failed verdicts.
      expect((await readTask()).failed_verdicts).toBe(0);
      expect((await readItem()).failed_verdicts).toBe(0);

      expect((await move(app, itemId, 'On-going', 'To do')).statusCode).toBe(200);
      const enterTesting = async () => {
        expect((await move(app, itemId, 'Ready for testing', 'On-going', 'ready')).statusCode).toBe(
          200,
        );
        expect((await move(app, itemId, 'Testing', 'Ready for testing')).statusCode).toBe(200);
      };
      const fail = async (ref: string, rev: number) => {
        const res = await verdict(app, itemId, {
          decision: 'fail',
          revision: rev,
          implementation_ref: ref,
          criteria: [{ criterion: 'green', passed: false, evidence: 'red' }],
        });
        expect(res.statusCode).toBe(200);
      };

      // One failed verdict.
      await enterTesting();
      await fail('REF-A', revision);
      expect((await readTask()).failed_verdicts).toBe(1);
      expect((await readItem()).failed_verdicts).toBe(1);

      // Several failed verdicts across revisions.
      for (const [index, ref] of ['REF-B', 'REF-C'].entries()) {
        const patched = await app.inject({
          method: 'PATCH',
          url: `/api/tasks/${itemId}`,
          headers: auth('tok-human'),
          payload: { implementation_ref: ref },
        });
        expect(patched.statusCode).toBe(200);
        revision = patched.json().revision as number;
        await enterTesting();
        await fail(ref, revision);
        expect((await readTask()).failed_verdicts).toBe(index + 2);
        expect((await readItem()).failed_verdicts).toBe(index + 2);
      }
      expect((await readTask()).failed_verdicts).toBe(3);
      expect((await readItem()).failed_verdicts).toBe(3);

      // The count never blocks a transition: same item still walks to Done
      // (with a fresh revision after the last rejected pair).
      const refDone = await app.inject({
        method: 'PATCH',
        url: `/api/tasks/${itemId}`,
        headers: auth('tok-human'),
        payload: { implementation_ref: 'REF-D' },
      });
      expect(refDone.statusCode).toBe(200);
      revision = refDone.json().revision as number;
      expect((await move(app, itemId, 'Ready for testing', 'On-going', 'ready')).statusCode).toBe(
        200,
      );
      expect((await move(app, itemId, 'Testing', 'Ready for testing')).statusCode).toBe(200);
      const pass = await verdict(app, itemId, {
        decision: 'pass',
        revision,
        implementation_ref: 'REF-D',
        criteria: [{ criterion: 'green', passed: true, evidence: 'green' }],
      });
      expect(pass.statusCode).toBe(200);
      expect((await move(app, itemId, 'For approval', 'Testing', 'ready')).statusCode).toBe(200);
      const approved = await post(
        app,
        `/api/tasks/${itemId}/approvals`,
        { decision: 'approved', verdict_id: pass.json().id },
        'tok-boss',
      );
      expect(approved.statusCode).toBe(200);
      expect((await move(app, itemId, 'Done', 'For approval')).statusCode).toBe(200);
      expect(await readTask()).toMatchObject({ status: 'Done', failed_verdicts: 3 });
      expect((await readItem()).failed_verdicts).toBe(3);
    } finally {
      await app.close();
    }
  });

  it('refuses a wrong actor posting a verdict and appends nothing', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      await walkToTesting(app, task.id);

      // D47: verdict recording rides the `update` capability (QA keeps it;
      // approval is the approve-gated human/Boss decision). A caller without
      // update - devops-maintainer - is refused and appends nothing.
      const refused = await verdict(app, task.id, {}, 'tok-ops');
      expect(refused.statusCode).toBe(403);
      expect(refused.json().error).toMatchObject({
        code: 'missing_capability',
        details: { capability: 'update' },
      });
      const db = new Database(config.dbPath, { readonly: true });
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM task_verdicts WHERE task_id = ?').get(task.id),
      ).toEqual({ n: 0 });
      db.close();
      expect((await get(app, `/api/tasks/${task.id}`)).json().status).toBe('Testing');
    } finally {
      await app.close();
    }
  });
});
