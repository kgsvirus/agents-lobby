// Pooled reporting metrics: metricsFor(projects) over a list of registered
// projects. Single-project output must stay identical to scrums(project)
// .metrics; the pooled read sums samples, sums commitment totals and takes the
// median over the UNION of intervals. Real SQLite via the app's routes for
// seeding; the repository/service are exercised directly.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/infrastructure/config/index.js';
import { ReportingService } from '../src/modules/reporting/application/reporting-service.js';
import { ReportingRepository } from '../src/modules/reporting/infrastructure/reporting-repository.js';
import { fakeOpenCode } from './chat-fakes.js';
import { issuePassVerdict, makeConfig, registerProject, tempDir } from './helpers.js';

const REGISTRY = {
  serverUrl: 'http://localhost:4096',
  boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
  agents: [
    {
      name: 'qa',
      project: 'Pool-A',
      projects: ['Pool-A', 'Pool-B'],
      session: 'ses_qa',
      role: 'qa-reviewer',
    },
  ],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-boss': { name: 'boss', kind: 'boss' },
    'tok-qa': { name: 'qa', kind: 'agent' },
  },
};

const PROJECTS = ['Pool-A', 'Pool-B'];

async function setupApp(): Promise<{ app: FastifyInstance; config: AppConfig }> {
  const dir = tempDir();
  const registryPath = `${dir}/agents.json`;
  writeFileSync(registryPath, JSON.stringify(REGISTRY));
  const projectsDir = `${dir}/projects`;
  for (const name of [...PROJECTS, 'Empty']) {
    mkdirSync(`${projectsDir}/${name}`, { recursive: true });
  }
  const peerAuthFile = `${dir}/peer-auth.json`;
  writeFileSync(peerAuthFile, JSON.stringify({ tokens: PEER_AUTH.tokens }));
  const config = makeConfig(
    dir,
    { LOBBY_REGISTRY_PATH: registryPath, LOBBY_PROJECTS_DIR: projectsDir },
    `${dir}/server.auth.json`,
    peerAuthFile,
  );
  const app = buildApp(config, { opencode: fakeOpenCode().integration });
  for (const name of [...PROJECTS, 'Empty']) {
    await registerProject(app, name, join(projectsDir, name));
  }
  return { app, config };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const post = (app: FastifyInstance, url: string, payload: unknown, token = 'tok-human') =>
  app.inject({ method: 'POST', url, headers: auth(token), payload });
const patch = (app: FastifyInstance, url: string, payload: unknown, token = 'tok-human') =>
  app.inject({ method: 'PATCH', url, headers: auth(token), payload });

/** A task taken from To do to Done (with verdict + approval), like the
 *  metrics fixtures, but project-parameterized for pooling. */
async function finishedTask(
  app: FastifyInstance,
  project: string,
  title: string,
  backlogItemId?: number,
): Promise<number> {
  const id = backlogItemId ?? (await post(app, '/api/tasks', { project, phase: 0, title })).json()
    .id as number;
  expect(
    (await post(app, `/api/tasks/${id}/move`, { to_status: 'On-going', expected_status: 'To do' }))
      .statusCode,
  ).toBe(200);
  expect(
    (
      await post(app, `/api/tasks/${id}/move`, {
        to_status: 'Ready for testing',
        expected_status: 'On-going',
        note: 'handoff',
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await post(app, `/api/tasks/${id}/move`, {
        to_status: 'Testing',
        expected_status: 'Ready for testing',
      })
    ).statusCode,
  ).toBe(200);
  expect((await patch(app, `/api/tasks/${id}`, { implementation_ref: 'abc1234' })).statusCode).toBe(200);
  const verdictId = await issuePassVerdict(app, id);
  expect(
    (
      await post(app, `/api/tasks/${id}/move`, {
        to_status: 'For approval',
        expected_status: 'Testing',
        note: 'handoff',
      })
    ).statusCode,
  ).toBe(200);
  expect(
    (
      await post(app, `/api/tasks/${id}/approvals`, { decision: 'approved', verdict_id: verdictId }, 'tok-boss')
    ).statusCode,
  ).toBe(200);
  expect(
    (await post(app, `/api/tasks/${id}/move`, { to_status: 'Done', expected_status: 'For approval' }))
      .statusCode,
  ).toBe(200);
  return id;
}

/** Pin a task's move events to fixed timestamps so the cycle interval is exact. */
function pinEvents(
  config: AppConfig,
  taskId: number,
  at: { onGoing: string; approval: string; done: string },
): void {
  const db = new Database(config.dbPath);
  db.prepare(
    "UPDATE task_events SET ts = ? WHERE task_id = ? AND kind = 'moved' AND new_value = 'On-going'",
  ).run(at.onGoing, taskId);
  db.prepare(
    "UPDATE task_events SET ts = ? WHERE task_id = ? AND kind = 'moved' AND new_value = 'For approval'",
  ).run(at.approval, taskId);
  db.prepare(
    "UPDATE task_events SET ts = ? WHERE task_id = ? AND kind = 'moved' AND new_value = 'Done'",
  ).run(at.done, taskId);
  db.close();
}

/** One terminal sprint with a completed item and a carried (unfinished) one.
 *  Returns the finished task's id so the test can pin its move events. */
async function closedSprint(
  app: FastifyInstance,
  project: string,
  name: string,
): Promise<number> {
  const created = await post(app, '/api/backlog', {
    project,
    title: `${name} committed item`,
    type: 'feature',
    acceptance_criteria: 'green',
  });
  const itemId = created.json().id as number;
  expect((await post(app, `/api/backlog/${itemId}/ready`, {})).statusCode).toBe(200);
  const carriedCreated = await post(app, '/api/backlog', {
    project,
    title: `${name} unfinished item`,
    type: 'feature',
    acceptance_criteria: 'green',
  });
  const carriedId = carriedCreated.json().id as number;
  expect((await post(app, `/api/backlog/${carriedId}/ready`, {})).statusCode).toBe(200);
  const sprint = await post(app, '/api/sprints', { project, name, goal: 'g' });
  const sprintId = sprint.json().id as number;
  expect((await post(app, `/api/sprints/${sprintId}/items`, { backlog_item_id: itemId })).statusCode).toBe(200);
  expect(
    (await post(app, `/api/sprints/${sprintId}/items`, { backlog_item_id: carriedId })).statusCode,
  ).toBe(200);
  expect((await post(app, `/api/sprints/${sprintId}/start`, {})).statusCode).toBe(200);
  const taskId = await finishedTask(app, project, `${name} committed work`, itemId);
  expect((await post(app, `/api/backlog/${itemId}/done`, {})).statusCode).toBe(200);
  expect((await post(app, `/api/sprints/${sprintId}/complete`, {})).statusCode).toBe(200);
  return taskId;
}

function reporting(config: AppConfig): {
  store: ReportingRepository;
  service: ReportingService;
} {
  const db = new Database(config.dbPath);
  const store = new ReportingRepository(db);
  const service = new ReportingService({
    store,
    listProjects: async () =>
      db.prepare('SELECT id, name FROM registered_projects').all() as Array<{
        id: number;
        name: string;
      }>,
  });
  return { store, service };
}

describe('metricsFor: pooled reporting metrics', () => {
  it('single project: identical to the previous scrums(project).metrics', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const { store, service } = reporting(config);
      expect(service.metricsFor(['Pool-A'])).toEqual(store.scrums('Pool-A').metrics);
      expect(service.metricsFor(['Pool-B'])).toEqual(store.scrums('Pool-B').metrics);
    } finally {
      await app.close();
    }
  });

  it('pools samples as a sum, sums commitment totals and takes the union median', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      // Pool-A: 100 s, 600 s and a sprint task at 500 s. Pool-B: 200 s and a
      // sprint task at 300 s. Each project's own median differs from the pooled
      // one, and Pool-A alone is already sufficient - the pooled read must be
      // the union, not one project's numbers.
      const first = await finishedTask(app, 'Pool-A', 'A task one');
      pinEvents(config, first, {
        onGoing: '2026-01-01T00:00:00.000Z',
        approval: '2026-01-01T00:00:30.000Z',
        done: '2026-01-01T00:01:40.000Z',
      });
      const second = await finishedTask(app, 'Pool-A', 'A task two');
      pinEvents(config, second, {
        onGoing: '2026-01-02T00:00:00.000Z',
        approval: '2026-01-02T00:05:00.000Z',
        done: '2026-01-02T00:10:00.000Z',
      });
      const third = await finishedTask(app, 'Pool-B', 'B task one');
      pinEvents(config, third, {
        onGoing: '2026-01-03T00:00:00.000Z',
        approval: '2026-01-03T00:02:00.000Z',
        done: '2026-01-03T00:03:20.000Z',
      });
      const sprintTaskA = await closedSprint(app, 'Pool-A', 'S1');
      pinEvents(config, sprintTaskA, {
        onGoing: '2026-01-04T00:00:00.000Z',
        approval: '2026-01-04T00:04:00.000Z',
        done: '2026-01-04T00:08:20.000Z',
      });
      const sprintTaskB = await closedSprint(app, 'Pool-B', 'S1');
      pinEvents(config, sprintTaskB, {
        onGoing: '2026-01-05T00:00:00.000Z',
        approval: '2026-01-05T00:02:00.000Z',
        done: '2026-01-05T00:05:00.000Z',
      });

      const { store, service } = reporting(config);
      const pooled = service.metricsFor(['Pool-A', 'Pool-B']);
      expect(pooled.cycle_time).toEqual({
        sample: 5,
        sufficient: true,
        median_ms: 300_000,
        mean_ms: 340_000,
        min_ms: 100_000,
        max_ms: 600_000,
      });
      // Pooling, not adding medians: the per-project numbers differ.
      expect(store.scrums('Pool-A').metrics.cycle_time).toMatchObject({
        sample: 3,
        median_ms: 500_000,
      });
      expect(store.scrums('Pool-B').metrics.cycle_time).toMatchObject({
        sample: 2,
        median_ms: 250_000,
      });
      expect(pooled.review_turnaround.sample).toBe(5);
      expect(pooled.commitment).toEqual({
        sprints: 2,
        sufficient: false,
        committed: 4,
        completed: 2,
        carried: 2,
        dropped: 0,
        completion_rate: 0.5,
      });
    } finally {
      await app.close();
    }
  });

  it('empty list: zero samples, insufficient, null statistics, no error', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const { service } = reporting(config);
      const empty = service.metricsFor([]);
      expect(empty.min_sample).toBe(3);
      for (const key of [
        'cycle_time',
        'lead_time',
        'review_turnaround',
        'blocker_duration',
        'delivery_to_ack',
        'delivery_to_processed',
        'handoff_turnaround',
      ]) {
        expect(empty[key as keyof typeof empty]).toEqual({
          sample: 0,
          sufficient: false,
          median_ms: null,
          mean_ms: null,
          min_ms: null,
          max_ms: null,
        });
      }
      expect(empty.commitment).toEqual({
        sprints: 0,
        sufficient: false,
        committed: 0,
        completed: 0,
        carried: 0,
        dropped: 0,
        completion_rate: null,
      });
    } finally {
      await app.close();
    }
  });

  it('a repeated project name is counted once', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const first = await finishedTask(app, 'Pool-A', 'A task one');
      pinEvents(config, first, {
        onGoing: '2026-01-01T00:00:00.000Z',
        approval: '2026-01-01T00:00:30.000Z',
        done: '2026-01-01T00:01:00.000Z',
      });
      const { service } = reporting(config);
      expect(service.metricsFor(['Pool-A', 'Pool-A']).cycle_time.sample).toBe(1);
    } finally {
      await app.close();
    }
  });
});
