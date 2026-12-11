// Two genuinely independent better-sqlite3 connections: concurrent consumers,
// consume-vs-revoke, and a revision bump racing consumption. Also the
// approval-first atomicity rollback (no orphan approval, authorisation live).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/infrastructure/config/index.js';
import { openDatabase } from '../src/infrastructure/database/client.js';
import { ApprovalRepository } from '../src/modules/approvals/infrastructure/approval-repository.js';
import { ApprovalService } from '../src/modules/approvals/application/approval-service.js';
import type { ApprovalStore } from '../src/modules/approvals/application/ports.js';
import type { Caller } from '../src/modules/tasks/application/caller.js';
import { fakeOpenCode } from './chat-fakes.js';
import { makeConfig, registerProject, tempDir } from './helpers.js';

const REGISTRY = {
  serverUrl: 'http://localhost:4096',
  boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
  agents: [{ name: 'qa', project: 'TaskFlow', session: 'ses_qa', role: 'qa-reviewer' }],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-boss': { name: 'boss', kind: 'boss' },
    'tok-qa': { name: 'qa', kind: 'agent' },
  },
};

const HUMAN: Caller = { name: 'human', kind: 'human', role: 'human', projects: null };
const BOSS: Caller = { name: 'boss', kind: 'boss', role: 'boss', projects: null };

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

async function fixture(app: FastifyInstance): Promise<{ taskId: number; authId: number }> {
  const task = await app.inject({
    method: 'POST',
    url: '/api/tasks',
    headers: auth('tok-human'),
    payload: { project: 'TaskFlow', phase: 0, title: 'race' },
  });
  expect(task.statusCode).toBe(200);
  const taskId = task.json().id as number;
  const created = await app.inject({
    method: 'POST',
    url: `/api/tasks/${taskId}/approvals/bypass-authorizations`,
    headers: auth('tok-human'),
    payload: { authorized_boss: 'boss', reason: 'emergency', ttl_hours: 1 },
  });
  expect(created.statusCode).toBe(200);
  return { taskId, authId: created.json().id as number };
}

function proxy(inner: ApprovalStore, overrides: Record<string, unknown>): ApprovalStore {
  return new Proxy(inner, {
    get(target, property, receiver) {
      if (typeof property === 'string' && Object.hasOwn(overrides, property)) {
        return overrides[property];
      }
      const value = Reflect.get(target, property, receiver) as unknown;
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  }) as ApprovalStore;
}

describe('approval concurrency (two independent connections)', () => {
  it('two consumers: one approval, one consumed row, the loser refused by kind', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const { taskId, authId } = await fixture(app);
      const first = openDatabase(config.dbPath);
      const second = openDatabase(config.dbPath);
      const serviceFirst = new ApprovalService({
        store: new ApprovalRepository(first.sqlite),
        isBoss: (name) => name === 'boss',
      });
      const serviceSecond = new ApprovalService({
        store: new ApprovalRepository(second.sqlite),
        isBoss: (name) => name === 'boss',
      });

      const approval = await serviceFirst.consume(BOSS, taskId, authId);
      expect(approval.decision).toBe('bypass');

      // The second connection's pre-read must observe the committed consume.
      let observedConsumed = false;
      const secondStore = new ApprovalRepository(second.sqlite);
      const recordingStore = proxy(secondStore as unknown as ApprovalStore, {
        findAuthorization: (id: number) => {
          const row = secondStore.findAuthorization(id);
          observedConsumed = row?.terminalKind === 'consumed';
          return row;
        },
      });
      const losingService = new ApprovalService({
        store: recordingStore,
        isBoss: (name) => name === 'boss',
      });
      await expect(losingService.consume(BOSS, taskId, authId)).rejects.toMatchObject({
        statusCode: 409,
        code: 'bypass_consumed',
      });
      expect(observedConsumed).toBe(true);

      const db = new Database(config.dbPath, { readonly: true });
      expect(
        db.prepare("SELECT COUNT(*) AS n FROM task_approvals WHERE task_id = ? AND decision = 'bypass'").get(taskId),
      ).toEqual({ n: 1 });
      expect(db.prepare('SELECT terminal_kind FROM task_bypass_authorizations WHERE id = ?').get(authId)).toEqual({
        terminal_kind: 'consumed',
      });
      db.close();
      first.sqlite.close();
      second.sqlite.close();
    } finally {
      await app.close();
    }
  });

  it('consume vs revoke: the winner decides, the loser is refused by kind, no partial state', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();

      // Consume wins.
      const consumed = await fixture(app);
      const a = openDatabase(config.dbPath);
      const b = openDatabase(config.dbPath);
      const serviceA = new ApprovalService({
        store: new ApprovalRepository(a.sqlite),
        isBoss: (name) => name === 'boss',
      });
      const serviceB = new ApprovalService({
        store: new ApprovalRepository(b.sqlite),
        isBoss: (name) => name === 'boss',
      });
      await serviceA.consume(BOSS, consumed.taskId, consumed.authId);
      await expect(serviceB.revoke(HUMAN, consumed.taskId, consumed.authId)).rejects.toMatchObject({
        statusCode: 409,
        code: 'bypass_consumed',
      });
      let db = new Database(config.dbPath, { readonly: true });
      expect(db.prepare('SELECT terminal_kind FROM task_bypass_authorizations WHERE id = ?').get(consumed.authId)).toEqual({
        terminal_kind: 'consumed',
      });
      expect(
        db.prepare("SELECT COUNT(*) AS n FROM task_approvals WHERE task_id = ? AND decision = 'bypass'").get(consumed.taskId),
      ).toEqual({ n: 1 });
      db.close();
      a.sqlite.close();
      b.sqlite.close();

      // Revoke wins.
      const revoked = await fixture(app);
      const c = openDatabase(config.dbPath);
      const d = openDatabase(config.dbPath);
      const serviceC = new ApprovalService({
        store: new ApprovalRepository(c.sqlite),
        isBoss: (name) => name === 'boss',
      });
      const serviceD = new ApprovalService({
        store: new ApprovalRepository(d.sqlite),
        isBoss: (name) => name === 'boss',
      });
      await serviceC.revoke(HUMAN, revoked.taskId, revoked.authId);
      await expect(serviceD.consume(BOSS, revoked.taskId, revoked.authId)).rejects.toMatchObject({
        statusCode: 409,
        code: 'bypass_revoked',
      });
      db = new Database(config.dbPath, { readonly: true });
      expect(db.prepare('SELECT terminal_kind, revoked_by FROM task_bypass_authorizations WHERE id = ?').get(revoked.authId)).toEqual({
        terminal_kind: 'revoked',
        revoked_by: 'human',
      });
      expect(
        db.prepare("SELECT COUNT(*) AS n FROM task_approvals WHERE task_id = ?").get(revoked.taskId),
      ).toEqual({ n: 0 });
      db.close();
      c.sqlite.close();
      d.sqlite.close();
    } finally {
      await app.close();
    }
  });

  it('a revision bump between read and write refuses the stale consume (no silent new-pair approval)', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const { taskId, authId } = await fixture(app);
      const writer = openDatabase(config.dbPath);
      const bumper = new Database(config.dbPath);

      let interleaved = false;
      const realStore = new ApprovalRepository(writer.sqlite);
      const store = proxy(realStore as unknown as ApprovalStore, {
        transaction: (fn: () => unknown) => {
          if (!interleaved) {
            interleaved = true;
            // Bump the task revision on the second connection before the write.
            // A real matrix change is required by T18 (no spurious bump).
            bumper
              .prepare(
                "UPDATE tasks SET title = title || ' bumped', revision = revision + 1, implementation_ref_norm = coalesce(implementation_ref, '') WHERE id = ?",
              )
              .run(taskId);
          }
          return realStore.transaction(fn);
        },
      });
      const service = new ApprovalService({ store, isBoss: (name) => name === 'boss' });
      await expect(service.consume(BOSS, taskId, authId)).rejects.toMatchObject({
        statusCode: 409,
        code: 'bypass_stale',
      });
      expect(interleaved).toBe(true);

      const db = new Database(config.dbPath, { readonly: true });
      expect(db.prepare('SELECT revision FROM tasks WHERE id = ?').get(taskId)).toEqual({ revision: 2 });
      expect(db.prepare('SELECT COUNT(*) AS n FROM task_approvals WHERE task_id = ?').get(taskId)).toEqual({ n: 0 });
      expect(db.prepare('SELECT terminal_kind FROM task_bypass_authorizations WHERE id = ?').get(authId)).toEqual({
        terminal_kind: null,
      });
      db.close();
      bumper.close();
      writer.sqlite.close();
    } finally {
      await app.close();
    }
  });

  it('rolls back the approval when the consume update changes zero rows', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const { taskId, authId } = await fixture(app);
      const handle = openDatabase(config.dbPath);
      const realStore = new ApprovalRepository(handle.sqlite);
      // Insert succeeds, then the conditional consume is forced to affect no row.
      const store = proxy(realStore as unknown as ApprovalStore, {
        consumeAuthorization: () => 0,
      });
      const service = new ApprovalService({ store, isBoss: (name) => name === 'boss' });
      await expect(service.consume(BOSS, taskId, authId)).rejects.toMatchObject({ statusCode: 409 });

      const db = new Database(config.dbPath, { readonly: true });
      expect(db.prepare('SELECT COUNT(*) AS n FROM task_approvals WHERE task_id = ?').get(taskId)).toEqual({ n: 0 });
      expect(db.prepare('SELECT terminal_kind, consumed_approval_id FROM task_bypass_authorizations WHERE id = ?').get(authId)).toEqual({
        terminal_kind: null,
        consumed_approval_id: null,
      });
      db.close();
      handle.sqlite.close();
    } finally {
      await app.close();
    }
  });

  it('maps the whole SQLITE_BUSY_ family to 503 database_busy', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const task = await app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: auth('tok-human'),
        payload: { project: 'TaskFlow', phase: 0, title: 'busy' },
      });
      expect(task.statusCode).toBe(200);
      const taskId = task.json().id as number;
      for (const code of ['SQLITE_BUSY_RECOVERY', 'SQLITE_BUSY_TIMEOUT', 'SQLITE_BUSY_SNAPSHOT']) {
        const handle = openDatabase(config.dbPath);
        const realStore = new ApprovalRepository(handle.sqlite);
        const store = proxy(realStore as unknown as ApprovalStore, {
          latestForPair: () => {
            const error = new Error('database is busy');
            (error as { code?: string }).code = code;
            throw error;
          },
        });
        const service = new ApprovalService({ store, isBoss: (name) => name === 'boss' });
        await expect(
          service.createAuthorization(HUMAN, taskId, { authorizedBoss: 'boss', reason: 'x' }),
        ).rejects.toMatchObject({ statusCode: 503, code: 'database_busy' });
        handle.sqlite.close();
      }
    } finally {
      await app.close();
    }
  });

  it('rolls back when the approval insert fails', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const { taskId, authId } = await fixture(app);
      const handle = openDatabase(config.dbPath);
      const realStore = new ApprovalRepository(handle.sqlite);
      const store = proxy(realStore as unknown as ApprovalStore, {
        insertApproval: () => {
          throw new Error('forced approval insert failure');
        },
      });
      const service = new ApprovalService({ store, isBoss: (name) => name === 'boss' });
      await expect(service.consume(BOSS, taskId, authId)).rejects.toThrow('forced approval insert failure');

      const db = new Database(config.dbPath, { readonly: true });
      expect(db.prepare('SELECT COUNT(*) AS n FROM task_approvals WHERE task_id = ?').get(taskId)).toEqual({ n: 0 });
      expect(db.prepare('SELECT terminal_kind FROM task_bypass_authorizations WHERE id = ?').get(authId)).toEqual({
        terminal_kind: null,
      });
      db.close();
      handle.sqlite.close();
    } finally {
      await app.close();
    }
  });
});
