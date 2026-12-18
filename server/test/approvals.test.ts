// Revision-bound approvals + Boss bypass (0015): decision lifecycle, the Done
// gate, pair-specific settlement, creation eligibility, consumption order and
// every persisted refusal. Real SQLite.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/infrastructure/config/index.js';
import { ApprovalRepository } from '../src/modules/approvals/infrastructure/approval-repository.js';
import { ApprovalService } from '../src/modules/approvals/application/approval-service.js';
import { fakeOpenCode } from './chat-fakes.js';
import { issuePassVerdict, makeConfig, registerProject, tempDir } from './helpers.js';

const REGISTRY = {
  serverUrl: 'http://localhost:4096',
  boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
  agents: [
    { name: 'qa', project: 'TaskFlow', session: 'ses_qa', role: 'qa-reviewer' },
    { name: 'dev', project: 'TaskFlow', session: 'ses_dev', role: 'developer' },
    { name: 'sm', project: 'TaskFlow', session: 'ses_sm', role: 'scrum-master' },
    { name: 'outsider', project: 'Other', session: 'ses_out', role: 'developer' },
  ],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-boss': { name: 'boss', kind: 'boss' },
    'tok-qa': { name: 'qa', kind: 'agent' },
    'tok-dev': { name: 'dev', kind: 'agent' },
    'tok-sm': { name: 'sm', kind: 'agent' },
    'tok-outsider': { name: 'outsider', kind: 'agent' },
  },
};

async function setupApp(): Promise<{ app: FastifyInstance; config: AppConfig }> {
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

const post = (app: FastifyInstance, url: string, payload: unknown, token = 'tok-human') =>
  app.inject({ method: 'POST', url, headers: auth(token), payload });

const patch = (app: FastifyInstance, url: string, payload: unknown, token = 'tok-human') =>
  app.inject({ method: 'PATCH', url, headers: auth(token), payload });

const get = (app: FastifyInstance, url: string, token = 'tok-human') =>
  app.inject({ method: 'GET', url, headers: auth(token) });

async function createTask(
  app: FastifyInstance,
  input: {
    title?: string;
    project?: string;
    assignee?: string;
    implementationRef?: string;
    token?: string;
  } = {},
): Promise<Record<string, any>> {
  const res = await post(
    app,
    '/api/tasks',
    {
      project: input.project ?? 'TaskFlow',
      phase: 0,
      title: input.title ?? 'Task',
      ...(input.assignee === undefined ? {} : { assignee: input.assignee }),
      ...(input.implementationRef === undefined ? {} : { implementation_ref: input.implementationRef }),
    },
    input.token ?? 'tok-human',
  );
  expect(res.statusCode).toBe(200);
  return res.json();
}

const decide = async (app: FastifyInstance, id: number, decision: string, token = 'tok-boss') => {
  if (decision !== 'approved') {
    return post(app, `/api/tasks/${id}/approvals`, { decision }, token);
  }
  const verdictId = await issuePassVerdict(app, id);
  return post(app, `/api/tasks/${id}/approvals`, { decision, verdict_id: verdictId }, token);
};

const moveToDone = (app: FastifyInstance, id: number, expected = 'To do', token = 'tok-human') =>
  post(app, `/api/tasks/${id}/move`, { to_status: 'Done', expected_status: expected }, token);

const createAuth = (app: FastifyInstance, id: number, body: Record<string, unknown> = {}, token = 'tok-human') =>
  post(
    app,
    `/api/tasks/${id}/approvals/bypass-authorizations`,
    { authorized_boss: 'boss', reason: 'emergency', ttl_hours: 1, ...body },
    token,
  );

const consume = (app: FastifyInstance, id: number, authId: number, token = 'tok-boss') =>
  post(app, `/api/tasks/${id}/approvals`, { decision: 'bypass', bypass_authorization_id: authId }, token);

const revoke = (app: FastifyInstance, id: number, authId: number, token = 'tok-human') =>
  post(app, `/api/tasks/${id}/approvals/bypass-authorizations/${authId}/revoke`, {}, token);

const approvalsOf = async (app: FastifyInstance, id: number, token = 'tok-human') =>
  (await get(app, `/api/tasks/${id}/approvals`, token)).json() as Record<string, any>;

function rows(config: AppConfig): Database.Database {
  return new Database(config.dbPath, { readonly: true });
}

function direct(config: AppConfig): Database.Database {
  return new Database(config.dbPath);
}

describe('approval decisions', () => {
  it('records a decision bound to the exact pair; the gate accepts it', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app, { implementationRef: 'REF-A' });
      const decision = await decide(app, task.id, 'approved');
      expect(decision.statusCode).toBe(200);
      expect(decision.json()).toMatchObject({
        task_id: task.id,
        revision: 1,
        implementation_ref: 'REF-A',
        implementation_ref_norm: 'REF-A',
        decision: 'approved',
        actor: 'boss',
        actor_kind: 'boss',
      });

      const list = await approvalsOf(app, task.id);
      expect(list).toMatchObject({
        revision: 1,
        implementation_ref_norm: 'REF-A',
        latest_for_pair: { decision: 'approved' },
      });
      const taskList = (await get(app, '/api/tasks?project=TaskFlow')).json() as Array<Record<string, any>>;
      expect(taskList.find((row) => row.id === task.id)?.approval).toEqual({
        revision: 1,
        implementation_ref_norm: 'REF-A',
        decision: 'approved',
        bypass_kind: null,
      });

      const done = await moveToDone(app, task.id);
      expect(done.statusCode).toBe(200);
      expect(done.json().status).toBe('Done');
      const db = rows(config);
      expect(db.prepare('SELECT status FROM tasks WHERE id = ?').get(task.id)).toEqual({ status: 'Done' });
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM task_approvals WHERE task_id = ?').get(task.id),
      ).toEqual({ n: 1 });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('refuses a redundant approved decision without writing a second row', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      expect((await decide(app, task.id, 'approved')).statusCode).toBe(200);
      const again = await decide(app, task.id, 'approved');
      expect(again.statusCode).toBe(409);
      expect(again.json().error.code).toBe('approval_exists');
      const db = rows(config);
      expect(db.prepare('SELECT COUNT(*) AS n FROM task_approvals WHERE task_id = ?').get(task.id)).toEqual({ n: 1 });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('a revision bump invalidates the pair; a rejected pair cannot be approved on the same revision', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      expect((await decide(app, task.id, 'approved')).statusCode).toBe(200);

      const bumped = await patch(app, `/api/tasks/${task.id}`, { title: 'renamed' });
      expect(bumped.statusCode).toBe(200);
      expect(bumped.json().revision).toBe(2);
      expect(bumped.json().approval.decision).toBeNull();

      const stale = await moveToDone(app, task.id);
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error.code).toBe('approval_stale');
      const db = rows(config);
      expect(db.prepare('SELECT status, revision FROM tasks WHERE id = ?').get(task.id)).toEqual({
        status: 'To do',
        revision: 2,
      });
      db.close();

      // Rejection for the current pair: the gate names it, the pair stays open.
      expect((await decide(app, task.id, 'rejected')).statusCode).toBe(200);
      const rejected = await moveToDone(app, task.id);
      expect(rejected.statusCode).toBe(409);
      expect(rejected.json().error.code).toBe('approval_rejected');

      // A rejected pair can never be approved; rework makes a new revision.
      const samePair = await decide(app, task.id, 'approved');
      expect(samePair.statusCode).toBe(409);
      expect(samePair.json().error.code).toBe('approval_rejected');
      expect((await patch(app, `/api/tasks/${task.id}`, { title: 'reworked' })).statusCode).toBe(200);
      expect((await decide(app, task.id, 'approved')).statusCode).toBe(200);
      expect((await moveToDone(app, task.id)).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('refuses approval of a rejected pair until the artifact makes a new revision', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      expect((await decide(app, task.id, 'rejected')).statusCode).toBe(200);
      const verdict = await post(
        app,
        `/api/tasks/${task.id}/verdicts`,
        {
          decision: 'pass',
          revision: 1,
          implementation_ref: null,
          criteria: [{ criterion: 'c', passed: true, evidence: 'e' }],
          notes: 'ok',
        },
        'tok-qa',
      );
      expect(verdict.statusCode).toBe(200);

      const blocked = await post(
        app,
        `/api/tasks/${task.id}/approvals`,
        { decision: 'approved', verdict_id: verdict.json().id },
        'tok-boss',
      );
      expect(blocked.statusCode).toBe(409);
      expect(blocked.json().error.code).toBe('approval_rejected');

      await patch(app, `/api/tasks/${task.id}`, { title: 'reworked' });
      const fresh = await post(
        app,
        `/api/tasks/${task.id}/verdicts`,
        {
          decision: 'pass',
          revision: 2,
          implementation_ref: null,
          criteria: [{ criterion: 'c', passed: true, evidence: 'e' }],
          notes: 'ok',
        },
        'tok-qa',
      );
      expect(fresh.statusCode).toBe(200);
      expect(
        (
          await post(
            app,
            `/api/tasks/${task.id}/approvals`,
            { decision: 'approved', verdict_id: fresh.json().id },
            'tok-boss',
          )
        ).statusCode,
      ).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('refuses self-approval for the creator or the assignee', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      // The human created this task, so the human cannot approve it.
      const byHuman = await createTask(app, { token: 'tok-human' });
      const self = await decide(app, byHuman.id, 'approved', 'tok-human');
      expect(self.statusCode).toBe(409);
      expect(self.json().error.code).toBe('self_approval');

      // D47: qa-reviewer lost approve entirely - the capability gate refuses
      // before anything else is checked.
      const qaRefused = await decide(app, byHuman.id, 'approved', 'tok-qa');
      expect(qaRefused.statusCode).toBe(403);
      expect(qaRefused.json().error.code).toBe('missing_capability');

      // The boss created this task and is assigned, so boss is self.
      const byBoss = await createTask(app, { token: 'tok-boss', assignee: 'boss' });
      const assigneeSelf = await decide(app, byBoss.id, 'approved', 'tok-boss');
      expect(assigneeSelf.statusCode).toBe(409);
      expect(assigneeSelf.json().error.code).toBe('self_approval');
      // A non-self approver succeeds.
      expect((await decide(app, byBoss.id, 'approved', 'tok-human')).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('requires approve and project membership', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      // D47: qa-reviewer lost approve; the capability gate refuses first, so
      // every agent without `approve` is refused the same way.
      for (const token of ['tok-dev', 'tok-sm', 'tok-qa']) {
        const res = await decide(app, task.id, 'approved', token);
        expect(res.statusCode).toBe(403);
        expect(res.json().error.code).toBe('missing_capability');
      }
    } finally {
      await app.close();
    }
  });

  it('latest_for_pair, not latest_overall, decides the gate', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      expect((await decide(app, task.id, 'approved')).statusCode).toBe(200); // rev 1 approval
      await patch(app, `/api/tasks/${task.id}`, { title: 'rev2' });
      expect((await decide(app, task.id, 'rejected')).statusCode).toBe(200); // rev 2 rejection

      const list = await approvalsOf(app, task.id);
      expect(list.latest_for_pair.decision).toBe('rejected');
      expect(list.latest_overall.decision).toBe('rejected');
      expect(list.approvals).toHaveLength(2);

      const refused = await moveToDone(app, task.id);
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.code).toBe('approval_rejected');

      // The older revision's approval must not satisfy the new pair.
      const db = rows(config);
      expect(db.prepare("SELECT decision, revision FROM task_approvals ORDER BY id").all()).toEqual([
        { decision: 'approved', revision: 1 },
        { decision: 'rejected', revision: 2 },
      ]);
      db.close();
      const samePair = await decide(app, task.id, 'approved');
      expect(samePair.statusCode).toBe(409);
      expect(samePair.json().error.code).toBe('approval_rejected');
      expect((await patch(app, `/api/tasks/${task.id}`, { title: 'rev3' })).statusCode).toBe(200);
      expect((await decide(app, task.id, 'approved')).statusCode).toBe(200);
      expect((await moveToDone(app, task.id)).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('protects approval history (T4 update, T12 delete)', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      const decision = (await decide(app, task.id, 'approved')).json();
      const raw = direct(config);
      expect(() => raw.prepare('UPDATE task_approvals SET body = ? WHERE id = ?').run('x', decision.id)).toThrow();
      expect(() => raw.prepare('DELETE FROM task_approvals WHERE id = ?').run(decision.id)).toThrow();
      raw.close();
    } finally {
      await app.close();
    }
  });
});

describe('bypass authorizations', () => {
  it('human creates, agent refused, invalid boss and binding mismatches refused', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app, { implementationRef: 'REF-A' });

      const agent = await createAuth(app, task.id, {}, 'tok-qa');
      expect(agent.statusCode).toBe(403);
      expect(agent.json().error.code).toBe('human_only');

      const invalidBoss = await createAuth(app, task.id, { authorized_boss: 'nobody' });
      expect(invalidBoss.statusCode).toBe(400);
      expect(invalidBoss.json().error.code).toBe('invalid_boss');

      const revision = await createAuth(app, task.id, { revision: 2 });
      expect(revision.statusCode).toBe(409);
      expect(revision.json().error.code).toBe('revision_conflict');

      const ref = await createAuth(app, task.id, { implementation_ref: 'REF-B' });
      expect(ref.statusCode).toBe(409);
      expect(ref.json().error.code).toBe('bypass_stale');

      const emptyRef = await createAuth(app, task.id, { implementation_ref: '   ' });
      expect(emptyRef.statusCode).toBe(400);
      expect(emptyRef.json().error.code).toBe('validation_error');

      const live = await createAuth(app, task.id);
      expect(live.statusCode).toBe(200);
      expect(live.json()).toMatchObject({
        task_id: task.id,
        revision: 1,
        implementation_ref_norm: 'REF-A',
        authorized_boss: 'boss',
        authorized_by: 'human',
        state: 'live',
      });
      const db = rows(config);
      expect(
        db.prepare('SELECT terminal_kind, consumed_approval_id, revoked_by FROM task_bypass_authorizations WHERE id = ?').get(live.json().id),
      ).toEqual({ terminal_kind: null, consumed_approval_id: null, revoked_by: null });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('boss consumes once; identities and the bypass approval are persisted', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      const authRow = (await createAuth(app, task.id)).json();

      const humanConsume = await consume(app, task.id, authRow.id, 'tok-human');
      expect(humanConsume.statusCode).toBe(403);
      expect(humanConsume.json().error.code).toBe('boss_only');

      const consumed = await consume(app, task.id, authRow.id);
      expect(consumed.statusCode).toBe(200);
      expect(consumed.json()).toMatchObject({
        decision: 'bypass',
        bypass_kind: 'missing',
        human_authorizer: 'human',
        boss_actor: 'boss',
        actor: 'boss',
        actor_kind: 'boss',
        revision: 1,
        implementation_ref_norm: '',
      });
      const second = await consume(app, task.id, authRow.id);
      expect(second.statusCode).toBe(409);
      expect(second.json().error.code).toBe('bypass_consumed');

      const db = rows(config);
      expect(
        db.prepare('SELECT terminal_kind, consumed_approval_id FROM task_bypass_authorizations WHERE id = ?').get(authRow.id),
      ).toEqual({ terminal_kind: 'consumed', consumed_approval_id: consumed.json().id });
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM task_approvals WHERE task_id = ? AND decision = ?').get(task.id, 'bypass'),
      ).toEqual({ n: 1 });
      db.close();

      expect((await moveToDone(app, task.id)).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('refuses an expired authorisation and supersedes an expired predecessor', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      const raw = direct(config);
      const authorizedAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
      const expiresAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const expiredId = Number(
        raw
          .prepare(
            `INSERT INTO task_bypass_authorizations
              (task_id, revision, implementation_ref, implementation_ref_norm, authorized_boss, reason,
               authorized_by, authorized_at, expires_at)
             VALUES (?, 1, NULL, '', 'boss', 'r', 'human', ?, ?)`,
          )
          .run(task.id, authorizedAt, expiresAt).lastInsertRowid,
      );
      raw.close();

      const expiredConsume = await consume(app, task.id, expiredId);
      expect(expiredConsume.statusCode).toBe(409);
      expect(expiredConsume.json().error.code).toBe('bypass_expired');

      // A new authorisation supersedes the expired live row (T7) then creates.
      const recreated = await createAuth(app, task.id);
      expect(recreated.statusCode).toBe(200);
      const db = rows(config);
      expect(
        db.prepare('SELECT terminal_kind FROM task_bypass_authorizations WHERE id = ?').get(expiredId),
      ).toEqual({ terminal_kind: 'superseded' });
      db.close();
      const supersededConsume = await consume(app, task.id, expiredId);
      expect(supersededConsume.statusCode).toBe(409);
      expect(supersededConsume.json().error.code).toBe('bypass_superseded');
    } finally {
      await app.close();
    }
  });

  it('refuses a revoked authorisation and allows a replacement', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      const authRow = (await createAuth(app, task.id)).json();
      const revoked = await revoke(app, task.id, authRow.id);
      expect(revoked.statusCode).toBe(200);
      expect(revoked.json().state).toBe('revoked');

      const consumeRevoked = await consume(app, task.id, authRow.id);
      expect(consumeRevoked.statusCode).toBe(409);
      expect(consumeRevoked.json().error.code).toBe('bypass_revoked');

      const replacement = await createAuth(app, task.id);
      expect(replacement.statusCode).toBe(200);
      const db = rows(config);
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM task_bypass_authorizations WHERE task_id = ?').get(task.id),
      ).toEqual({ n: 2 });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('applies the creation eligibility table: settled, live and consumed+rejection', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      // Settled pair (approved) -> approval_exists.
      const settledTask = await createTask(app);
      expect((await decide(app, settledTask.id, 'approved')).statusCode).toBe(200);
      const settled = await createAuth(app, settledTask.id);
      expect(settled.statusCode).toBe(409);
      expect(settled.json().error.code).toBe('approval_exists');

      // Live predecessor -> bypass_authorization_exists.
      const liveTask = await createTask(app);
      expect((await createAuth(app, liveTask.id)).statusCode).toBe(200);
      const live = await createAuth(app, liveTask.id);
      expect(live.statusCode).toBe(409);
      expect(live.json().error.code).toBe('bypass_authorization_exists');

      // Consumed + later rejection -> the pair is unsettled and re-authorisable.
      const consumedTask = await createTask(app);
      const consumedAuth = (await createAuth(app, consumedTask.id)).json();
      expect((await consume(app, consumedTask.id, consumedAuth.id)).statusCode).toBe(200);
      const redundant = await createAuth(app, consumedTask.id);
      expect(redundant.statusCode).toBe(409);
      expect(redundant.json().error.code).toBe('approval_exists');
      const rejection = await decide(app, consumedTask.id, 'rejected');
      expect(rejection.statusCode).toBe(200);
      expect((await createAuth(app, consumedTask.id)).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('refuses a stale pair on consume after a revision bump', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      const authRow = (await createAuth(app, task.id)).json();
      await patch(app, `/api/tasks/${task.id}`, { title: 'rev2' });

      const stale = await consume(app, task.id, authRow.id);
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error.code).toBe('bypass_stale');
      const db = rows(config);
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM task_approvals WHERE task_id = ? AND decision = ?').get(task.id, 'bypass'),
      ).toEqual({ n: 0 });
      expect(
        db.prepare('SELECT terminal_kind FROM task_bypass_authorizations WHERE id = ?').get(authRow.id),
      ).toEqual({ terminal_kind: null });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('lets only a boss consume its own named authorisation', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      const authRow = (await createAuth(app, task.id, { authorized_boss: 'boss' })).json();
      const crossTask = await createTask(app);

      // The peer-auth file only allows one boss principal, so the wrong-actor
      // path is exercised on the service with a fabricated boss identity.
      const raw = new Database(config.dbPath);
      const service = new ApprovalService({
        store: new ApprovalRepository(raw),
        isBoss: (name) => name === 'boss',
      });
      const otherBoss = { name: 'other-boss', kind: 'boss' as const, role: 'boss', projects: null };
      await expect(service.consume(otherBoss, task.id, authRow.id)).rejects.toMatchObject({
        statusCode: 403,
        code: 'bypass_wrong_actor',
      });
      const realBoss = { name: 'boss', kind: 'boss' as const, role: 'boss', projects: null };
      await expect(service.consume(realBoss, crossTask.id, authRow.id)).rejects.toMatchObject({
        statusCode: 403,
        code: 'bypass_unauthorized',
      });
      raw.close();
    } finally {
      await app.close();
    }
  });

  it('refuses deleting a task that carries approval or authorization audit', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const approved = await createTask(app);
      expect((await decide(app, approved.id, 'approved')).statusCode).toBe(200);
      const withApproval = await app.inject({
        method: 'DELETE',
        url: `/api/tasks/${approved.id}`,
        headers: auth('tok-human'),
      });
      expect(withApproval.statusCode).toBe(409);
      expect(withApproval.json().error.code).toBe('task_has_approval_audit');

      const authorized = await createTask(app);
      expect((await createAuth(app, authorized.id)).statusCode).toBe(200);
      const withAuth = await app.inject({
        method: 'DELETE',
        url: `/api/tasks/${authorized.id}`,
        headers: auth('tok-human'),
      });
      expect(withAuth.statusCode).toBe(409);
      expect(withAuth.json().error.code).toBe('task_has_approval_audit');
    } finally {
      await app.close();
    }
  });

  it('protects authorisation history (T13 delete)', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await createTask(app);
      const authRow = (await createAuth(app, task.id)).json();
      const raw = direct(config);
      expect(() => raw.prepare('DELETE FROM task_bypass_authorizations WHERE id = ?').run(authRow.id)).toThrow();
      raw.close();
    } finally {
      await app.close();
    }
  });
});
