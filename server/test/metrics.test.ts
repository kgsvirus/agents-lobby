// Historical metrics: exact definitions over stored rows. Durations are made
// deterministic by rewriting the task event timestamps directly (events carry
// the only timestamps the report can use); everything else asserts presence,
// sample size, and the insufficient-data rule.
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
  agents: [{ name: 'qa', project: 'TaskFlow', session: 'ses_qa', role: 'qa-reviewer' }],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-boss': { name: 'boss', kind: 'boss' },
    'tok-qa': { name: 'qa', kind: 'agent' },
  },
};

async function setupApp(): Promise<{ app: FastifyInstance; config: AppConfig }> {
  const dir = tempDir();
  const registryPath = `${dir}/agents.json`;
  writeFileSync(registryPath, JSON.stringify(REGISTRY));
  const projectsDir = `${dir}/projects`;
  for (const name of ['TaskFlow', 'Empty']) mkdirSync(`${projectsDir}/${name}`, { recursive: true });
  const peerAuthFile = `${dir}/peer-auth.json`;
  writeFileSync(peerAuthFile, JSON.stringify({ tokens: PEER_AUTH.tokens }));
  const config = makeConfig(
    dir,
    { LOBBY_REGISTRY_PATH: registryPath, LOBBY_PROJECTS_DIR: projectsDir },
    `${dir}/server.auth.json`,
    peerAuthFile,
  );
  const app = buildApp(config, { opencode: fakeOpenCode().integration });
  for (const name of ['TaskFlow', 'Empty']) {
    await registerProject(app, name, join(projectsDir, name));
  }
  return { app, config };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const post = (app: FastifyInstance, url: string, payload: unknown, token = 'tok-human') =>
  app.inject({ method: 'POST', url, headers: auth(token), payload });
const patch = (app: FastifyInstance, url: string, payload: unknown, token = 'tok-human') =>
  app.inject({ method: 'PATCH', url, headers: auth(token), payload });
const get = (app: FastifyInstance, url: string, token = 'tok-human') =>
  app.inject({ method: 'GET', url, headers: auth(token) });

async function finishedTask(app: FastifyInstance, title: string, backlogItemId?: number): Promise<number> {
  let id: number;
  if (backlogItemId === undefined) {
    const created = await post(app, '/api/tasks', {
      project: 'TaskFlow',
      phase: 0,
      title,
    });
    expect(created.statusCode).toBe(200);
    id = created.json().id as number;
  } else {
    // A new item's same-id work row is its task row.
    id = backlogItemId;
  }
  expect((await post(app, `/api/tasks/${id}/move`, { to_status: 'On-going', expected_status: 'To do' })).statusCode).toBe(200);
  expect((await post(app, `/api/tasks/${id}/move`, { to_status: 'Ready for testing', expected_status: 'On-going', note: 'handoff' })).statusCode).toBe(200);
  expect((await post(app, `/api/tasks/${id}/move`, { to_status: 'Testing', expected_status: 'Ready for testing' })).statusCode).toBe(200);
  expect((await patch(app, `/api/tasks/${id}`, { implementation_ref: 'abc1234' })).statusCode).toBe(200);
  const verdictId = await issuePassVerdict(app, id);
  expect((await post(app, `/api/tasks/${id}/move`, { to_status: 'For approval', expected_status: 'Testing', note: 'handoff' })).statusCode).toBe(200);
  expect((await post(app, `/api/tasks/${id}/approvals`, { decision: 'approved', verdict_id: verdictId }, 'tok-boss')).statusCode).toBe(200);
  expect((await post(app, `/api/tasks/${id}/move`, { to_status: 'Done', expected_status: 'For approval' })).statusCode).toBe(200);
  return id;
}

function raw(config: AppConfig): Database.Database {
  return new Database(config.dbPath);
}

/** Pin a task's move events to fixed timestamps so the interval is exact. */
function pinEvents(config: AppConfig, taskId: number, at: { onGoing: string; approval: string; done: string }): void {
  const db = raw(config);
  db.prepare("UPDATE task_events SET ts = ? WHERE task_id = ? AND kind = 'moved' AND new_value = 'On-going'").run(at.onGoing, taskId);
  db.prepare("UPDATE task_events SET ts = ? WHERE task_id = ? AND kind = 'moved' AND new_value = 'For approval'").run(at.approval, taskId);
  db.prepare("UPDATE task_events SET ts = ? WHERE task_id = ? AND kind = 'moved' AND new_value = 'Done'").run(at.done, taskId);
  db.close();
}

describe('historical metrics', () => {
  it('measures cycle time from the first On-going to the last Done move, exactly', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const id = await finishedTask(app, 'Measured task');
      pinEvents(config, id, {
        onGoing: '2026-01-01T00:00:00.000Z',
        approval: '2026-01-01T00:04:00.000Z',
        done: '2026-01-01T00:10:00.000Z',
      });

      const res = await get(app, '/api/reporting/scrums?project=TaskFlow');
      expect(res.statusCode).toBe(200);
      const metrics = res.json().metrics;
      expect(metrics.min_sample).toBe(3);
      expect(metrics.cycle_time).toMatchObject({
        sample: 1,
        sufficient: false,
        median_ms: 600_000,
        mean_ms: 600_000,
        min_ms: 600_000,
        max_ms: 600_000,
      });
      // No ready timestamp exists, so lead time is creation to the last Done.
      expect(metrics.lead_time.sample).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('includes the reopen wait: the end is the last Done move', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const id = await finishedTask(app, 'Reopened task');
      // Reopen and finish again; the second Done must be the end of the interval.
      expect((await post(app, `/api/tasks/${id}/move`, { to_status: 'On-going', expected_status: 'Done' })).statusCode).toBe(200);
      expect((await patch(app, `/api/tasks/${id}`, { implementation_ref: 'def5678' })).statusCode).toBe(200);
      expect((await post(app, `/api/tasks/${id}/move`, { to_status: 'Ready for testing', expected_status: 'On-going', note: 'handoff' })).statusCode).toBe(200);
    expect((await post(app, `/api/tasks/${id}/move`, { to_status: 'Testing', expected_status: 'Ready for testing' })).statusCode).toBe(200);
    const verdictId = await issuePassVerdict(app, id);
    expect((await post(app, `/api/tasks/${id}/move`, { to_status: 'For approval', expected_status: 'Testing', note: 'handoff' })).statusCode).toBe(200);
      expect((await post(app, `/api/tasks/${id}/approvals`, { decision: 'approved', verdict_id: verdictId }, 'tok-boss')).statusCode).toBe(200);
      expect((await post(app, `/api/tasks/${id}/move`, { to_status: 'Done', expected_status: 'For approval' })).statusCode).toBe(200);

      const db = raw(config);
      db.prepare("UPDATE task_events SET ts = '2026-01-01T00:00:00.000Z' WHERE task_id = ? AND kind = 'moved' AND new_value = 'On-going'").run(id);
      // Both Done moves first, then only the LAST one moved forward: the two
      // timestamps must differ or first-Done and last-Done are indistinguishable.
      db.prepare("UPDATE task_events SET ts = '2026-01-01T00:01:00.000Z' WHERE task_id = ? AND kind = 'moved' AND new_value = 'Done'").run(id);
      db.prepare(
        "UPDATE task_events SET ts = '2026-01-01T00:20:00.000Z' WHERE id = (SELECT MAX(id) FROM task_events WHERE task_id = ? AND kind = 'moved' AND new_value = 'Done')",
      ).run(id);
      db.close();

      const res = await get(app, '/api/reporting/scrums?project=TaskFlow');
      const cycle = res.json().metrics.cycle_time;
      expect(cycle.sample).toBe(1);
      expect(cycle.median_ms).toBe(20 * 60_000);
    } finally {
      await app.close();
    }
  });

  it('marks a sample sufficient only at the minimum, and never averages a missing value', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const times = [
        { start: '2026-01-01T00:00:00.000Z', done: '2026-01-01T00:01:00.000Z' },
        { start: '2026-01-02T00:00:00.000Z', done: '2026-01-02T00:03:00.000Z' },
        { start: '2026-01-03T00:00:00.000Z', done: '2026-01-03T00:08:00.000Z' },
      ];
      for (const [index, at] of times.entries()) {
        const id = await finishedTask(app, `Task ${index}`);
        pinEvents(config, id, { onGoing: at.start, approval: at.start, done: at.done });
      }
      // A fourth task that never started: it must not enter the sample.
      const idle = await post(app, '/api/tasks', { project: 'TaskFlow', phase: 0, title: 'Idle task' });
      expect(idle.statusCode).toBe(200);

      const res = await get(app, '/api/reporting/scrums?project=TaskFlow');
      const cycle = res.json().metrics.cycle_time;
      expect(cycle.sample).toBe(3);
      expect(cycle.sufficient).toBe(true);
      expect(cycle.median_ms).toBe(180_000);
      expect(cycle.min_ms).toBe(60_000);
      expect(cycle.max_ms).toBe(480_000);
    } finally {
      await app.close();
    }
  });

  it('leaves an unmeasured project at zero samples with null statistics', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const res = await get(app, '/api/reporting/scrums?project=Empty');
      expect(res.statusCode).toBe(200);
      const metrics = res.json().metrics;
      for (const key of [
        'cycle_time',
        'lead_time',
        'review_turnaround',
        'blocker_duration',
        'delivery_to_ack',
        'delivery_to_processed',
        'handoff_turnaround',
      ]) {
        expect(metrics[key]).toEqual({
          sample: 0,
          sufficient: false,
          median_ms: null,
          mean_ms: null,
          min_ms: null,
          max_ms: null,
        });
      }
      expect(metrics.commitment).toMatchObject({ sprints: 0, committed: 0, completion_rate: null });
      expect(metrics.definitions.cycle_time).toContain('On-going');
      expect(metrics.exclusions.length).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });

  it('counts recorded sprint outcomes for commitment', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const created = await post(app, '/api/backlog', {
        project: 'TaskFlow',
        title: 'Committed item',
        type: 'feature',
        acceptance_criteria: 'green',
      });
      const itemId = created.json().id as number;
      expect((await post(app, `/api/backlog/${itemId}/ready`, {})).statusCode).toBe(200);
      // A second item stays unfinished, so committed != completed.
      const carriedCreated = await post(app, '/api/backlog', {
        project: 'TaskFlow',
        title: 'Unfinished item',
        type: 'feature',
        acceptance_criteria: 'green',
      });
      const carriedId = carriedCreated.json().id as number;
      expect((await post(app, `/api/backlog/${carriedId}/ready`, {})).statusCode).toBe(200);
      // Schedule while the items are ready: only a ready item can be added.
      const sprint = await post(app, '/api/sprints', { project: 'TaskFlow', name: 'S1', goal: 'g' });
      const sprintId = sprint.json().id as number;
      expect((await post(app, `/api/sprints/${sprintId}/items`, { backlog_item_id: itemId })).statusCode).toBe(200);
      expect((await post(app, `/api/sprints/${sprintId}/items`, { backlog_item_id: carriedId })).statusCode).toBe(200);
      expect((await post(app, `/api/sprints/${sprintId}/start`, {})).statusCode).toBe(200);
      // A finished task linked to the item is what makes the outcome "completed".
      await finishedTask(app, 'Committed work', itemId);
      const doneRes = await post(app, `/api/backlog/${itemId}/done`, {});
      expect(doneRes.statusCode, doneRes.body).toBe(200);
      expect((await post(app, `/api/sprints/${sprintId}/complete`, {})).statusCode).toBe(200);

      const res = await get(app, '/api/reporting/scrums?project=TaskFlow');
      expect(res.json().metrics.commitment).toMatchObject({
        sprints: 1,
        sufficient: false,
        committed: 2,
        completed: 1,
        carried: 1,
        dropped: 0,
        completion_rate: 0.5,
      });
    } finally {
      await app.close();
    }
  });
});
