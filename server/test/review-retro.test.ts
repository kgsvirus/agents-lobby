// Sprint review/retrospective (0015): terminal-only, one immutable record each,
// retro actions mutable and delete-protected, and the link-to-backlog-once path.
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
    { name: 'sm', project: 'TaskFlow', session: 'ses_sm', role: 'scrum-master' },
    { name: 'sm-other', project: 'Other', session: 'ses_smo', role: 'scrum-master' },
  ],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-boss': { name: 'boss', kind: 'boss' },
    'tok-qa': { name: 'qa', kind: 'agent' },
    'tok-dev': { name: 'dev', kind: 'agent' },
    'tok-sm': { name: 'sm', kind: 'agent' },
    'tok-sm-other': { name: 'sm-other', kind: 'agent' },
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

async function terminalSprint(app: FastifyInstance, project = 'TaskFlow', token = 'tok-human'): Promise<number> {
  const created = await post(app, '/api/sprints', { project, name: 'S', goal: 'g' }, token);
  expect(created.statusCode).toBe(200);
  const id = (created.json() as { id: number }).id;
  const cancelled = await post(app, `/api/sprints/${id}/cancel`, {}, token);
  expect(cancelled.statusCode).toBe(200);
  return id;
}

const reviewBody = {
  outcome: 'shipped',
  completed_summary: 'all of it',
  incomplete_summary: 'nothing',
  stakeholder_feedback: 'good',
  review_date: '2026-12-01',
  participants: ['human', 'qa'],
};

const retroBody = { went_well: 'focus', did_not_go_well: 'latency' };

function direct(config: AppConfig): Database.Database {
  return new Database(config.dbPath);
}

describe('sprint review', () => {
  it('is terminal-only, unique and readable', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const planned = (await post(app, '/api/sprints', { project: 'TaskFlow', name: 'planned', goal: 'g' })).json() as {
        id: number;
      };
      const early = await post(app, `/api/sprints/${planned.id}/review`, reviewBody);
      expect(early.statusCode).toBe(409);
      expect(early.json().error.code).toBe('sprint_not_terminal');

      const id = await terminalSprint(app);
      const empty = await get(app, `/api/sprints/${id}/review`);
      expect(empty.statusCode).toBe(200);
      expect(empty.body).toBe('null');
      const emptyRetro = await get(app, `/api/sprints/${id}/retro`);
      expect(emptyRetro.json()).toEqual({ retro: null, actions: [] });

      const created = await post(app, `/api/sprints/${id}/review`, reviewBody);
      expect(created.statusCode).toBe(200);
      expect(created.json()).toMatchObject({
        sprint_id: id,
        outcome: 'shipped',
        completed_summary: 'all of it',
        incomplete_summary: 'nothing',
        stakeholder_feedback: 'good',
        review_date: '2026-12-01',
        participants: ['human', 'qa'],
        author: 'human',
      });

      const read = await get(app, `/api/sprints/${id}/review`);
      expect(read.statusCode).toBe(200);
      expect(read.json()).toMatchObject({ id: created.json().id, participants: ['human', 'qa'] });

      const duplicate = await post(app, `/api/sprints/${id}/review`, reviewBody);
      expect(duplicate.statusCode).toBe(409);
      expect(duplicate.json().error.code).toBe('review_exists');
    } finally {
      await app.close();
    }
  });

  it('refuses an invalid date, empty summary and unknown participant', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const id = await terminalSprint(app);
      for (const body of [
        { ...reviewBody, review_date: '2026-13-01' },
        { ...reviewBody, outcome: '  ' },
        { ...reviewBody, participants: ['nobody'] },
      ]) {
        const res = await post(app, `/api/sprints/${id}/review`, body);
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe('validation_error');
      }
    } finally {
      await app.close();
    }
  });

  it('is immutable and delete-protected (T6/T8)', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const id = await terminalSprint(app);
      const created = await post(app, `/api/sprints/${id}/review`, reviewBody);
      const raw = direct(config);
      expect(() => raw.prepare('UPDATE sprint_reviews SET outcome = ? WHERE id = ?').run('x', created.json().id)).toThrow();
      expect(() => raw.prepare('DELETE FROM sprint_reviews WHERE id = ?').run(created.json().id)).toThrow();
      // The participants CHECK is structural.
      expect(() =>
        raw
          .prepare(
            "INSERT INTO sprint_reviews (sprint_id, outcome, completed_summary, incomplete_summary, review_date, participants_json, author, created_at) VALUES (999, 'o', 'c', 'i', '2026-12-01', 'not-json', 'human', 't')",
          )
          .run(),
      ).toThrow();
      raw.close();
    } finally {
      await app.close();
    }
  });

  it('requires plan to write and membership to read', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const id = await terminalSprint(app);
      const noPlan = await post(app, `/api/sprints/${id}/review`, reviewBody, 'tok-dev');
      expect(noPlan.statusCode).toBe(403);
      expect(noPlan.json().error.code).toBe('missing_capability');

      const other = await terminalSprint(app, 'Other', 'tok-human');
      const cross = await get(app, `/api/sprints/${other}/review`, 'tok-dev');
      expect(cross.statusCode).toBe(403);
      expect(cross.json().error.code).toBe('project_forbidden');
    } finally {
      await app.close();
    }
  });
});

describe('sprint retrospective', () => {
  it('is terminal-only, unique and readable', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const planned = (await post(app, '/api/sprints', { project: 'TaskFlow', name: 'planned', goal: 'g' })).json() as {
        id: number;
      };
      expect((await post(app, `/api/sprints/${planned.id}/retro`, retroBody)).statusCode).toBe(409);

      const id = await terminalSprint(app);
      const created = await post(app, `/api/sprints/${id}/retro`, retroBody);
      expect(created.statusCode).toBe(200);
      expect(created.json()).toMatchObject({ sprint_id: id, went_well: 'focus', did_not_go_well: 'latency', author: 'human' });

      const read = await get(app, `/api/sprints/${id}/retro`);
      expect(read.statusCode).toBe(200);
      expect(read.json()).toMatchObject({ retro: { id: created.json().id }, actions: [] });

      const duplicate = await post(app, `/api/sprints/${id}/retro`, retroBody);
      expect(duplicate.statusCode).toBe(409);
      expect(duplicate.json().error.code).toBe('retro_exists');
    } finally {
      await app.close();
    }
  });

  it('protects the retrospective record (T6/T8)', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const id = await terminalSprint(app);
      const created = await post(app, `/api/sprints/${id}/retro`, retroBody);
      const raw = direct(config);
      expect(() => raw.prepare('UPDATE sprint_retrospectives SET went_well = ? WHERE id = ?').run('x', created.json().id)).toThrow();
      expect(() => raw.prepare('DELETE FROM sprint_retrospectives WHERE id = ?').run(created.json().id)).toThrow();
      raw.close();
    } finally {
      await app.close();
    }
  });

  it('creates actions and changes status', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const id = await terminalSprint(app);
      const unknownOwner = await post(app, `/api/sprints/${id}/retro/actions`, { text: 'x', owner: 'nobody' });
      expect(unknownOwner.statusCode).toBe(400);
      expect(unknownOwner.json().error.code).toBe('validation_error');

      const created = await post(app, `/api/sprints/${id}/retro/actions`, { text: 'Improve tests', owner: 'qa' });
      expect(created.statusCode).toBe(200);
      expect(created.json()).toMatchObject({
        sprint_id: id,
        text: 'Improve tests',
        owner: 'qa',
        status: 'open',
        backlog_item_id: null,
      });

      const changed = await patch(app, `/api/sprints/${id}/retro/actions/${created.json().id}`, {
        status: 'in_progress',
      });
      expect(changed.statusCode).toBe(200);
      expect(changed.json().status).toBe('in_progress');
      const invalid = await patch(app, `/api/sprints/${id}/retro/actions/${created.json().id}`, {
        status: 'nope',
      });
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json().error.code).toBe('validation_error');

      const raw = direct(config);
      // #8 / 0020: T11 no longer aborts a delete; the audited route is the
      // deletion path (see the delete test below). The status update is what
      // this test pins here.
      expect(
        raw.prepare('SELECT status FROM sprint_retro_actions WHERE id = ?').get(created.json().id),
      ).toEqual({ status: 'in_progress' });
      raw.close();

      const listed = (await get(app, `/api/sprints/${id}/retro`)).json() as { actions: Array<Record<string, unknown>> };
      expect(listed.actions).toEqual([
        expect.objectContaining({ text: 'Improve tests', owner: 'qa', status: 'in_progress' }),
      ]);
    } finally {
      await app.close();
    }
  });

  it('creates one backlog item from an action, once', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const id = await terminalSprint(app);
      const action = (await post(app, `/api/sprints/${id}/retro/actions`, { text: 'Add metrics', owner: 'qa' })).json() as {
        id: number;
      };

      const before = direct(config);
      const countBefore = (before.prepare('SELECT COUNT(*) AS n FROM backlog_items').get() as { n: number }).n;
      before.close();

      const linked = await post(app, `/api/sprints/${id}/retro/actions/${action.id}/backlog`, {});
      expect(linked.statusCode).toBe(200);
      expect(linked.json().action).toMatchObject({ id: action.id, backlog_item_id: linked.json().item.id });
      expect(linked.json().item).toMatchObject({ title: 'Add metrics', status: 'open', type: 'feature' });

      const second = await post(app, `/api/sprints/${id}/retro/actions/${action.id}/backlog`, {});
      expect(second.statusCode).toBe(409);
      expect(second.json().error.code).toBe('action_already_linked');

      const after = direct(config);
      expect((after.prepare('SELECT COUNT(*) AS n FROM backlog_items').get() as { n: number }).n).toBe(
        countBefore + 1,
      );
      expect(
        after.prepare('SELECT backlog_item_id FROM sprint_retro_actions WHERE id = ?').get(action.id),
      ).toEqual({ backlog_item_id: linked.json().item.id });
      after.close();
    } finally {
      await app.close();
    }
  });

  it('deletes an action, keeps its backlog item and publishes the deletion', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const id = await terminalSprint(app);
      const review = await post(app, `/api/sprints/${id}/review`, reviewBody);
      expect(review.statusCode).toBe(200);
      const retro = await post(app, `/api/sprints/${id}/retro`, retroBody);
      expect(retro.statusCode).toBe(200);
      const published: Array<{ type: string; payload: unknown }> = [];
      app.bus.subscribe((event) => {
        if (event.type === 'sprint.retro_action.deleted') {
          published.push({ type: event.type, payload: event.payload });
        }
      });

      const action = (
        await post(app, `/api/sprints/${id}/retro/actions`, { text: 'Add metrics', owner: 'qa' })
      ).json() as { id: number };
      const linked = await post(app, `/api/sprints/${id}/retro/actions/${action.id}/backlog`, {});
      expect(linked.statusCode).toBe(200);
      const itemId = linked.json().item.id as number;

      const deleted = await app.inject({
        method: 'DELETE',
        url: `/api/sprints/${id}/retro/actions/${action.id}`,
        headers: auth('tok-human'),
      });
      expect(deleted.statusCode).toBe(204);
      expect(deleted.body).toBe('');

      // The retro read no longer lists it; the records themselves are untouched
      // and still protected (T6/T8), only the action rows may go.
      const read = await get(app, `/api/sprints/${id}/retro`);
      expect(read.statusCode).toBe(200);
      expect(read.json().actions).toEqual([]);
      expect(read.json().retro).toMatchObject({ id: retro.json().id, sprint_id: id, went_well: 'focus' });
      const reviewRead = await get(app, `/api/sprints/${id}/review`);
      expect(reviewRead.statusCode).toBe(200);
      expect(reviewRead.json()).toMatchObject({ id: review.json().id, outcome: 'shipped' });

      // The deletion is auditable on the event stream.
      expect(published).toEqual([
        {
          type: 'sprint.retro_action.deleted',
          payload: { sprintId: id, actionId: action.id, project: 'TaskFlow', actor: 'human' },
        },
      ]);

      // The linked backlog item survives the action.
      const backlog = (await get(app, '/api/backlog?project=TaskFlow')).json() as Array<{ id: number }>;
      expect(backlog.some((item) => item.id === itemId)).toBe(true);

      // The records stay immutable: only the action rows may go.
      const raw = direct(config);
      expect(raw.prepare('SELECT COUNT(*) AS n FROM sprint_retro_actions WHERE id = ?').get(action.id)).toEqual({ n: 0 });
      expect(() => raw.prepare('DELETE FROM sprint_retrospectives WHERE id = ?').run(retro.json().id)).toThrow();
      expect(() => raw.prepare('DELETE FROM sprint_reviews WHERE id = ?').run(review.json().id)).toThrow();
      raw.close();
    } finally {
      await app.close();
    }
  });

  it('refuses an action delete without plan, for the wrong sprint, an unknown action or a bad id', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const id = await terminalSprint(app);
      const other = await terminalSprint(app);
      const action = (
        await post(app, `/api/sprints/${id}/retro/actions`, { text: 'Improve tests', owner: 'qa' })
      ).json() as { id: number };
      const del = (url: string, token = 'tok-human') =>
        app.inject({ method: 'DELETE', url, headers: auth(token) });

      const noPlan = await del(`/api/sprints/${id}/retro/actions/${action.id}`, 'tok-dev');
      expect(noPlan.statusCode).toBe(403);
      expect(noPlan.json().error.code).toBe('missing_capability');

      const wrongSprint = await del(`/api/sprints/${other}/retro/actions/${action.id}`);
      expect(wrongSprint.statusCode).toBe(404);
      expect(wrongSprint.json().error.code).toBe('action_not_found');

      const unknownAction = await del(`/api/sprints/${id}/retro/actions/9999`);
      expect(unknownAction.statusCode).toBe(404);
      expect(unknownAction.json().error.code).toBe('action_not_found');

      const unknownSprint = await del('/api/sprints/9999/retro/actions/1');
      expect(unknownSprint.statusCode).toBe(404);
      expect(unknownSprint.json().error.code).toBe('sprint_not_found');

      const badId = await del(`/api/sprints/${id}/retro/actions/not-a-number`);
      expect(badId.statusCode).toBe(400);
      expect(badId.json().error.code).toBe('validation_error');

      // Every refusal left the action in place.
      const read = (await get(app, `/api/sprints/${id}/retro`)).json() as { actions: Array<{ id: number }> };
      expect(read.actions.map((entry) => entry.id)).toEqual([action.id]);
    } finally {
      await app.close();
    }
  });
});
