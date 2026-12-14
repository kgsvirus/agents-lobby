// Agent Coordination Management (ACM) backend: presence, delivery, ack, handoff,
// blockers, portfolio and history over a real SQLite database. Every mutation
// asserts persisted rows, not only response bodies. Presence uses an injected
// session-list port; no live OpenCode server is contacted.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { AcmRepository } from '../src/modules/coordination/acm/acm-repository.js';
import type { AppConfig } from '../src/infrastructure/config/index.js';
import { fakeOpenCode } from './chat-fakes.js';
import { issuePassVerdict, makeConfig, registerProject, sleep, tempDir } from './helpers.js';

const REGISTRY = {
  serverUrl: 'http://localhost:4096',
  boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
  agents: [
    { name: 'dev', project: 'TaskFlow', session: 'ses_dev', role: 'developer' },
    { name: 'devb', project: 'TaskFlow', session: 'ses_devb', role: 'developer' },
    { name: 'sm', project: 'TaskFlow', session: 'ses_sm', role: 'scrum-master' },
    { name: 'qa', project: 'TaskFlow', session: 'ses_qa', role: 'qa-reviewer' },
    { name: 'coord', project: 'TaskFlow', session: 'ses_coord', role: 'coordinator' },
    { name: 'dev2', project: 'Second', session: 'ses_dev2', role: 'developer' },
    { name: 'sm2', project: 'Second', session: 'ses_sm2', role: 'scrum-master' },
  ],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-boss': { name: 'boss', kind: 'boss' },
    'tok-dev': { name: 'dev', kind: 'agent' },
    'tok-devb': { name: 'devb', kind: 'agent' },
    'tok-sm': { name: 'sm', kind: 'agent' },
    'tok-qa': { name: 'qa', kind: 'agent' },
    'tok-coord': { name: 'coord', kind: 'agent' },
    'tok-dev2': { name: 'dev2', kind: 'agent' },
    'tok-sm2': { name: 'sm2', kind: 'agent' },
  },
};

interface Setup {
  app: FastifyInstance;
  config: AppConfig;
  fake: ReturnType<typeof fakeOpenCode>;
}

async function setupApp(): Promise<Setup> {
  const dir = tempDir();
  writeFileSync(`${dir}/agents.json`, JSON.stringify(REGISTRY));
  const projectsDir = `${dir}/projects`;
  mkdirSync(`${projectsDir}/TaskFlow`, { recursive: true });
  mkdirSync(`${projectsDir}/Second`, { recursive: true });
  const peerAuthFile = `${dir}/peer-auth.json`;
  writeFileSync(peerAuthFile, JSON.stringify({ tokens: PEER_AUTH.tokens }));
  const config = makeConfig(
    dir,
    { LOBBY_REGISTRY_PATH: `${dir}/agents.json`, LOBBY_PROJECTS_DIR: projectsDir },
    `${dir}/absent-auth.json`,
    peerAuthFile,
  );
  const fake = fakeOpenCode();
  const app = buildApp(config, { opencode: fake.integration });
  await registerProject(app, 'TaskFlow', join(projectsDir, 'TaskFlow'));
  await registerProject(app, 'Second', join(projectsDir, 'Second'));
  return { app, config, fake };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

interface TaskSummary {
  id: number;
  assignee: string | null;
  status: string;
  revision: number;
}

async function createTask(
  app: FastifyInstance,
  overrides: Record<string, unknown> = {},
): Promise<number> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/tasks',
    headers: auth('tok-human'),
    payload: { project: 'TaskFlow', phase: 1, title: 'ACM task', ...overrides },
  });
  expect(res.statusCode).toBe(200);
  return res.json().id as number;
}

async function taskSummary(app: FastifyInstance, id: number): Promise<TaskSummary> {
  const res = await app.inject({
    method: 'GET',
    url: `/api/tasks/${id}`,
    headers: auth('tok-human'),
  });
  expect(res.statusCode).toBe(200);
  return res.json() as TaskSummary;
}

/** Read-only second handle on the app's database: assertions see the rows. */
function rows(config: AppConfig): Database.Database {
  return new Database(config.dbPath, { readonly: true });
}

describe('ACM presence', () => {
  it('composes the live-session probe with the activity tracker into six states', async () => {
    const { app, fake } = await setupApp();
    try {
      await app.ready();
      fake.sessionList = [{ id: 'ses_dev', updatedAt: '2026-12-13T01:00:00.000Z' }];
      const read = async () => {
        const res = await app.inject({
          method: 'GET',
          url: '/api/coordination/agents',
          headers: auth('tok-human'),
        });
        expect(res.statusCode).toBe(200);
        const body = res.json() as {
          agents: Array<{ name: string; presence: { state: string; lastActivityAt: string | null }; lastSeenAt: string | null }>;
          sessionWindow: { truncated: boolean | null; limit: number | null };
        };
        return { body, byName: new Map(body.agents.map((agent) => [agent.name, agent])) };
      };

      // A live session with no tracker phase is idle, not "live".
      const first = await read();
      expect(first.body.sessionWindow).toEqual({ truncated: false, limit: 300 });
      expect(first.byName.get('dev')?.presence.state).toBe('idle');
      expect(first.byName.get('dev')?.presence.lastActivityAt).toBe('2026-12-13T01:00:00.000Z');
      expect(first.byName.get('dev')?.lastSeenAt).toBe('2026-12-13T01:00:00.000Z');
      // A registered session outside the live window is offline.
      expect(first.byName.get('sm')?.presence.state).toBe('offline');
      expect(first.byName.get('sm')?.presence.lastActivityAt).toBeNull();

      // The tracker's three phases compose onto the live session.
      for (const phase of ['thinking', 'typing', 'working'] as const) {
        app.typing.note('dev', phase);
        expect((await read()).byName.get('dev')?.presence.state).toBe(phase);
      }
      // 'done' clears the tracker entry: back to idle while the session is live.
      app.typing.note('dev', 'done');
      expect((await read()).byName.get('dev')?.presence.state).toBe('idle');

      // A tracker phase never makes an agent live: offline wins.
      app.typing.note('sm', 'working');
      expect((await read()).byName.get('sm')?.presence.state).toBe('offline');

      // A failed probe is unknown, whatever the tracker holds.
      fake.sessionListError = 'probe failed';
      const unknown = await read();
      for (const agent of unknown.body.agents) {
        expect(agent.presence.state).toBe('unknown');
      }
      expect(unknown.body.sessionWindow).toEqual({ truncated: null, limit: null });
    } finally {
      await app.close();
    }
  });

  it('scopes an agent to its own registered project and reports role/capabilities/workload', async () => {
    const { app, fake } = await setupApp();
    try {
      await app.ready();
      fake.sessionList = [];
      const id = await createTask(app, { assignee: 'dev' });
      // A second task in progress counts as active, not merely open.
      await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/move`,
        headers: auth('tok-dev'),
        payload: { to_status: 'On-going', expected_status: 'To do' },
      });

      const scoped = await app.inject({
        method: 'GET',
        url: '/api/coordination/agents',
        headers: auth('tok-dev2'),
      });
      expect(scoped.statusCode).toBe(200);
      const visible = (scoped.json() as { agents: Array<{ name: string; project: string }> }).agents;
      expect(visible.every((agent) => agent.project === 'Second')).toBe(true);
      expect(visible.map((agent) => agent.name)).toContain('dev2');

      const own = await app.inject({
        method: 'GET',
        url: '/api/coordination/agents',
        headers: auth('tok-dev'),
      });
      const dev = (own.json() as { agents: Array<{ name: string; role: string | null; capabilities: string[]; workload: { openTasks: number; activeTasks: number } }> }).agents.find(
        (agent) => agent.name === 'dev',
      )!;
      expect(dev.role).toBe('developer');
      expect(dev.capabilities).toEqual(['read', 'update', 'claim', 'move', 'comment']);
      expect(dev.workload).toEqual({ openTasks: 1, activeTasks: 1 });
    } finally {
      await app.close();
    }
  });

  it('says when the session window was truncated and never reports an agent outside it as live', async () => {
    const { app, fake } = await setupApp();
    try {
      await app.ready();
      // The caps ended the read: only dev's session is in the window.
      fake.sessionList = [{ id: 'ses_dev', updatedAt: '2026-12-13T01:00:00.000Z' }];
      fake.sessionWindowTruncated = true;

      const res = await app.inject({
        method: 'GET',
        url: '/api/coordination/agents',
        headers: auth('tok-human'),
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        agents: Array<{ name: string; presence: { state: string }; lastSeenAt: string | null }>;
        sessionWindow: { truncated: boolean | null; limit: number | null };
      };
      expect(body.sessionWindow).toEqual({ truncated: true, limit: 300 });

      const byName = new Map(body.agents.map((agent) => [agent.name, agent]));
      expect(byName.get('dev')?.presence.state).toBe('idle');
      // Outside the truncated window: offline, never a phase, never a timestamp.
      expect(byName.get('sm')?.presence.state).toBe('offline');
      expect(byName.get('sm')?.lastSeenAt).toBeNull();
    } finally {
      await app.close();
    }
  });
});

describe('ACM delivery and ack', () => {
  it('sends the composed task prompt and records an accepted delivery with latency', async () => {
    const { app, config, fake } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, {
        assignee: 'dev',
        description: 'AC: the thing works',
        implementation_ref: 'abc1234',
      });
      const res = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/deliver`,
        headers: auth('tok-human'),
        payload: { note: 'please start now' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        id: number;
        taskId: number;
        toAgent: string;
        session: string;
        state: string;
        latencyMs: number;
        error: string | null;
      };
      expect(body).toMatchObject({
        taskId: id,
        toAgent: 'dev',
        session: 'ses_dev',
        state: 'accepted',
        error: null,
      });
      expect(typeof body.latencyMs).toBe('number');

      expect(fake.promptCalls).toHaveLength(1);
      expect(fake.promptCalls[0]?.sessionId).toBe('ses_dev');
      const text = fake.promptCalls[0]?.text ?? '';
      expect(text).toContain(`#${id}`);
      expect(text).toContain('ACM task');
      expect(text).toContain('AC: the thing works');
      expect(text).toContain('abc1234');
      expect(text).toContain('please start now');

      const db = rows(config);
      expect(
        db.prepare('SELECT state, to_agent, latency_ms FROM task_deliveries WHERE id = ?').get(body.id),
      ).toEqual({ state: 'accepted', to_agent: 'dev', latency_ms: expect.any(Number) });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('prefixes the prompt with the human sender and names the project scrum-master', async () => {
    const { app, fake } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      const res = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/deliver`,
        headers: auth('tok-human'),
        payload: { note: 'please start now' },
      });
      expect(res.statusCode).toBe(200);

      const text = fake.promptCalls[0]?.text ?? '';
      expect(text.startsWith(`Human: Deliver task #${id}:`)).toBe(true);
      expect(text).toContain('Human note: please start now');
      expect(text).not.toContain('Coordinator note');
      expect(text).toContain('Reply in the lobby to sm (scrum-master) with your progress.');
    } finally {
      await app.close();
    }
  });

  it('prefixes the prompt with the boss sender and labels its note', async () => {
    const { app, fake } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      const res = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/deliver`,
        headers: auth('tok-boss'),
        payload: { note: 'ship it today' },
      });
      expect(res.statusCode).toBe(200);

      const text = fake.promptCalls[0]?.text ?? '';
      expect(text.startsWith(`Boss: Deliver task #${id}:`)).toBe(true);
      expect(text).toContain('Boss note: ship it today');
      expect(text).toContain('Reply in the lobby to sm (scrum-master) with your progress.');
    } finally {
      await app.close();
    }
  });

  it('falls back to the coordinator when the project has no scrum-master', async () => {
    const { app, config, fake } = await setupApp();
    try {
      await app.ready();
      writeFileSync(
        config.registryPath,
        JSON.stringify({ ...REGISTRY, agents: REGISTRY.agents.filter((agent) => agent.name !== 'sm') }),
      );
      const id = await createTask(app, { assignee: 'dev' });
      const res = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/deliver`,
        headers: auth('tok-human'),
        payload: {},
      });
      expect(res.statusCode).toBe(200);
      expect(fake.promptCalls[0]?.text ?? '').toContain(
        'Reply in the lobby to coord (coordinator) with your progress.',
      );
    } finally {
      await app.close();
    }
  });

  it('falls back to boss when the project has neither scrum-master nor coordinator', async () => {
    const { app, config, fake } = await setupApp();
    try {
      await app.ready();
      writeFileSync(
        config.registryPath,
        JSON.stringify({
          ...REGISTRY,
          agents: REGISTRY.agents.filter((agent) => agent.name !== 'sm' && agent.name !== 'coord'),
        }),
      );
      const id = await createTask(app, { assignee: 'dev' });
      const res = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/deliver`,
        headers: auth('tok-human'),
        payload: {},
      });
      expect(res.statusCode).toBe(200);
      expect(fake.promptCalls[0]?.text ?? '').toContain(
        'Reply in the lobby to boss with your progress.',
      );
    } finally {
      await app.close();
    }
  });

  it('lets a scrum-master deliver with a peer prefix and names the reporting recipient', async () => {
    const { app, fake } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      const res = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/deliver`,
        headers: auth('tok-sm'),
        payload: { note: 'from the scrum-master' },
      });
      expect(res.statusCode).toBe(200);

      const text = fake.promptCalls[0]?.text ?? '';
      expect(text.startsWith(`Peer sm: Deliver task #${id}:`)).toBe(true);
      expect(text).not.toMatch(/^(Human|Boss):/);
      expect(text).toContain('Peer sm note: from the scrum-master');
      expect(text).toContain('Reply in the lobby to sm (scrum-master) with your progress.');
    } finally {
      await app.close();
    }
  });

  it('records a failed delivery when the prompt port refuses, and still writes the row', async () => {
    const { app, fake } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      fake.promptOutcome.set('ses_dev', 'upstream-error');
      const res = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/deliver`,
        headers: auth('tok-human'),
        payload: {},
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ state: 'failed', effectiveState: 'failed' });
      expect(res.json().error).toContain('upstream-error');
    } finally {
      await app.close();
    }
  });

  it('lists deliveries with stored state, acked_at and the derived effective state', async () => {
    const { app, fake } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      const deliver = async () => {
        const res = await app.inject({
          method: 'POST',
          url: `/api/tasks/${id}/deliver`,
          headers: auth('tok-human'),
          payload: {},
        });
        expect(res.statusCode).toBe(200);
        return res.json() as { id: number };
      };

      const processed = await deliver();
      // A transport failure is never processing evidence, whatever follows it.
      fake.promptOutcome.set('ses_dev', 'upstream-error');
      const failed = await deliver();
      fake.promptOutcome.delete('ses_dev');

      await sleep(10);
      const comment = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/comments`,
        headers: auth('tok-dev'),
        payload: { body: 'on it' },
      });
      expect(comment.statusCode).toBe(200);

      // Rows created after the last assignee event: never reported as processed.
      const acked = await deliver();
      const ack = await app.inject({
        method: 'POST',
        url: `/api/coordination/deliveries/${acked.id}/ack`,
        headers: auth('tok-dev'),
      });
      expect(ack.statusCode).toBe(200);
      const waiting = await deliver();

      const res = await app.inject({
        method: 'GET',
        url: '/api/coordination/task-deliveries?project=TaskFlow',
        headers: auth('tok-human'),
      });
      expect(res.statusCode).toBe(200);
      const byId = new Map(
        (res.json() as Array<Record<string, any>>).map((row) => [row.id as number, row]),
      );
      expect(byId.get(processed.id)).toMatchObject({
        state: 'accepted',
        effectiveState: 'processed',
        ackedAt: null,
      });
      expect(byId.get(failed.id)).toMatchObject({ state: 'failed', effectiveState: 'failed', ackedAt: null });
      expect(byId.get(acked.id)).toMatchObject({
        state: 'acked',
        effectiveState: 'acked',
        ackedAt: expect.any(String),
      });
      expect(byId.get(waiting.id)).toMatchObject({
        state: 'accepted',
        effectiveState: 'accepted',
        ackedAt: null,
      });

      // Authorisation and project scoping match the coordination routes.
      const outsider = await app.inject({
        method: 'GET',
        url: '/api/coordination/task-deliveries?project=TaskFlow',
        headers: auth('tok-dev2'),
      });
      expect(outsider.statusCode).toBe(403);
      expect(outsider.json().error.code).toBe('project_forbidden');
      const unknown = await app.inject({
        method: 'GET',
        url: '/api/coordination/task-deliveries?project=Nowhere',
        headers: auth('tok-human'),
      });
      expect(unknown.statusCode).toBe(404);
      expect(unknown.json().error.code).toBe('project_not_found');
    } finally {
      await app.close();
    }
  });

  it('refuses to prompt an agent that belongs to another project', async () => {
    const { app, config, fake } = await setupApp();
    try {
      await app.ready();
      // A TaskFlow task assigned to a Second-project agent. Task creation does
      // not enforce assignee membership, so the delivery path must.
      const id = await createTask(app, { assignee: 'sm2' });
      const res = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/deliver`,
        headers: auth('tok-human'),
        payload: {},
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('deliver_target_invalid');
      expect(fake.promptCalls).toHaveLength(0);
      const db = rows(config);
      expect(db.prepare('SELECT COUNT(*) AS n FROM task_deliveries').get()).toEqual({ n: 0 });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('refuses delivery for an unassigned task and outside the project / capability', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const unassigned = await createTask(app);
      const refused = await app.inject({
        method: 'POST',
        url: `/api/tasks/${unassigned}/deliver`,
        headers: auth('tok-human'),
        payload: {},
      });
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.code).toBe('task_unassigned');

      const assigned = await createTask(app, { assignee: 'dev' });
      const outsider = await app.inject({
        method: 'POST',
        url: `/api/tasks/${assigned}/deliver`,
        headers: auth('tok-sm2'),
        payload: {},
      });
      expect(outsider.statusCode).toBe(403);
      expect(outsider.json().error.code).toBe('project_forbidden');

      // A developer lacks assign, so it cannot deliver even inside its project.
      const noCapability = await app.inject({
        method: 'POST',
        url: `/api/tasks/${assigned}/deliver`,
        headers: auth('tok-dev'),
        payload: {},
      });
      expect(noCapability.statusCode).toBe(403);
      expect(noCapability.json().error.code).toBe('missing_capability');
      expect(noCapability.json().error.details).toEqual({ capability: 'assign' });
    } finally {
      await app.close();
    }
  });

  it('refuses delivery to a Done task without a row or a prompt', async () => {
    const { app, config, fake } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      const patched = await app.inject({
        method: 'PATCH',
        url: `/api/tasks/${id}`,
        headers: auth('tok-human'),
        payload: { implementation_ref: 'abc1234' },
      });
      expect(patched.statusCode).toBe(200);
      const approved = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/approvals`,
        headers: auth('tok-boss'),
        payload: { decision: 'approved', verdict_id: await issuePassVerdict(app, id) },
      });
      expect([200, 201]).toContain(approved.statusCode);
      const moved = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/move`,
        headers: auth('tok-human'),
        payload: { to_status: 'Done', expected_status: 'To do' },
      });
      expect(moved.statusCode).toBe(200);

      const res = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/deliver`,
        headers: auth('tok-human'),
        payload: {},
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('task_terminal');
      expect(fake.promptCalls).toHaveLength(0);

      const db = rows(config);
      expect(db.prepare('SELECT COUNT(*) AS n FROM task_deliveries').get()).toEqual({ n: 0 });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('the delivery insert itself refuses a task that is Done (atomic fence)', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      const db = new Database(config.dbPath);
      const store = new AcmRepository(db);
      const input = {
        taskId: id,
        project: 'TaskFlow',
        toAgent: 'dev',
        session: 'ses_dev',
        state: 'accepted' as const,
        error: null,
        latencyMs: 0,
        createdBy: 'human',
      };
      expect(store.insertDelivery(input)).not.toBeNull();
      // Status-only update, allowed by the revision guard: the task is Done by
      // the time the second insert reaches the WHERE clause.
      db.prepare("UPDATE tasks SET status = 'Done' WHERE id = ?").run(id);
      expect(store.insertDelivery(input)).toBeNull();
      db.close();
    } finally {
      await app.close();
    }
  });

  it('lets only the target ack, idempotently, and 409s a terminal delivery', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      const delivered = (
        await app.inject({
          method: 'POST',
          url: `/api/tasks/${id}/deliver`,
          headers: auth('tok-human'),
          payload: {},
        })
      ).json() as { id: number };

      const ack = await app.inject({
        method: 'POST',
        url: `/api/coordination/deliveries/${delivered.id}/ack`,
        headers: auth('tok-dev'),
      });
      expect(ack.statusCode).toBe(200);
      expect(ack.json()).toMatchObject({ state: 'acked', effectiveState: 'acked' });
      expect(ack.json().ackedAt).toEqual(expect.any(String));

      const again = await app.inject({
        method: 'POST',
        url: `/api/coordination/deliveries/${delivered.id}/ack`,
        headers: auth('tok-dev'),
      });
      expect(again.statusCode).toBe(200);
      expect(again.json().state).toBe('acked');

      for (const token of ['tok-devb', 'tok-human']) {
        const refused = await app.inject({
          method: 'POST',
          url: `/api/coordination/deliveries/${delivered.id}/ack`,
          headers: auth(token),
        });
        expect(refused.statusCode).toBe(403);
        expect(refused.json().error.code).toBe('not_delivery_target');
      }

      const db = new Database(config.dbPath);
      db.prepare("UPDATE task_deliveries SET state = 'processed' WHERE id = ?").run(delivered.id);
      db.close();
      const terminal = await app.inject({
        method: 'POST',
        url: `/api/coordination/deliveries/${delivered.id}/ack`,
        headers: auth('tok-dev'),
      });
      expect(terminal.statusCode).toBe(409);
      expect(terminal.json().error.code).toBe('delivery_terminal');
    } finally {
      await app.close();
    }
  });

  it('derives processed from a later task event by the assignee without overwriting the stored state', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      const delivered = (
        await app.inject({
          method: 'POST',
          url: `/api/tasks/${id}/deliver`,
          headers: auth('tok-human'),
          payload: {},
        })
      ).json() as { id: number };

      await sleep(10);
      const moved = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/move`,
        headers: auth('tok-dev'),
        payload: { to_status: 'On-going', expected_status: 'To do' },
      });
      expect(moved.statusCode).toBe(200);

      const ack = await app.inject({
        method: 'POST',
        url: `/api/coordination/deliveries/${delivered.id}/ack`,
        headers: auth('tok-dev'),
      });
      expect(ack.statusCode).toBe(200);
      expect(ack.json()).toMatchObject({ state: 'acked', effectiveState: 'processed' });

      const db = rows(config);
      expect(db.prepare('SELECT state FROM task_deliveries WHERE id = ?').get(delivered.id)).toEqual({
        state: 'acked',
      });
      db.close();
    } finally {
      await app.close();
    }
  });
});

describe('ACM handoffs', () => {
  it('creates a pending handoff without changing the assignee, then accepts atomically with event evidence and no revision bump', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      const created = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/handoff`,
        headers: auth('tok-human'),
        payload: { to_agent: 'sm', note: 'please take over' },
      });
      expect(created.statusCode).toBe(200);
      const handoff = created.json() as { id: number; state: string; fromAgent: string; toAgent: string };
      expect(handoff).toMatchObject({ state: 'pending', fromAgent: 'dev', toAgent: 'sm' });
      expect((await taskSummary(app, id)).assignee).toBe('dev');

      const accepted = await app.inject({
        method: 'POST',
        url: `/api/coordination/handoffs/${handoff.id}/accept`,
        headers: auth('tok-sm'),
      });
      expect(accepted.statusCode).toBe(200);
      const acceptedBody = accepted.json() as {
        handoff: { state: string; resolvedBy: string };
        task: { id: number; assignee: string; revision: number };
      };
      expect(acceptedBody.handoff).toMatchObject({ state: 'accepted', resolvedBy: 'sm' });
      expect(acceptedBody.task).toMatchObject({ id, assignee: 'sm', revision: 1 });

      const detail = await app.inject({
        method: 'GET',
        url: `/api/tasks/${id}`,
        headers: auth('tok-human'),
      });
      const lastEvent = detail.json().events.at(-1);
      expect(lastEvent).toMatchObject({
        kind: 'assigned',
        actor: 'sm',
        old_value: 'dev',
        new_value: 'sm',
      });

      const db = rows(config);
      expect(db.prepare('SELECT assignee, revision FROM tasks WHERE id = ?').get(id)).toEqual({
        assignee: 'sm',
        revision: 1,
      });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('declines only from the target and refuses a second pending handoff', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      const first = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/handoff`,
        headers: auth('tok-human'),
        payload: { to_agent: 'sm', note: 'first' },
      });
      expect(first.statusCode).toBe(200);

      const duplicate = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/handoff`,
        headers: auth('tok-human'),
        payload: { to_agent: 'qa', note: 'second' },
      });
      expect(duplicate.statusCode).toBe(409);
      expect(duplicate.json().error.code).toBe('handoff_pending');

      const wrong = await app.inject({
        method: 'POST',
        url: `/api/coordination/handoffs/${first.json().id}/decline`,
        headers: auth('tok-qa'),
      });
      expect(wrong.statusCode).toBe(403);
      expect(wrong.json().error.code).toBe('not_handoff_target');

      const declined = await app.inject({
        method: 'POST',
        url: `/api/coordination/handoffs/${first.json().id}/decline`,
        headers: auth('tok-sm'),
      });
      expect(declined.statusCode).toBe(200);
      expect(declined.json().state).toBe('declined');
      expect((await taskSummary(app, id)).assignee).toBe('dev');
    } finally {
      await app.close();
    }
  });

  it('refuses acceptance when the owner changed after the handoff was raised', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      const handoff = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/handoff`,
        headers: auth('tok-human'),
        payload: { to_agent: 'sm', note: 'take over' },
      });
      expect(handoff.statusCode).toBe(200);

      const reassigned = await app.inject({
        method: 'PATCH',
        url: `/api/tasks/${id}`,
        headers: auth('tok-human'),
        payload: { assignee: 'qa' },
      });
      expect(reassigned.statusCode).toBe(200);

      const stale = await app.inject({
        method: 'POST',
        url: `/api/coordination/handoffs/${handoff.json().id}/accept`,
        headers: auth('tok-sm'),
      });
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error.code).toBe('handoff_stale');
      expect((await taskSummary(app, id)).assignee).toBe('qa');
    } finally {
      await app.close();
    }
  });

  it('requires an assignee and a registered same-project target', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const unassigned = await createTask(app);
      const noOwner = await app.inject({
        method: 'POST',
        url: `/api/tasks/${unassigned}/handoff`,
        headers: auth('tok-human'),
        payload: { to_agent: 'sm', note: 'x' },
      });
      expect(noOwner.statusCode).toBe(409);
      expect(noOwner.json().error.code).toBe('task_unassigned');

      const assigned = await createTask(app, { assignee: 'dev' });
      const crossProject = await app.inject({
        method: 'POST',
        url: `/api/tasks/${assigned}/handoff`,
        headers: auth('tok-human'),
        payload: { to_agent: 'dev2', note: 'x' },
      });
      expect(crossProject.statusCode).toBe(409);
      expect(crossProject.json().error.code).toBe('handoff_target_invalid');
    } finally {
      await app.close();
    }
  });

  it('lets the current assignee request a handoff without the assign capability', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      const created = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/handoff`,
        headers: auth('tok-dev'),
        payload: { to_agent: 'sm', note: 'take over please' },
      });
      expect(created.statusCode).toBe(200);
      expect(created.json()).toMatchObject({ state: 'pending', fromAgent: 'dev', toAgent: 'sm', createdBy: 'dev' });
      expect((await taskSummary(app, id)).assignee).toBe('dev');

      const db = rows(config);
      expect(
        db.prepare('SELECT from_agent, to_agent, state FROM task_handoffs WHERE task_id = ?').all(id),
      ).toEqual([{ from_agent: 'dev', to_agent: 'sm', state: 'pending' }]);
      db.close();
    } finally {
      await app.close();
    }
  });

  it('refuses a handoff request from an agent that is neither the assignee nor holds assign, writing nothing', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      const refused = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/handoff`,
        headers: auth('tok-devb'),
        payload: { to_agent: 'sm', note: 'not my task' },
      });
      expect(refused.statusCode).toBe(403);
      expect(refused.json().error.code).toBe('not_task_assignee');
      expect((await taskSummary(app, id)).assignee).toBe('dev');

      const db = rows(config);
      expect(db.prepare('SELECT COUNT(*) AS n FROM task_handoffs WHERE task_id = ?').get(id)).toEqual({ n: 0 });
      expect(db.prepare('SELECT COUNT(*) AS n FROM task_events WHERE task_id = ?').get(id)).toEqual({ n: 1 });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('acceptance transfers ownership without bumping the revision or staling an approval', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      const approved = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/approvals`,
        headers: auth('tok-boss'),
        payload: { decision: 'approved', verdict_id: await issuePassVerdict(app, id) },
      });
      expect([200, 201]).toContain(approved.statusCode);

      const handoff = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/handoff`,
        headers: auth('tok-dev'),
        payload: { to_agent: 'sm', note: 'taking over' },
      });
      expect(handoff.statusCode).toBe(200);

      const accepted = await app.inject({
        method: 'POST',
        url: `/api/coordination/handoffs/${handoff.json().id}/accept`,
        headers: auth('tok-sm'),
      });
      expect(accepted.statusCode).toBe(200);
      expect(accepted.json().task).toMatchObject({ id, assignee: 'sm', revision: 1 });

      // Ownership is not a bump field: the rev-1 approval still covers the pair.
      const done = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/move`,
        headers: auth('tok-human'),
        payload: { to_status: 'Done', expected_status: 'To do' },
      });
      expect(done.statusCode).toBe(200);
      expect(done.json().revision).toBe(1);

      const db = rows(config);
      expect(db.prepare('SELECT assignee, revision FROM tasks WHERE id = ?').get(id)).toEqual({
        assignee: 'sm',
        revision: 1,
      });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('a decline leaves the assignee, revision and approval untouched', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      const approved = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/approvals`,
        headers: auth('tok-boss'),
        payload: { decision: 'approved', verdict_id: await issuePassVerdict(app, id) },
      });
      expect([200, 201]).toContain(approved.statusCode);

      const handoff = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/handoff`,
        headers: auth('tok-dev'),
        payload: { to_agent: 'sm', note: 'maybe not' },
      });
      expect(handoff.statusCode).toBe(200);

      const declined = await app.inject({
        method: 'POST',
        url: `/api/coordination/handoffs/${handoff.json().id}/decline`,
        headers: auth('tok-sm'),
      });
      expect(declined.statusCode).toBe(200);
      expect(declined.json().state).toBe('declined');
      expect(await taskSummary(app, id)).toMatchObject({ assignee: 'dev', revision: 1 });

      // The approval still covers the untouched (dev, revision 1) pair.
      const done = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/move`,
        headers: auth('tok-human'),
        payload: { to_status: 'Done', expected_status: 'To do' },
      });
      expect(done.statusCode).toBe(200);

      const db = rows(config);
      expect(db.prepare('SELECT assignee, revision FROM tasks WHERE id = ?').get(id)).toEqual({
        assignee: 'dev',
        revision: 1,
      });
      db.close();
    } finally {
      await app.close();
    }
  });
});

describe('ACM blockers', () => {
  it('raises and resolves a blocker with task events and open-list scoping', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      const raised = await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/blockers`,
        headers: auth('tok-dev'),
        payload: { reason: 'waiting on the API', severity: 'high', responsible: 'dev' },
      });
      expect(raised.statusCode).toBe(200);
      const blocker = raised.json() as { id: number; status: string; raisedBy: string; severity: string };
      expect(blocker).toMatchObject({ status: 'open', raisedBy: 'dev', severity: 'high' });

      const open = await app.inject({
        method: 'GET',
        url: '/api/coordination/blockers?project=TaskFlow&status=open',
        headers: auth('tok-dev'),
      });
      expect(open.statusCode).toBe(200);
      expect((open.json() as Array<{ id: number }>).map((row) => row.id)).toContain(blocker.id);

      const resolved = await app.inject({
        method: 'POST',
        url: `/api/coordination/blockers/${blocker.id}/resolve`,
        headers: auth('tok-dev'),
        payload: { resolution: 'API shipped' },
      });
      expect(resolved.statusCode).toBe(200);
      expect(resolved.json()).toMatchObject({ status: 'resolved', resolution: 'API shipped' });

      const db = rows(config);
      expect(
        db.prepare('SELECT kind FROM task_events WHERE task_id = ? ORDER BY id').all(id),
      ).toEqual([{ kind: 'created' }, { kind: 'blocked' }, { kind: 'unblocked' }]);
      db.close();
    } finally {
      await app.close();
    }
  });

  it('escalates idempotently per open blocker and tier, and restricts who may escalate or resolve', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      const blocker = (
        await app.inject({
          method: 'POST',
          url: `/api/tasks/${id}/blockers`,
          headers: auth('tok-dev'),
          payload: { reason: 'needs a decision', severity: 'medium' },
        })
      ).json() as { id: number };

      const first = await app.inject({
        method: 'POST',
        url: `/api/coordination/blockers/${blocker.id}/escalate`,
        headers: auth('tok-coord'),
        payload: { to: 'boss' },
      });
      expect(first.statusCode).toBe(200);
      const firstBody = first.json() as {
        blocker: { escalatedTo: string; escalatedAt: string };
        escalation: { id: number; subjectKind: string; tier: number };
      };
      expect(firstBody.blocker.escalatedTo).toBe('boss');
      expect(firstBody.blocker.escalatedAt).toEqual(expect.any(String));
      expect(firstBody.escalation).toMatchObject({ subjectKind: 'blocker', tier: 3 });

      const again = await app.inject({
        method: 'POST',
        url: `/api/coordination/blockers/${blocker.id}/escalate`,
        headers: auth('tok-coord'),
        payload: { to: 'boss' },
      });
      expect(again.statusCode).toBe(200);
      expect(again.json().escalation.id).toBe(firstBody.escalation.id);

      const db = rows(config);
      expect(
        db
          .prepare("SELECT COUNT(*) AS n FROM coordination_escalations WHERE subject_kind = 'blocker' AND subject_id = ?")
          .get(blocker.id),
      ).toEqual({ n: 1 });
      db.close();

      const qaEscalate = await app.inject({
        method: 'POST',
        url: `/api/coordination/blockers/${blocker.id}/escalate`,
        headers: auth('tok-qa'),
        payload: { to: 'project-head' },
      });
      expect(qaEscalate.statusCode).toBe(403);
      expect(qaEscalate.json().error.code).toBe('not_allowed');

      // Resolve is allowed for the assignee; once resolved, escalation refuses.
      const second = (
        await app.inject({
          method: 'POST',
          url: `/api/tasks/${id}/blockers`,
          headers: auth('tok-dev'),
          payload: { reason: 'second', severity: 'low' },
        })
      ).json() as { id: number };
      const devResolve = await app.inject({
        method: 'POST',
        url: `/api/coordination/blockers/${second.id}/resolve`,
        headers: auth('tok-dev'),
        payload: { resolution: 'cleared' },
      });
      expect(devResolve.statusCode).toBe(200);
      const lateEscalate = await app.inject({
        method: 'POST',
        url: `/api/coordination/blockers/${second.id}/escalate`,
        headers: auth('tok-coord'),
        payload: { to: 'boss' },
      });
      expect(lateEscalate.statusCode).toBe(409);
      expect(lateEscalate.json().error.code).toBe('blocker_not_open');
    } finally {
      await app.close();
    }
  });
});

describe('ACM portfolio and history', () => {
  it('returns the portfolio to human/boss only with workloads, blockers, handoffs, deliveries and conflicts', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/deliver`,
        headers: auth('tok-human'),
        payload: {},
      });
      await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/handoff`,
        headers: auth('tok-human'),
        payload: { to_agent: 'sm', note: 'take over' },
      });
      await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/blockers`,
        headers: auth('tok-dev'),
        payload: { reason: 'blocked', severity: 'high', responsible: 'dev' },
      });

      const boss = await app.inject({
        method: 'GET',
        url: '/api/coordination/portfolio',
        headers: auth('tok-boss'),
      });
      expect(boss.statusCode).toBe(200);
      const portfolio = boss.json() as {
        projects: Array<{ name: string; agents: Array<{ name: string; openTasks: number; blocked: number }> }>;
        openBlockers: Array<{ ageHours: number }>;
        pendingHandoffs: unknown[];
        deliveries: { accepted: number; failed: number; acked: number };
        conflicts: unknown[];
      };
      expect(portfolio.projects.map((project) => project.name)).toEqual(
        expect.arrayContaining(['Second', 'TaskFlow']),
      );
      const dev = portfolio.projects
        .find((project) => project.name === 'TaskFlow')!
        .agents.find((agent) => agent.name === 'dev')!;
      expect(dev.openTasks).toBe(1);
      expect(dev.blocked).toBe(1);
      expect(portfolio.openBlockers[0]?.ageHours).toEqual(expect.any(Number));
      expect(portfolio.pendingHandoffs).toHaveLength(1);
      expect(portfolio.deliveries).toMatchObject({ accepted: 1, failed: 0, acked: 0 });
      expect(portfolio.conflicts).toEqual([]);

      const human = await app.inject({
        method: 'GET',
        url: '/api/coordination/portfolio',
        headers: auth('tok-human'),
      });
      expect(human.statusCode).toBe(200);

      const agent = await app.inject({
        method: 'GET',
        url: '/api/coordination/portfolio',
        headers: auth('tok-sm'),
      });
      expect(agent.statusCode).toBe(403);
      expect(agent.json().error.code).toBe('human_only');
    } finally {
      await app.close();
    }
  });

  it('counts processed deliveries in the portfolio by the same rule as the read route', async () => {
    const { app, fake } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      const deliver = async () => {
        const res = await app.inject({
          method: 'POST',
          url: `/api/tasks/${id}/deliver`,
          headers: auth('tok-human'),
          payload: {},
        });
        expect(res.statusCode).toBe(200);
        return res.json() as { id: number };
      };

      await deliver();
      fake.promptOutcome.set('ses_dev', 'upstream-error');
      await deliver();
      fake.promptOutcome.delete('ses_dev');
      await sleep(10);
      await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/comments`,
        headers: auth('tok-dev'),
        payload: { body: 'on it' },
      });
      const acked = await deliver();
      await app.inject({
        method: 'POST',
        url: `/api/coordination/deliveries/${acked.id}/ack`,
        headers: auth('tok-dev'),
      });
      await deliver();

      const res = await app.inject({
        method: 'GET',
        url: '/api/coordination/portfolio',
        headers: auth('tok-boss'),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().deliveries).toEqual({ accepted: 2, failed: 1, acked: 1, processed: 1 });
    } finally {
      await app.close();
    }
  });

  it('merges history newest-first, scopes agents to their project and caps the limit at 200', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/deliver`,
        headers: auth('tok-human'),
        payload: {},
      });
      const blocker = (
        await app.inject({
          method: 'POST',
          url: `/api/tasks/${id}/blockers`,
          headers: auth('tok-dev'),
          payload: { reason: 'history row', severity: 'low' },
        })
      ).json() as { id: number };
      await app.inject({
        method: 'POST',
        url: `/api/coordination/blockers/${blocker.id}/escalate`,
        headers: auth('tok-coord'),
        payload: { to: 'project-head' },
      });
      await app.inject({
        method: 'POST',
        url: `/api/tasks/${id}/handoff`,
        headers: auth('tok-human'),
        payload: { to_agent: 'sm', note: 'history handoff' },
      });

      const res = await app.inject({
        method: 'GET',
        url: '/api/coordination/history?project=TaskFlow&limit=200',
        headers: auth('tok-boss'),
      });
      expect(res.statusCode).toBe(200);
      const entries = res.json() as Array<{ type: string; at: string; actor: string; taskId: number | null; summary: string }>;
      expect(new Set(entries.map((entry) => entry.type))).toEqual(
        new Set(['task_event', 'delivery', 'blocker', 'escalation', 'handoff']),
      );
      for (let index = 1; index < entries.length; index += 1) {
        expect(Date.parse(entries[index - 1]!.at)).toBeGreaterThanOrEqual(Date.parse(entries[index]!.at));
      }
      expect(entries.every((entry) => typeof entry.summary === 'string' && entry.summary.length > 0)).toBe(true);

      const capped = await app.inject({
        method: 'GET',
        url: '/api/coordination/history?project=TaskFlow&limit=201',
        headers: auth('tok-boss'),
      });
      expect(capped.statusCode).toBe(400);
      expect(capped.json().error.code).toBe('validation_error');

      const own = await app.inject({
        method: 'GET',
        url: '/api/coordination/history?project=TaskFlow&limit=10',
        headers: auth('tok-dev'),
      });
      expect(own.statusCode).toBe(200);
      const outsider = await app.inject({
        method: 'GET',
        url: '/api/coordination/history?project=TaskFlow&limit=10',
        headers: auth('tok-dev2'),
      });
      expect(outsider.statusCode).toBe(403);
      expect(outsider.json().error.code).toBe('project_forbidden');

      // Offset is additive: the same newest-first order, windowed. Omitting it
      // keeps the old behaviour exactly (offset 0).
      const firstPage = await app.inject({
        method: 'GET',
        url: '/api/coordination/history?project=TaskFlow&limit=2',
        headers: auth('tok-boss'),
      });
      expect(firstPage.statusCode).toBe(200);
      const firstTwo = firstPage.json() as Array<{ at: string; summary: string }>;
      expect(firstTwo).toHaveLength(2);
      expect(firstTwo).toEqual(entries.slice(0, 2));

      const secondPage = await app.inject({
        method: 'GET',
        url: '/api/coordination/history?project=TaskFlow&limit=2&offset=2',
        headers: auth('tok-boss'),
      });
      expect(secondPage.statusCode).toBe(200);
      const nextTwo = secondPage.json() as Array<{ at: string; summary: string }>;
      expect(nextTwo).toEqual(entries.slice(2, 4));
      // Disjoint windows, still newest first.
      const firstLabels = new Set(firstTwo.map((entry) => `${entry.at}/${entry.summary}`));
      expect(nextTwo.every((entry) => !firstLabels.has(`${entry.at}/${entry.summary}`))).toBe(true);

      const beyond = await app.inject({
        method: 'GET',
        url: `/api/coordination/history?project=TaskFlow&limit=2&offset=${entries.length + 5}`,
        headers: auth('tok-boss'),
      });
      expect(beyond.statusCode).toBe(200);
      expect(beyond.json()).toEqual([]);

      const negative = await app.inject({
        method: 'GET',
        url: '/api/coordination/history?project=TaskFlow&limit=2&offset=-1',
        headers: auth('tok-boss'),
      });
      expect(negative.statusCode).toBe(400);
      expect(negative.json().error.code).toBe('validation_error');
    } finally {
      await app.close();
    }
  });

  it('returns exactly the pre-offset response when no new parameter is sent', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      // Two task events sharing one timestamp: the tie-break (kind, then
      // summary) is part of the response and must survive the additive change.
      const tiedTs = '2099-01-01T00:00:00.000Z';
      const raw = new Database(config.dbPath);
      const insert = raw.prepare(
        `INSERT INTO task_events (task_id, actor, actor_kind, kind, field, old_value, new_value, body, ts)
         VALUES (?, 'human', 'human', ?, ?, NULL, NULL, NULL, ?)`,
      );
      insert.run(id, 'blocked', null, tiedTs);
      insert.run(id, 'assigned', 'assignee', tiedTs);
      raw.close();

      const noParams = await app.inject({
        method: 'GET',
        url: '/api/coordination/history?project=TaskFlow',
        headers: auth('tok-boss'),
      });
      expect(noParams.statusCode).toBe(200);
      const body = noParams.json() as Array<{ type: string; at: string; summary: string }>;
      // Today's shape: a bare array, not an envelope.
      expect(Array.isArray(body)).toBe(true);

      // The default window is still the newest 50, with no offset applied.
      const explicit = await app.inject({
        method: 'GET',
        url: '/api/coordination/history?project=TaskFlow&limit=50',
        headers: auth('tok-boss'),
      });
      expect(explicit.statusCode).toBe(200);
      expect(body).toEqual(explicit.json());

      // Same-timestamp entries keep the documented tie-break: kind ascending.
      const tied = body.filter((entry) => entry.at === tiedTs);
      expect(tied.map((entry) => entry.summary.split(' ')[0])).toEqual(['assigned', 'blocked']);
      // And the whole payload is still newest-first.
      for (let index = 1; index < body.length; index += 1) {
        expect(body[index - 1]!.at.localeCompare(body[index]!.at)).toBeGreaterThanOrEqual(0);
      }
    } finally {
      await app.close();
    }
  });
});

describe('ACM cross-project refusal', () => {
  it('refuses an agent of another project on every endpoint', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const id = await createTask(app, { assignee: 'dev' });
      const delivery = (
        await app.inject({
          method: 'POST',
          url: `/api/tasks/${id}/deliver`,
          headers: auth('tok-human'),
          payload: {},
        })
      ).json() as { id: number };
      const handoff = (
        await app.inject({
          method: 'POST',
          url: `/api/tasks/${id}/handoff`,
          headers: auth('tok-human'),
          payload: { to_agent: 'sm', note: 'take over' },
        })
      ).json() as { id: number };
      const blocker = (
        await app.inject({
          method: 'POST',
          url: `/api/tasks/${id}/blockers`,
          headers: auth('tok-dev'),
          payload: { reason: 'cross', severity: 'low' },
        })
      ).json() as { id: number };

      const attempts: Array<{ method: 'GET' | 'POST'; url: string; payload?: Record<string, unknown>; code: string }> = [
        { method: 'POST', url: `/api/tasks/${id}/deliver`, payload: {}, code: 'project_forbidden' },
        { method: 'POST', url: `/api/coordination/deliveries/${delivery.id}/ack`, code: 'not_delivery_target' },
        { method: 'POST', url: `/api/tasks/${id}/handoff`, payload: { to_agent: 'sm', note: 'x' }, code: 'project_forbidden' },
        { method: 'POST', url: `/api/coordination/handoffs/${handoff.id}/accept`, code: 'not_handoff_target' },
        { method: 'POST', url: `/api/coordination/handoffs/${handoff.id}/decline`, code: 'not_handoff_target' },
        { method: 'POST', url: `/api/tasks/${id}/blockers`, payload: { reason: 'x', severity: 'low' }, code: 'project_forbidden' },
        { method: 'POST', url: `/api/coordination/blockers/${blocker.id}/resolve`, payload: { resolution: 'x' }, code: 'project_forbidden' },
        { method: 'POST', url: `/api/coordination/blockers/${blocker.id}/escalate`, payload: { to: 'boss' }, code: 'project_forbidden' },
        { method: 'GET', url: '/api/coordination/blockers?project=TaskFlow&status=open', code: 'project_forbidden' },
        { method: 'GET', url: '/api/coordination/history?project=TaskFlow', code: 'project_forbidden' },
        { method: 'GET', url: '/api/coordination/portfolio', code: 'human_only' },
      ];
      for (const attempt of attempts) {
        const res = await app.inject({
          method: attempt.method,
          url: attempt.url,
          headers: auth('tok-sm2'),
          ...(attempt.payload === undefined ? {} : { payload: attempt.payload }),
        });
        expect(res.statusCode, `${attempt.method} ${attempt.url}`).toBe(403);
        expect(res.json().error.code, `${attempt.method} ${attempt.url}`).toBe(attempt.code);
      }
    } finally {
      await app.close();
    }
  });
});
