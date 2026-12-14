// Sprints (planning Stage 2): creation, the transition matrix, one active
// sprint per project, membership rules, carryover and history. Real SQLite;
// reads assert persisted rows, not only response bodies.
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
    { name: 'nobody', project: 'TaskFlow', session: 'ses_none' },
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
    'tok-nobody': { name: 'nobody', kind: 'agent' },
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

interface Sprint {
  id: number;
  project: string;
  number: number;
  name: string;
  goal: string | null;
  start_date: string | null;
  end_date: string | null;
  status: string;
  started_at: string | null;
  ended_at: string | null;
  carryover_to_sprint_id: number | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  item_count: number;
  outcomes: { completed: number; carried: number; dropped: number };
}

interface SprintItem {
  id: number;
  backlog_item_id: number;
  number: number;
  title: string;
  status: string;
  outcome: string | null;
  added_at: string;
  added_by: string;
  removed_at: string | null;
  removed_by: string | null;
  removed_reason: string | null;
  outcome_at: string | null;
}

const post = (app: FastifyInstance, url: string, payload: unknown, token = 'tok-human') =>
  app.inject({ method: 'POST', url, headers: auth(token), payload });

const del = (app: FastifyInstance, url: string, token = 'tok-human') =>
  app.inject({ method: 'DELETE', url, headers: auth(token) });

async function createSprint(
  app: FastifyInstance,
  payload: Record<string, unknown> = {},
  token = 'tok-human',
): Promise<Sprint> {
  const res = await post(app, '/api/sprints', { project: 'TaskFlow', name: 'Sprint', ...payload }, token);
  expect(res.statusCode).toBe(200);
  return res.json();
}

/** A backlog item in a ready state (the only state a sprint may schedule). */
async function readyItem(
  app: FastifyInstance,
  title: string,
  project = 'TaskFlow',
): Promise<{ id: number; number: number }> {
  const created = await app.inject({
    method: 'POST',
    url: '/api/backlog',
    headers: auth('tok-human'),
    payload: { project, title, type: 'feature', acceptance_criteria: 'green' },
  });
  expect(created.statusCode).toBe(200);
  const item = created.json() as { id: number; number: number };
  const ready = await post(app, `/api/backlog/${item.id}/ready`, {});
  expect(ready.statusCode).toBe(200);
  return item;
}

async function addItem(app: FastifyInstance, sprintId: number, itemId: number, token = 'tok-human') {
  return post(app, `/api/sprints/${sprintId}/items`, { backlog_item_id: itemId }, token);
}

const detail = async (app: FastifyInstance, id: number, token = 'tok-human') => {
  const res = await app.inject({ method: 'GET', url: `/api/sprints/${id}`, headers: auth(token) });
  expect(res.statusCode).toBe(200);
  return res.json() as Sprint & { items: SprintItem[] };
};

/** Read-only handle on the app database: assertions see the persisted rows. */
function rows(config: AppConfig): Database.Database {
  return new Database(config.dbPath, { readonly: true });
}

describe('sprints - create and edit', () => {
  it('creates a planned sprint from the counter and persists it', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const sprint = await createSprint(app, {
        name: 'Sprint One',
        goal: 'ship the foundation',
        start_date: '2026-01-01',
        end_date: '2026-01-14',
      });
      expect(sprint).toMatchObject({
        project: 'TaskFlow',
        number: 1,
        name: 'Sprint One',
        goal: 'ship the foundation',
        start_date: '2026-01-01',
        end_date: '2026-01-14',
        status: 'planned',
        started_at: null,
        ended_at: null,
        carryover_to_sprint_id: null,
        created_by: 'human',
        item_count: 0,
        outcomes: { completed: 0, carried: 0, dropped: 0 },
      });
      const db = rows(config);
      expect(db.prepare('SELECT project_id, number, name, goal, start_date, end_date, status FROM sprints').all()).toEqual([
        {
          project_id: expect.any(Number),
          number: 1,
          name: 'Sprint One',
          goal: 'ship the foundation',
          start_date: '2026-01-01',
          end_date: '2026-01-14',
          status: 'planned',
        },
      ]);
      expect(
        db
          .prepare('SELECT next_sprint_number FROM project_counters pc JOIN registered_projects rp ON rp.id = pc.project_id WHERE rp.name = ?')
          .get('TaskFlow'),
      ).toEqual({ next_sprint_number: 2 });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('refuses an empty name and malformed dates (400 validation_error), writing nothing', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const invalid = [
        { name: '' },
        { name: 'dates', start_date: '2026-01-01' },
        { name: 'dates', end_date: '2026-01-01' },
        { name: 'dates', start_date: '2026-01-14', end_date: '2026-01-01' },
        { name: 'dates', start_date: '2026-1-01', end_date: '2026-01-14' },
        { name: 'dates', start_date: '2026-02-30', end_date: '2026-03-01' },
      ];
      for (const payload of invalid) {
        const res = await post(app, '/api/sprints', { project: 'TaskFlow', ...payload });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe('validation_error');
      }
      const db = rows(config);
      expect(db.prepare('SELECT COUNT(*) AS n FROM sprints').get()).toEqual({ n: 0 });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('edits a planned sprint and refuses any patch on a non-planned sprint atomically', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const sprint = await createSprint(app, { name: 'Original', goal: 'old goal' });
      const patched = await app.inject({
        method: 'PATCH',
        url: `/api/sprints/${sprint.id}`,
        headers: auth('tok-human'),
        payload: { name: 'Renamed', goal: 'new goal', start_date: '2026-02-01', end_date: '2026-02-14' },
      });
      expect(patched.statusCode).toBe(200);
      expect(patched.json()).toMatchObject({
        name: 'Renamed',
        goal: 'new goal',
        start_date: '2026-02-01',
        end_date: '2026-02-14',
      });

      // Cancelling does not require a goal or an item.
      expect((await post(app, `/api/sprints/${sprint.id}/cancel`, {})).statusCode).toBe(200);
      const refused = await app.inject({
        method: 'PATCH',
        url: `/api/sprints/${sprint.id}`,
        headers: auth('tok-human'),
        payload: { name: 'Should not land', goal: 'nope' },
      });
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.code).toBe('sprint_conflict');
      // Status precedence: even an invalid payload on a non-planned sprint is
      // refused as a conflict, not a validation error.
      const invalidNonPlanned = await app.inject({
        method: 'PATCH',
        url: `/api/sprints/${sprint.id}`,
        headers: auth('tok-human'),
        payload: { name: '' },
      });
      expect(invalidNonPlanned.statusCode).toBe(409);
      expect(invalidNonPlanned.json().error.code).toBe('sprint_conflict');
      const db = rows(config);
      expect(db.prepare('SELECT name, goal, status FROM sprints WHERE id = ?').get(sprint.id)).toEqual({
        name: 'Renamed',
        goal: 'new goal',
        status: 'cancelled',
      });
      db.close();
    } finally {
      await app.close();
    }
  });
});

describe('sprints - transition matrix', () => {
  it('starts only a planned sprint with a goal and at least one scheduled item', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const noGoalItem = await readyItem(app, 'no goal item');
      const item = await readyItem(app, 'ready');

      const noGoal = await createSprint(app, { name: 'no goal' });
      await addItem(app, noGoal.id, noGoalItem.id);
      const refusedGoal = await post(app, `/api/sprints/${noGoal.id}/start`, {});
      expect(refusedGoal.statusCode).toBe(409);
      expect(refusedGoal.json().error.code).toBe('sprint_not_ready');

      const noItem = await createSprint(app, { name: 'no item', goal: 'goal' });
      const refusedItem = await post(app, `/api/sprints/${noItem.id}/start`, {});
      expect(refusedItem.statusCode).toBe(409);
      expect(refusedItem.json().error.code).toBe('sprint_not_ready');

      const ready = await createSprint(app, { name: 'ready', goal: 'goal' });
      await addItem(app, ready.id, item.id);
      const started = await post(app, `/api/sprints/${ready.id}/start`, {});
      expect(started.statusCode).toBe(200);
      expect(started.json()).toMatchObject({ status: 'active', goal: 'goal' });
      expect(started.json().started_at).toEqual(expect.any(String));

      const db = rows(config);
      expect(db.prepare('SELECT status, started_at FROM sprints WHERE id = ?').get(ready.id)).toEqual({
        status: 'active',
        started_at: expect.any(String),
      });
      db.close();

      // Re-starting an active sprint is a status conflict, not a readiness one.
      const again = await post(app, `/api/sprints/${ready.id}/start`, {});
      expect(again.statusCode).toBe(409);
      expect(again.json().error.code).toBe('sprint_conflict');
    } finally {
      await app.close();
    }
  });

  it('refuses a second active sprint in the same project (sprint_already_active)', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const itemA = await readyItem(app, 'a');
      const itemB = await readyItem(app, 'b');
      const a = await createSprint(app, { name: 'A', goal: 'goal' });
      await addItem(app, a.id, itemA.id);
      expect((await post(app, `/api/sprints/${a.id}/start`, {})).statusCode).toBe(200);

      const b = await createSprint(app, { name: 'B', goal: 'goal' });
      await addItem(app, b.id, itemB.id);
      const refused = await post(app, `/api/sprints/${b.id}/start`, {});
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.code).toBe('sprint_already_active');

      const db = rows(config);
      expect(db.prepare('SELECT status FROM sprints WHERE id = ?').get(b.id)).toEqual({ status: 'planned' });
      expect(db.prepare("SELECT COUNT(*) AS n FROM sprints WHERE status = 'active'").get()).toEqual({ n: 1 });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('completes only an active sprint and cancels a planned or active one', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const item = await readyItem(app, 'item');
      const planned = await createSprint(app, { name: 'planned', goal: 'g' });
      await addItem(app, planned.id, item.id);
      const completePlanned = await post(app, `/api/sprints/${planned.id}/complete`, {});
      expect(completePlanned.statusCode).toBe(409);
      expect(completePlanned.json().error.code).toBe('sprint_conflict');

      const cancelled = await post(app, `/api/sprints/${planned.id}/cancel`, {});
      expect(cancelled.statusCode).toBe(200);
      expect(cancelled.json()).toMatchObject({ status: 'cancelled' });
      expect(cancelled.json().ended_at).toEqual(expect.any(String));

      const cancelledAgain = await post(app, `/api/sprints/${planned.id}/cancel`, {});
      expect(cancelledAgain.statusCode).toBe(409);
      expect(cancelledAgain.json().error.code).toBe('sprint_conflict');
      const completedCancelled = await post(app, `/api/sprints/${planned.id}/complete`, {});
      expect(completedCancelled.statusCode).toBe(409);
      expect(completedCancelled.json().error.code).toBe('sprint_conflict');

      const item2 = await readyItem(app, 'item2');
      const active = await createSprint(app, { name: 'active', goal: 'g' });
      await addItem(app, active.id, item2.id);
      await post(app, `/api/sprints/${active.id}/start`, {});
      const completed = await post(app, `/api/sprints/${active.id}/complete`, {});
      expect(completed.statusCode).toBe(200);
      expect(completed.json()).toMatchObject({ status: 'completed' });
      expect(completed.json().ended_at).toEqual(expect.any(String));
      const completedAgain = await post(app, `/api/sprints/${active.id}/complete`, {});
      expect(completedAgain.statusCode).toBe(409);
      expect(completedAgain.json().error.code).toBe('sprint_conflict');
    } finally {
      await app.close();
    }
  });
});

describe('sprints - membership', () => {
  it('adds only a ready item from the same project, once, and persists the open row', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const sprint = await createSprint(app, { name: 'S', goal: 'g' });
      const open = await app.inject({
        method: 'POST',
        url: '/api/backlog',
        headers: auth('tok-human'),
        payload: { project: 'TaskFlow', title: 'open', type: 'feature' },
      });
      const openItem = open.json() as { id: number };
      const notReady = await addItem(app, sprint.id, openItem.id);
      expect(notReady.statusCode).toBe(409);
      expect(notReady.json().error.code).toBe('item_not_ready');

      const ready = await readyItem(app, 'ready');
      const added = await addItem(app, sprint.id, ready.id);
      expect(added.statusCode).toBe(200);
      expect(added.json().items).toEqual([
        expect.objectContaining({
          backlog_item_id: ready.id,
          number: ready.number,
          title: 'ready',
          status: 'ready',
          outcome: null,
        }),
      ]);
      const again = await addItem(app, sprint.id, ready.id);
      expect(again.statusCode).toBe(409);
      expect(again.json().error.code).toBe('item_already_scheduled');

      const otherReady = await readyItem(app, 'other ready', 'Other');
      const crossProject = await addItem(app, sprint.id, otherReady.id);
      expect(crossProject.statusCode).toBe(409);
      expect(crossProject.json().error.code).toBe('project_mismatch');

      const db = rows(config);
      expect(
        db.prepare('SELECT sprint_id, backlog_item_id, added_by, removed_at FROM sprint_items').all(),
      ).toEqual([
        {
          sprint_id: sprint.id,
          backlog_item_id: ready.id,
          added_by: 'human',
          removed_at: null,
        },
      ]);
      db.close();
    } finally {
      await app.close();
    }
  });

  it('removes an open membership as unscheduled/dropped and refuses a second removal', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const item = await readyItem(app, 'item');
      const sprint = await createSprint(app, { name: 'S', goal: 'g' });
      await addItem(app, sprint.id, item.id);
      const removed = await del(app, `/api/sprints/${sprint.id}/items/${item.id}`);
      expect(removed.statusCode).toBe(200);

      const db = rows(config);
      expect(
        db
          .prepare('SELECT removed_at, removed_by, removed_reason, outcome, outcome_at FROM sprint_items WHERE sprint_id = ? AND backlog_item_id = ?')
          .get(sprint.id, item.id),
      ).toEqual({
        removed_at: expect.any(String),
        removed_by: 'human',
        removed_reason: 'unscheduled',
        outcome: 'dropped',
        outcome_at: expect.any(String),
      });
      db.close();

      const twice = await del(app, `/api/sprints/${sprint.id}/items/${item.id}`);
      expect(twice.statusCode).toBe(404);
      expect(twice.json().error.code).toBe('item_not_found');
    } finally {
      await app.close();
    }
  });

  it('refuses membership writes on a terminal sprint and leaves the closed row intact', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const item = await readyItem(app, 'item');
      const sprint = await createSprint(app, { name: 'S', goal: 'g' });
      await addItem(app, sprint.id, item.id);
      await post(app, `/api/sprints/${sprint.id}/start`, {});
      await post(app, `/api/sprints/${sprint.id}/cancel`, {});

      const before = rows(config);
      const closed = before
        .prepare(
          'SELECT removed_at, removed_by, removed_reason, outcome, outcome_at FROM sprint_items WHERE sprint_id = ? AND backlog_item_id = ?',
        )
        .get(sprint.id, item.id) as Record<string, unknown>;
      before.close();
      expect(closed.removed_reason).toBe('sprint_ended');
      expect(closed.outcome).toBe('dropped');

      const add = await addItem(app, sprint.id, item.id);
      expect(add.statusCode).toBe(409);
      expect(add.json().error.code).toBe('sprint_conflict');
      const remove = await del(app, `/api/sprints/${sprint.id}/items/${item.id}`);
      expect(remove.statusCode).toBe(409);
      expect(remove.json().error.code).toBe('sprint_conflict');

      const after = rows(config);
      expect(
        after
          .prepare(
            'SELECT removed_at, removed_by, removed_reason, outcome, outcome_at FROM sprint_items WHERE sprint_id = ? AND backlog_item_id = ?',
          )
          .get(sprint.id, item.id),
      ).toEqual(closed);
      after.close();
    } finally {
      await app.close();
    }
  });

  it('refuses scheduling an item already open in another sprint and leaves both sprints intact', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const item = await readyItem(app, 'item');
      const a = await createSprint(app, { name: 'A', goal: 'g' });
      const b = await createSprint(app, { name: 'B', goal: 'g' });
      expect((await addItem(app, a.id, item.id)).statusCode).toBe(200);

      const refused = await addItem(app, b.id, item.id);
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.code).toBe('item_already_scheduled');

      const db = rows(config);
      expect(
        db
          .prepare('SELECT sprint_id, backlog_item_id, removed_at FROM sprint_items WHERE backlog_item_id = ?')
          .all(item.id),
      ).toEqual([{ sprint_id: a.id, backlog_item_id: item.id, removed_at: null }]);
      expect(db.prepare('SELECT COUNT(*) AS n FROM sprint_items WHERE sprint_id = ?').get(b.id)).toEqual({ n: 0 });
      db.close();
    } finally {
      await app.close();
    }
  });
});

describe('sprints - membership gates the backlog lifecycle', () => {
  it('refuses dropping a scheduled ready item and persists nothing', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const item = await readyItem(app, 'scheduled ready');
      const sprint = await createSprint(app, { name: 'S', goal: 'g' });
      await addItem(app, sprint.id, item.id);

      const readBefore = rows(config);
      const itemBefore = readBefore.prepare('SELECT status, updated_at FROM backlog_items WHERE id = ?').get(item.id);
      const membershipBefore = readBefore
        .prepare('SELECT removed_at FROM sprint_items WHERE backlog_item_id = ?')
        .get(item.id);
      readBefore.close();

      const refused = await post(app, `/api/backlog/${item.id}/drop`, {});
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.code).toBe('item_scheduled');

      const readAfter = rows(config);
      expect(readAfter.prepare('SELECT status, updated_at FROM backlog_items WHERE id = ?').get(item.id)).toEqual(
        itemBefore,
      );
      expect(
        readAfter.prepare('SELECT removed_at FROM sprint_items WHERE backlog_item_id = ?').get(item.id),
      ).toEqual({ removed_at: null });
      readAfter.close();

      // Once the membership is closed, the same drop succeeds.
      expect((await del(app, `/api/sprints/${sprint.id}/items/${item.id}`)).statusCode).toBe(200);
      const dropped = await post(app, `/api/backlog/${item.id}/drop`, {});
      expect(dropped.statusCode).toBe(200);
      expect(dropped.json().status).toBe('dropped');
    } finally {
      await app.close();
    }
  });

  it('refuses reopening a done+scheduled item and leaves the trio and dropped_at intact', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const item = await readyItem(app, 'scheduled done');
      const sprint = await createSprint(app, { name: 'S', goal: 'g' });
      await addItem(app, sprint.id, item.id);
      const done = await post(app, `/api/backlog/${item.id}/done`, { override_reason: 'shipped' });
      expect(done.statusCode).toBe(200);

      const readBefore = rows(config);
      const before = readBefore
        .prepare(
          'SELECT status, done_override_actor, done_override_reason, done_override_at, dropped_at, updated_at FROM backlog_items WHERE id = ?',
        )
        .get(item.id);
      readBefore.close();
      expect(before).toMatchObject({
        status: 'done',
        done_override_actor: 'human',
        done_override_reason: 'shipped',
        dropped_at: null,
      });

      const refused = await post(app, `/api/backlog/${item.id}/reopen`, {});
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.code).toBe('item_scheduled');

      const readAfter = rows(config);
      expect(
        readAfter
          .prepare(
            'SELECT status, done_override_actor, done_override_reason, done_override_at, dropped_at, updated_at FROM backlog_items WHERE id = ?',
          )
          .get(item.id),
      ).toEqual(before);
      expect(
        readAfter.prepare('SELECT removed_at FROM sprint_items WHERE backlog_item_id = ?').get(item.id),
      ).toEqual({ removed_at: null });
      readAfter.close();

      // Once the membership is closed, the reopen succeeds and clears the trio.
      expect((await del(app, `/api/sprints/${sprint.id}/items/${item.id}`)).statusCode).toBe(200);
      const reopened = await post(app, `/api/backlog/${item.id}/reopen`, {});
      expect(reopened.statusCode).toBe(200);
      expect(reopened.json()).toMatchObject({
        status: 'open',
        done_override_actor: null,
        done_override_reason: null,
        done_override_at: null,
        dropped_at: null,
      });
    } finally {
      await app.close();
    }
  });
});

describe('sprints - completion and carryover', () => {
  async function activeSprintWithTwoItems(app: FastifyInstance, config: AppConfig) {
    const done = await readyItem(app, 'will finish');
    const carried = await readyItem(app, 'will carry');
    const sprint = await createSprint(app, { name: 'closing', goal: 'g' });
    await addItem(app, sprint.id, done.id);
    await addItem(app, sprint.id, carried.id);
    await post(app, `/api/sprints/${sprint.id}/start`, {});
    const completed = await post(app, `/api/backlog/${done.id}/done`, { override_reason: 'shipped' });
    expect(completed.statusCode).toBe(200);
    void config;
    return { sprint, done, carried };
  }

  it('closes memberships with outcomes and copies carried items into a named successor', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const { sprint, done, carried } = await activeSprintWithTwoItems(app, config);
      const successor = await createSprint(app, { name: 'successor', goal: 'next' });

      const result = await post(app, `/api/sprints/${sprint.id}/complete`, {
        carryover_to_sprint_id: successor.id,
      });
      expect(result.statusCode).toBe(200);
      expect(result.json()).toMatchObject({
        status: 'completed',
        carryover_to_sprint_id: successor.id,
      });

      const closed = await detail(app, sprint.id);
      const byItem = new Map(closed.items.map((item) => [item.backlog_item_id, item]));
      expect(byItem.get(done.id)).toMatchObject({
        outcome: 'completed',
        removed_reason: 'sprint_ended',
      });
      expect(byItem.get(carried.id)).toMatchObject({
        outcome: 'carried',
        removed_reason: 'sprint_ended',
      });
      expect(closed.outcomes).toEqual({ completed: 1, carried: 1, dropped: 0 });

      const next = await detail(app, successor.id);
      expect(next.items).toEqual([
        expect.objectContaining({
          backlog_item_id: carried.id,
          number: carried.number,
          title: 'will carry',
          status: 'ready',
          outcome: null,
          removed_at: null,
        }),
      ]);

      const db = rows(config);
      // The old shape is intact and a carried item has exactly one open row.
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM sprint_items WHERE backlog_item_id = ?').get(carried.id),
      ).toEqual({ n: 2 });
      expect(
        db
          .prepare('SELECT COUNT(*) AS n FROM sprint_items WHERE backlog_item_id = ? AND removed_at IS NULL')
          .get(carried.id),
      ).toEqual({ n: 1 });
      expect(
        db
          .prepare('SELECT outcome, removed_reason FROM sprint_items WHERE sprint_id = ? AND backlog_item_id = ?')
          .get(sprint.id, carried.id),
      ).toEqual({ outcome: 'carried', removed_reason: 'sprint_ended' });
      db.close();

      // History lists the closed sprint with its outcomes.
      const list = await app.inject({
        method: 'GET',
        url: '/api/sprints?project=TaskFlow',
        headers: auth('tok-human'),
      });
      const closedSummary = (list.json() as Sprint[]).find((entry) => entry.id === sprint.id);
      expect(closedSummary).toMatchObject({
        status: 'completed',
        outcomes: { completed: 1, carried: 1, dropped: 0 },
      });
    } finally {
      await app.close();
    }
  });

  it('carries nothing when no successor is named', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const { sprint, carried } = await activeSprintWithTwoItems(app, config);
      const result = await post(app, `/api/sprints/${sprint.id}/complete`, {});
      expect(result.statusCode).toBe(200);
      expect(result.json().carryover_to_sprint_id).toBeNull();

      const db = rows(config);
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM sprint_items WHERE backlog_item_id = ?').get(carried.id),
      ).toEqual({ n: 1 });
      expect(
        db.prepare('SELECT outcome FROM sprint_items WHERE backlog_item_id = ?').get(carried.id),
      ).toEqual({ outcome: 'carried' });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('validates the carryover target: unknown, cross-project and non-planned', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const { sprint } = await activeSprintWithTwoItems(app, config);

      const unknown = await post(app, `/api/sprints/${sprint.id}/complete`, {
        carryover_to_sprint_id: 9999,
      });
      expect(unknown.statusCode).toBe(404);
      expect(unknown.json().error.code).toBe('sprint_not_found');

      const otherProject = await post(
        app,
        '/api/sprints',
        { project: 'Other', name: 'other' },
      );
      const cross = await post(app, `/api/sprints/${sprint.id}/complete`, {
        carryover_to_sprint_id: (otherProject.json() as Sprint).id,
      });
      expect(cross.statusCode).toBe(409);
      expect(cross.json().error.code).toBe('project_mismatch');

      const terminalTarget = await createSprint(app, { name: 'terminal target' });
      await post(app, `/api/sprints/${terminalTarget.id}/cancel`, {});
      const notPlanned = await post(app, `/api/sprints/${sprint.id}/complete`, {
        carryover_to_sprint_id: terminalTarget.id,
      });
      expect(notPlanned.statusCode).toBe(409);
      expect(notPlanned.json().error.code).toBe('sprint_conflict');

      // Every refusal rolled back: the sprint is still active and open.
      const db = rows(config);
      expect(db.prepare('SELECT status, ended_at FROM sprints WHERE id = ?').get(sprint.id)).toEqual({
        status: 'active',
        ended_at: null,
      });
      expect(
        db.prepare('SELECT COUNT(*) AS n FROM sprint_items WHERE sprint_id = ? AND removed_at IS NULL').get(sprint.id),
      ).toEqual({ n: 2 });
      db.close();
    } finally {
      await app.close();
    }
  });
});

describe('sprints - isolation, history and authorization', () => {
  it('keeps projects isolated on reads and membership', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const taskFlow = await createSprint(app, { name: 'TaskFlow sprint' });
      const other = await post(app, '/api/sprints', { project: 'Other', name: 'Other sprint' });
      expect(other.statusCode).toBe(200);

      const taskFlowList = await app.inject({
        method: 'GET',
        url: '/api/sprints?project=TaskFlow',
        headers: auth('tok-human'),
      });
      expect((taskFlowList.json() as Sprint[]).map((sprint) => sprint.id)).toEqual([taskFlow.id]);

      const otherList = await app.inject({
        method: 'GET',
        url: '/api/sprints?project=Other',
        headers: auth('tok-human'),
      });
      expect((otherList.json() as Sprint[]).map((sprint) => sprint.id)).toEqual([
        (other.json() as Sprint).id,
      ]);

      // A TaskFlow member cannot read an Other sprint, even with `read`.
      const crossRead = await app.inject({
        method: 'GET',
        url: `/api/sprints/${(other.json() as Sprint).id}`,
        headers: auth('tok-dev'),
      });
      expect(crossRead.statusCode).toBe(403);
      expect(crossRead.json().error.code).toBe('project_forbidden');

      // The Other scrum-master may create its own sprint.
      const allowed = await post(app, '/api/sprints', { project: 'Other', name: 'SM sprint' }, 'tok-sm-other');
      expect(allowed.statusCode).toBe(200);
      const denied = await post(app, '/api/sprints', { project: 'TaskFlow', name: 'wrong' }, 'tok-sm-other');
      expect(denied.statusCode).toBe(403);
      expect(denied.json().error.code).toBe('project_forbidden');
    } finally {
      await app.close();
    }
  });

  it('requires read for reads and plan for every write', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const item = await readyItem(app, 'item');
      const sprint = await createSprint(app, { name: 'S', goal: 'g' });
      await addItem(app, sprint.id, item.id);

      // A role-less agent has no capabilities at all.
      const noRead = await app.inject({
        method: 'GET',
        url: '/api/sprints?project=TaskFlow',
        headers: auth('tok-nobody'),
      });
      expect(noRead.statusCode).toBe(403);
      expect(noRead.json().error.code).toBe('missing_capability');

      const writes = [
        { method: 'POST' as const, url: '/api/sprints', payload: { project: 'TaskFlow', name: 'x' } },
        { method: 'PATCH' as const, url: `/api/sprints/${sprint.id}`, payload: { name: 'x' } },
        { method: 'POST' as const, url: `/api/sprints/${sprint.id}/start`, payload: {} },
        { method: 'POST' as const, url: `/api/sprints/${sprint.id}/complete`, payload: {} },
        { method: 'POST' as const, url: `/api/sprints/${sprint.id}/cancel`, payload: {} },
        { method: 'POST' as const, url: `/api/sprints/${sprint.id}/items`, payload: { backlog_item_id: item.id } },
        { method: 'DELETE' as const, url: `/api/sprints/${sprint.id}/items/${item.id}` },
      ];
      for (const token of ['tok-dev', 'tok-coord']) {
        for (const request of writes) {
          const res = await app.inject({ ...request, headers: auth(token) });
          expect(res.statusCode).toBe(403);
          expect(res.json().error.code).toBe('missing_capability');
        }
      }

      // The plan roles keep the read path.
      for (const token of ['tok-sm', 'tok-human', 'tok-boss']) {
        const res = await app.inject({
          method: 'GET',
          url: `/api/sprints/${sprint.id}`,
          headers: auth(token),
        });
        expect(res.statusCode).toBe(200);
      }
    } finally {
      await app.close();
    }
  });

  it('blocks project removal while a sprint exists', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      await createSprint(app, { name: 'keep me' });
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
      expect(res.json().error.details).toEqual({ backlogItems: 0, sprints: 1 });
      const db = rows(config);
      expect(db.prepare('SELECT COUNT(*) AS n FROM sprints').get()).toEqual({ n: 1 });
      db.close();
    } finally {
      await app.close();
    }
  });

  it('refuses unknown sprints and a missing project query', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const missing = await app.inject({
        method: 'GET',
        url: '/api/sprints',
        headers: auth('tok-human'),
      });
      expect(missing.statusCode).toBe(400);
      expect(missing.json().error.code).toBe('validation_error');
      const unknownProject = await app.inject({
        method: 'GET',
        url: '/api/sprints?project=Nope',
        headers: auth('tok-human'),
      });
      expect(unknownProject.statusCode).toBe(404);
      expect(unknownProject.json().error.code).toBe('project_not_found');
      const unknownSprint = await app.inject({
        method: 'GET',
        url: '/api/sprints/9999',
        headers: auth('tok-human'),
      });
      expect(unknownSprint.statusCode).toBe(404);
      expect(unknownSprint.json().error.code).toBe('sprint_not_found');
    } finally {
      await app.close();
    }
  });

  it('pages newest and oldest with a (created_at, id) cursor over sprints sharing a timestamp', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const created: number[] = [];
      for (let index = 1; index <= 4; index += 1) {
        const res = await post(app, '/api/sprints', {
          project: 'TaskFlow',
          name: `S${index}`,
          goal: 'g',
        });
        expect(res.statusCode).toBe(200);
        created.push((res.json() as { id: number }).id);
      }
      // Force one shared created_at: the pair cursor must not repeat or skip.
      const raw = new Database(config.dbPath);
      raw.prepare('UPDATE sprints SET created_at = ?').run('2026-12-01T00:00:00.000Z');
      raw.close();
      const tie = '2026-12-01T00:00:00.000Z';
      const list = async (query: string): Promise<number[]> => {
        const res = await app.inject({
          method: 'GET',
          url: `/api/sprints?project=TaskFlow&${query}`,
          headers: auth('tok-human'),
        });
        expect(res.statusCode).toBe(200);
        return (res.json() as Array<{ id: number }>).map((sprint) => sprint.id);
      };

      expect(await list('sort=newest&limit=2')).toEqual([created[3]!, created[2]!]);
      expect(
        await list(
          `sort=newest&limit=2&after_created_at=${encodeURIComponent(tie)}&after_id=${created[2]!}`,
        ),
      ).toEqual([created[1]!, created[0]!]);
      expect(await list('sort=oldest&limit=2')).toEqual([created[0]!, created[1]!]);
      expect(
        await list(
          `sort=oldest&limit=2&after_created_at=${encodeURIComponent(tie)}&after_id=${created[1]!}`,
        ),
      ).toEqual([created[2]!, created[3]!]);

      // Half of the pair is refused, in both directions.
      for (const query of [
        `sort=newest&after_id=${created[0]!}`,
        `sort=oldest&after_created_at=${encodeURIComponent(tie)}`,
      ]) {
        const res = await app.inject({
          method: 'GET',
          url: `/api/sprints?project=TaskFlow&${query}`,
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
      const created: Array<{ id: number; number: number }> = [];
      for (let index = 1; index <= 3; index += 1) {
        const res = await post(app, '/api/sprints', {
          project: 'TaskFlow',
          name: `S${index}`,
          goal: 'g',
        });
        expect(res.statusCode).toBe(200);
        created.push(res.json() as { id: number; number: number });
      }

      const plain = await app.inject({
        method: 'GET',
        url: '/api/sprints?project=TaskFlow',
        headers: auth('tok-human'),
      });
      expect(plain.statusCode).toBe(200);
      const sprints = plain.json() as Array<Record<string, unknown>>;
      // Today's shape: a bare array in number ASC order, with today's keys.
      expect(Array.isArray(sprints)).toBe(true);
      expect(sprints.map((sprint) => sprint.number)).toEqual([1, 2, 3]);
      expect(Object.keys(sprints[0]!).sort()).toEqual(
        [
          'carryover_to_sprint_id',
          'created_at',
          'created_by',
          'end_date',
          'ended_at',
          'goal',
          'id',
          'item_count',
          'name',
          'number',
          'outcomes',
          'project',
          'start_date',
          'started_at',
          'status',
          'updated_at',
        ].sort(),
      );

      // Byte-for-byte: the no-parameter call equals the bounded default window.
      const explicit = await app.inject({
        method: 'GET',
        url: '/api/sprints?project=TaskFlow&limit=100',
        headers: auth('tok-human'),
      });
      expect(explicit.statusCode).toBe(200);
      expect(sprints).toEqual(explicit.json() as Array<Record<string, unknown>>);
      // limit alone bounds the number ASC order.
      const bounded = await app.inject({
        method: 'GET',
        url: '/api/sprints?project=TaskFlow&limit=2',
        headers: auth('tok-human'),
      });
      expect((bounded.json() as Array<{ id: number }>).map((sprint) => sprint.id)).toEqual([
        created[0]!.id,
        created[1]!.id,
      ]);
    } finally {
      await app.close();
    }
  });
});

describe('sprints - list filters', () => {
  interface FilterSpec {
    name: string;
    goal: string | null;
    status: 'planned' | 'active' | 'completed' | 'cancelled';
    carried?: number;
    dropped?: number;
  }

  // Created oldest to newest (#1..#7): completed carried, completed clean,
  // cancelled dropped, completed carried, planned clean, completed clean,
  // active clean. Search matches both name and goal, case-insensitively.
  const SPECS: FilterSpec[] = [
    { name: 'Alpha report', goal: 'first', status: 'completed', carried: 1 },
    { name: 'Beta report', goal: 'ALPHA target', status: 'completed' },
    { name: 'Gamma alpha', goal: null, status: 'cancelled', dropped: 1 },
    { name: 'Delta', goal: 'alpha combos', status: 'completed', carried: 1 },
    { name: 'Epsilon', goal: 'other', status: 'planned' },
    { name: 'Zeta', goal: 'last', status: 'completed' },
    { name: 'Eta', goal: null, status: 'active' },
  ];

  async function seed(app: FastifyInstance, config: AppConfig): Promise<void> {
    const item = await readyItem(app, 'History item');
    const raw = new Database(config.dbPath);
    try {
      for (let index = 0; index < SPECS.length; index += 1) {
        const spec = SPECS[index]!;
        const sprint = await createSprint(app, { name: spec.name, goal: spec.goal });
        const ts = `2026-12-0${index + 1}T00:00:00.000Z`;
        const closed = raw.prepare(
          `INSERT INTO sprint_items
            (sprint_id, backlog_item_id, added_at, added_by, removed_at, removed_by, removed_reason, outcome, outcome_at)
           VALUES (?, ?, ?, 'human', ?, 'human', 'sprint_ended', ?, ?)`,
        );
        for (let n = 0; n < (spec.carried ?? 0); n += 1) {
          closed.run(sprint.id, item.id, ts, ts, 'carried', ts);
        }
        for (let n = 0; n < (spec.dropped ?? 0); n += 1) {
          closed.run(sprint.id, item.id, ts, ts, 'dropped', ts);
        }
        raw
          .prepare('UPDATE sprints SET status = ?, created_at = ?, updated_at = ? WHERE id = ?')
          .run(spec.status, ts, ts, sprint.id);
      }
    } finally {
      raw.close();
    }
  }

  interface Listed {
    id: number;
    name: string;
    created_at: string;
  }

  const list = async (app: FastifyInstance, query: string) => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/sprints?project=TaskFlow${query === '' ? '' : `&${query}`}`,
      headers: auth('tok-human'),
    });
    expect(res.statusCode).toBe(200);
    return res.json() as Listed[];
  };

  const names = (rows: Listed[]): string[] => rows.map((row) => row.name);

  it('filters by status additively and combines status, outcome, search and sort across pages', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      await seed(app, config);

      // No filter keeps the full number ASC list.
      expect(names(await list(app, ''))).toEqual(SPECS.map((spec) => spec.name));

      // Status alone, on the untouched ordering.
      expect(names(await list(app, 'status=planned'))).toEqual(['Epsilon']);
      expect(names(await list(app, 'status=active'))).toEqual(['Eta']);
      expect(names(await list(app, 'status=completed'))).toEqual([
        'Alpha report',
        'Beta report',
        'Delta',
        'Zeta',
      ]);
      expect(names(await list(app, 'status=cancelled'))).toEqual(['Gamma alpha']);

      // Outcome holds across keyset pages: carried newest first is Delta, then
      // Alpha report; a clean row in between never consumes a page slot.
      const carried1 = await list(app, 'sort=newest&limit=1&outcome=carried');
      expect(names(carried1)).toEqual(['Delta']);
      const carried2 = await list(
        app,
        `sort=newest&limit=1&outcome=carried&after_created_at=${encodeURIComponent(carried1[0]!.created_at)}&after_id=${carried1[0]!.id}`,
      );
      expect(names(carried2)).toEqual(['Alpha report']);
      const carried3 = await list(
        app,
        `sort=newest&limit=1&outcome=carried&after_created_at=${encodeURIComponent(carried2[0]!.created_at)}&after_id=${carried2[0]!.id}`,
      );
      expect(names(carried3)).toEqual([]);

      expect(names(await list(app, 'outcome=dropped'))).toEqual(['Gamma alpha']);
      const cleanNewest = await list(app, 'sort=newest&limit=2&outcome=clean');
      expect(names(cleanNewest)).toEqual(['Eta', 'Zeta']);

      // Search matches name and goal case-insensitively across pages.
      const search1 = await list(app, 'sort=newest&limit=1&search=alpha');
      expect(names(search1)).toEqual(['Delta']);
      const search2 = await list(
        app,
        `sort=newest&limit=1&search=alpha&after_created_at=${encodeURIComponent(search1[0]!.created_at)}&after_id=${search1[0]!.id}`,
      );
      expect(names(search2)).toEqual(['Gamma alpha']);
      const search3 = await list(
        app,
        `sort=newest&limit=1&search=alpha&after_created_at=${encodeURIComponent(search2[0]!.created_at)}&after_id=${search2[0]!.id}`,
      );
      expect(names(search3)).toEqual(['Beta report']);
      const search4 = await list(
        app,
        `sort=newest&limit=1&search=alpha&after_created_at=${encodeURIComponent(search3[0]!.created_at)}&after_id=${search3[0]!.id}`,
      );
      expect(names(search4)).toEqual(['Alpha report']);

      // Filters combine with each other and with the sort.
      expect(
        names(await list(app, 'status=completed&outcome=clean&search=alpha&sort=oldest&limit=1')),
      ).toEqual(['Beta report']);
      const combined1 = await list(
        app,
        'status=completed&outcome=carried&search=alpha&sort=newest&limit=1',
      );
      expect(names(combined1)).toEqual(['Delta']);
      const combined2 = await list(
        app,
        `status=completed&outcome=carried&search=alpha&sort=newest&limit=1&after_created_at=${encodeURIComponent(combined1[0]!.created_at)}&after_id=${combined1[0]!.id}`,
      );
      expect(names(combined2)).toEqual(['Alpha report']);

      // Unknown status/outcome values are refused, not silently ignored.
      for (const query of ['status=bogus', 'outcome=bogus', 'search=']) {
        const res = await app.inject({
          method: 'GET',
          url: `/api/sprints?project=TaskFlow&${query}`,
          headers: auth('tok-human'),
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe('validation_error');
      }
    } finally {
      await app.close();
    }
  });
});
