// Project Scrum reporting: derived counts, sprint history, reviews/retro,
// approval/bypass audit, activity feed and gaps. Real SQLite; asserts persisted
// rows and hand-computed values. The report route is read-only.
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
    { name: 'outsider', project: 'Other', session: 'ses_out', role: 'developer' },
    { name: 'ghost', project: 'Ghost', session: 'ses_ghost', role: 'developer' },
  ],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-boss': { name: 'boss', kind: 'boss' },
    'tok-qa': { name: 'qa', kind: 'agent' },
    'tok-dev': { name: 'dev', kind: 'agent' },
    'tok-outsider': { name: 'outsider', kind: 'agent' },
    'tok-ghost': { name: 'ghost', kind: 'agent' },
  },
};

async function setupApp(): Promise<{ app: FastifyInstance; config: AppConfig }> {
  const dir = tempDir();
  const registryPath = `${dir}/agents.json`;
  writeFileSync(registryPath, JSON.stringify(REGISTRY));
  const projectsDir = `${dir}/projects`;
  for (const name of ['TaskFlow', 'Other', 'Empty']) mkdirSync(`${projectsDir}/${name}`, { recursive: true });
  const peerAuthFile = `${dir}/peer-auth.json`;
  writeFileSync(peerAuthFile, JSON.stringify({ tokens: PEER_AUTH.tokens }));
  const config = makeConfig(
    dir,
    { LOBBY_REGISTRY_PATH: registryPath, LOBBY_PROJECTS_DIR: projectsDir },
    `${dir}/server.auth.json`,
    peerAuthFile,
  );
  const app = buildApp(config, { opencode: fakeOpenCode().integration });
  for (const name of ['TaskFlow', 'Other', 'Empty']) {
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

async function item(app: FastifyInstance, title: string, ready = false, project = 'TaskFlow') {
  const created = await post(app, '/api/backlog', {
    project,
    title,
    type: 'feature',
    acceptance_criteria: 'green',
  });
  expect(created.statusCode).toBe(200);
  if (ready) expect((await post(app, `/api/backlog/${created.json().id}/ready`, {})).statusCode).toBe(200);
  return created.json() as { id: number; number: number };
}

async function task(app: FastifyInstance, title: string, backlogItemId?: number, project = 'TaskFlow') {
  if (backlogItemId !== undefined) {
    // A new item already carries its same-id work row.
    const existing = await get(app, `/api/tasks/${backlogItemId}`);
    expect(existing.statusCode).toBe(200);
    return existing.json() as { id: number };
  }
  const created = await post(app, '/api/tasks', {
    project,
    phase: 0,
    title,
  });
  expect(created.statusCode).toBe(200);
  return created.json() as { id: number };
}

async function sprint(app: FastifyInstance, name: string, project = 'TaskFlow') {
  const created = await post(app, '/api/sprints', { project, name, goal: 'g' });
  expect(created.statusCode).toBe(200);
  return created.json() as { id: number; number: number };
}

const add = (app: FastifyInstance, sprintId: number, itemId: number) =>
  post(app, `/api/sprints/${sprintId}/items`, { backlog_item_id: itemId });
const start = (app: FastifyInstance, sprintId: number) => post(app, `/api/sprints/${sprintId}/start`, {});
const complete = (app: FastifyInstance, sprintId: number, carryover?: number) =>
  post(app, `/api/sprints/${sprintId}/complete`, carryover === undefined ? {} : { carryover_to_sprint_id: carryover });
const approve = async (app: FastifyInstance, id: number, decision = 'approved') => {
  if (decision !== 'approved') {
    return post(app, `/api/tasks/${id}/approvals`, { decision }, 'tok-boss');
  }
  const verdictId = await issuePassVerdict(app, id);
  return post(app, `/api/tasks/${id}/approvals`, { decision, verdict_id: verdictId }, 'tok-boss');
};
const move = async (app: FastifyInstance, id: number, to: string, expected: string) => {
  if (to === 'For approval') await issuePassVerdict(app, id);
  return post(app, `/api/tasks/${id}/move`, {
    to_status: to,
    expected_status: expected,
    // T3: the matrix changes the owner on these transitions.
    ...(to === 'Ready for testing' ||
    to === 'For approval' ||
    (to === 'On-going' && expected === 'For approval')
      ? { note: 'handoff' }
      : {}),
  });
};

async function report(app: FastifyInstance, project = 'TaskFlow', token = 'tok-human') {
  const res = await get(app, `/api/reporting/scrums?project=${project}`, token);
  expect(res.statusCode).toBe(200);
  return res.json() as Record<string, any>;
}

function raw(config: AppConfig): Database.Database {
  return new Database(config.dbPath);
}

describe('project Scrum reporting', () => {
  it('computes backlog, sprint, review, approval and activity sections and does not mutate', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();

      // Backlog items: done, ready (active), open, dropped, ready (carried), plus
      // the item created from a retro action.
      const finished = await item(app, 'Finished item', true);
      const carried = await item(app, 'Carried item', true);
      const activeItem = await item(app, 'Active item', true);
      await item(app, 'Open item', false);
      const dropped = await item(app, 'Dropped item', false);
      expect((await post(app, `/api/backlog/${dropped.id}/drop`, {})).statusCode).toBe(200);

      // Schedule while the items are still ready, start, then finish item 1
      // mid-sprint: readiness is rechecked at start.
      const s1 = await sprint(app, 'Sprint One');
      expect((await add(app, s1.id, finished.id)).statusCode).toBe(200);
      expect((await add(app, s1.id, carried.id)).statusCode).toBe(200);
      expect((await start(app, s1.id)).statusCode).toBe(200);

      const finishedTask = await task(app, 'Finished task', finished.id);
      expect((await approve(app, finishedTask.id)).statusCode).toBe(200);
      expect((await move(app, finishedTask.id, 'Done', 'To do')).statusCode).toBe(200);
      expect((await post(app, `/api/backlog/${finished.id}/done`, {})).statusCode).toBe(200);
      await task(app, 'Open task', activeItem.id);

      // Sprint 1 completes with completed + carried; sprint 2 carries again.
      const s2 = await sprint(app, 'Sprint Two');
      expect((await complete(app, s1.id, s2.id)).statusCode).toBe(200);
      expect((await start(app, s2.id)).statusCode).toBe(200);
      expect((await complete(app, s2.id)).statusCode).toBe(200);

      // Sprint 3 is active with the incomplete item.
      const s3 = await sprint(app, 'Sprint Three');
      await add(app, s3.id, activeItem.id);
      expect((await start(app, s3.id)).statusCode).toBe(200);

      // Review/retro for the terminal sprint 1, action link creates item 6.
      const review = await post(app, `/api/sprints/${s1.id}/review`, {
        outcome: 'shipped',
        completed_summary: 'all',
        incomplete_summary: 'none',
        stakeholder_feedback: 'good',
        review_date: '2026-12-05',
        participants: ['human', 'qa'],
      });
      expect(review.statusCode).toBe(200);
      expect(
        (await post(app, `/api/sprints/${s1.id}/retro`, { went_well: 'focus', did_not_go_well: 'latency' })).statusCode,
      ).toBe(200);
      const action = (
        await post(app, `/api/sprints/${s1.id}/retro/actions`, { text: 'Improve tests', owner: 'qa' })
      ).json() as { id: number };
      expect(
        (await patch(app, `/api/sprints/${s1.id}/retro/actions/${action.id}`, { status: 'done' })).statusCode,
      ).toBe(200);
      const linked = await post(app, `/api/sprints/${s1.id}/retro/actions/${action.id}/backlog`, {});
      expect(linked.statusCode).toBe(200);
      const linkedItem = linked.json().item as { id: number; number: number; title: string };
      expect(linkedItem.title).toBe('Improve tests');

      // Approvals: task 1 approved twice across a revision bump; task 2 rejected
      // then bypass-consumed.
      expect((await patch(app, `/api/tasks/${finishedTask.id}`, { title: 'Finished task v2' })).statusCode).toBe(200);
      expect((await approve(app, finishedTask.id)).statusCode).toBe(200);

      const bypassTask = await task(app, 'Bypass task');
      expect((await approve(app, bypassTask.id, 'rejected')).statusCode).toBe(200);
      const auth1 = (
        await post(app, `/api/tasks/${bypassTask.id}/approvals/bypass-authorizations`, {
          authorized_boss: 'boss',
          reason: 'emergency',
          ttl_hours: 1,
        })
      ).json() as { id: number };
      expect(
        (await post(app, `/api/tasks/${bypassTask.id}/approvals`, {
          decision: 'bypass',
          bypass_authorization_id: auth1.id,
        }, 'tok-boss')).statusCode,
      ).toBe(200);

      // Revoked authorization on task 3.
      const revokeTask = await task(app, 'Revoke task');
      const revokeAuth = (
        await post(app, `/api/tasks/${revokeTask.id}/approvals/bypass-authorizations`, {
          authorized_boss: 'boss',
          reason: 'x',
          ttl_hours: 1,
        })
      ).json() as { id: number };
      expect(
        (await post(app, `/api/tasks/${revokeTask.id}/approvals/bypass-authorizations/${revokeAuth.id}/revoke`, {})).statusCode,
      ).toBe(200);

      // Superseded + live on task 4; expired live on task 5.
      const superTask = await task(app, 'Supersede task');
      const expiredTask = await task(app, 'Expired task');
      const db = raw(config);
      const past = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
      const expired = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const insertExpired = db.prepare(
        `INSERT INTO task_bypass_authorizations
          (task_id, revision, implementation_ref, implementation_ref_norm, authorized_boss, reason,
           authorized_by, authorized_at, expires_at)
         VALUES (?, 1, NULL, '', 'boss', 'r', 'human', ?, ?)`,
      );
      insertExpired.run(superTask.id, past, expired);
      insertExpired.run(expiredTask.id, past, expired);
      // Creating for task 4 supersedes the expired row and leaves a live one.
      expect(
        (await post(app, `/api/tasks/${superTask.id}/approvals/bypass-authorizations`, {
          authorized_boss: 'boss',
          reason: 'replace',
          ttl_hours: 1,
        })).statusCode,
      ).toBe(200);
      db.close();

      // Other project data must never leak into TaskFlow's report.
      const otherItem = await item(app, 'Other secret item', true, 'Other');
      const otherTask = await task(app, 'Other secret task', otherItem.id, 'Other');
      expect(
        (
          await post(
            app,
            `/api/tasks/${otherTask.id}/approvals`,
            { decision: 'approved', verdict_id: await issuePassVerdict(app, otherTask.id) },
            'tok-boss',
          )
        ).statusCode,
      ).toBe(200);
      const otherSprint = await sprint(app, 'Other Sprint', 'Other');
      await add(app, otherSprint.id, otherItem.id);

      const tables = [
        'tasks',
        'task_events',
        'task_approvals',
        'task_bypass_authorizations',
        'sprints',
        'sprint_items',
        'sprint_reviews',
        'sprint_retrospectives',
        'sprint_retro_actions',
        'backlog_items',
      ];
      const snapshot = (): Record<string, number> => {
        const handle = raw(config);
        const out: Record<string, number> = {};
        for (const table of tables) {
          out[table] = (handle.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
        }
        handle.close();
        return out;
      };
      const before = snapshot();
      const data = await report(app);

      // Backlog counts (items, not tasks).
      expect(data.backlog).toEqual({
        total: 6,
        open: 2,
        ready: 2,
        done: 1,
        dropped: 1,
        linked_to_tasks: 6,
        with_incomplete_linked_tasks: 5,
        scheduled_now: 1,
        carried_ever: 1,
      });
      expect(data.active_sprint).toMatchObject({
        id: s3.id,
        number: 3,
        name: 'Sprint Three',
        open_items: 1,
        linked_tasks: 1,
        linked_tasks_done: 0,
      });

      // Sprints newest first with closed-row outcomes, carryover and history.
      expect(data.sprints.map((sprint: any) => sprint.number)).toEqual([3, 2, 1]);
      const byNumber = new Map(data.sprints.map((sprint: any) => [sprint.number, sprint]));
      expect(byNumber.get(1)).toMatchObject({
        status: 'completed',
        outcomes: { completed: 1, carried: 1, dropped: 0 },
        open_memberships: 0,
        carryover_to: { id: s2.id, number: 2 },
        review: { present: true, review_date: '2026-12-05', participants: ['human', 'qa'] },
        retrospective: { present: true },
      });
      expect(byNumber.get(2)).toMatchObject({
        status: 'completed',
        outcomes: { completed: 0, carried: 1, dropped: 0 },
        carryover_to: null,
        review: null,
        retrospective: null,
      });
      expect(byNumber.get(3)).toMatchObject({
        status: 'active',
        open_memberships: 1,
        outcomes: { completed: 0, carried: 0, dropped: 0 },
      });
      // Planned dates and actual timestamps are separate.
      expect(byNumber.get(1).planned_dates).toEqual({ start_date: null, end_date: null });
      expect(byNumber.get(1).actual_timestamps.started_at).toEqual(expect.any(String));
      expect(byNumber.get(1).actual_timestamps.ended_at).toEqual(expect.any(String));

      // Review/retro history with the action and its backed item.
      expect(data.review_history.map((entry: any) => entry.number)).toEqual([2, 1]);
      const history1 = data.review_history.find((entry: any) => entry.number === 1);
      expect(history1.review).toMatchObject({ outcome: 'shipped', participants: ['human', 'qa'] });
      expect(history1.retrospective).toMatchObject({ went_well: 'focus', did_not_go_well: 'latency' });
      expect(history1.actions).toEqual([
        expect.objectContaining({
          text: 'Improve tests',
          owner: 'qa',
          status: 'done',
          backlog_item: { number: linkedItem.number, title: 'Improve tests' },
        }),
      ]);

      // Approval audit: revisions, settled/superseded, bypass identity.
      const approvalRows = data.approvals as any[];
      const task1Rev1 = approvalRows.find((row) => row.task_id === finishedTask.id && row.revision === 1)!;
      const task1Rev2 = approvalRows.find((row) => row.task_id === finishedTask.id && row.revision === 2)!;
      expect(task1Rev1).toMatchObject({ decision: 'approved', settled: false, superseded_by: task1Rev2.id });
      expect(task1Rev2).toMatchObject({ decision: 'approved', settled: true, superseded_by: null });
      const rejection = approvalRows.find((row) => row.task_id === bypassTask.id && row.decision === 'rejected')!;
      const bypass = approvalRows.find((row) => row.task_id === bypassTask.id && row.decision === 'bypass')!;
      expect(rejection).toMatchObject({ settled: false, superseded_by: bypass.id });
      expect(bypass).toMatchObject({
        settled: true,
        bypass_kind: 'rejected',
        human_authorizer: 'human',
        boss_actor: 'boss',
        bypass_authorization_id: auth1.id,
      });

      // Authorizations: consumed, revoked, superseded, live, expired_now.
      const authRows = data.authorizations as any[];
      expect(authRows.find((row) => row.id === auth1.id)).toMatchObject({
        terminal_kind: 'consumed',
        consumed_approval_id: bypass.id,
        expired_now: false,
      });
      expect(authRows.find((row) => row.id === revokeAuth.id)).toMatchObject({
        terminal_kind: 'revoked',
      });
      const superAuths = authRows.filter((row) => row.task_id === superTask.id);
      expect(superAuths.some((row) => row.terminal_kind === 'superseded')).toBe(true);
      expect(superAuths.some((row) => row.terminal_kind === null && row.expired_now === false)).toBe(true);
      expect(authRows.find((row) => row.task_id === expiredTask.id)).toMatchObject({
        terminal_kind: null,
        expired_now: true,
      });

      // Activity: stored actors/timestamps, newest first, bounded.
      const kinds = new Set((data.activity as any[]).map((entry) => entry.kind));
      for (const kind of [
        'backlog_item_created',
        'sprint_created',
        'sprint_started',
        'sprint_completed',
        'item_scheduled',
        'item_carryovered',
        'item_outcome_recorded',
        'review_recorded',
        'retrospective_recorded',
        'retro_action_created',
        'retro_action_updated',
        'task_created',
        'task_moved',
        'approval_decided',
        'bypass_authorized',
        'bypass_consumed',
        'bypass_revoked',
        'bypass_superseded',
      ]) {
        expect(kinds.has(kind), kind).toBe(true);
      }
      const times = (data.activity as any[]).map((entry) => entry.ts);
      expect([...times].sort((a, b) => b.localeCompare(a))).toEqual(times);
      expect(data.activity.length).toBeLessThanOrEqual(100);

      // Sprint-item activity target ids must be backlog_items.id (not
      // sprint_items.id), matching the label's project-scoped number.
      const idDb = raw(config);
      const itemIdByNumber = new Map<number, number>(
        (
          idDb
            .prepare(
              `SELECT b.number, b.id FROM backlog_items b
               JOIN registered_projects rp ON rp.id = b.project_id WHERE rp.name = 'TaskFlow'`,
            )
            .all() as Array<{ number: number; id: number }>
        ).map((row) => [row.number, row.id]),
      );
      idDb.close();
      const itemKinds = new Set([
        'item_scheduled',
        'item_unscheduled',
        'item_carryovered',
        'item_outcome_recorded',
      ]);
      const itemEvents = (data.activity as any[]).filter((entry) => itemKinds.has(entry.kind));
      expect(itemEvents.length).toBeGreaterThan(0);
      for (const entry of itemEvents) {
        const number = Number(String(entry.target.label).match(/^#(\d+)/)?.[1]);
        expect(entry.target.type).toBe('backlog_item');
        expect(entry.target.id).toBe(itemIdByNumber.get(number));
      }
      // D47: the approver is Boss, so the approval_decided activity row's
      // actor is the boss principal, not the qa agent.
      expect((data.activity as any[]).some((entry) => entry.actor === 'boss' && entry.kind === 'approval_decided')).toBe(true);
      // A ready transition is not fabricated; it is listed in gaps.
      expect(kinds.has('item_ready')).toBe(false);
      expect(data.gaps.join(' ')).toMatch(/ready/i);

      // Project isolation.
      const serialized = JSON.stringify(data);
      expect(serialized).not.toContain('Other secret item');
      expect(serialized).not.toContain('Other secret task');
      expect(serialized).not.toContain('Other Sprint');

      // Read-only: the GET did not change any row count.
      expect(snapshot()).toEqual(before);

      // Historical correctness: later edits do not change sprint 1's outcomes.
      expect((await patch(app, `/api/backlog/${finished.id}`, { title: 'Renamed finished' })).statusCode).toBe(200);
      const after = await report(app);
      const sprint1After = (after.sprints as any[]).find((sprint) => sprint.number === 1);
      expect(sprint1After.outcomes).toEqual({ completed: 1, carried: 1, dropped: 0 });
      expect(sprint1After.carryover_to).toEqual({ id: s2.id, number: 2 });
    } finally {
      await app.close();
    }
  });

  it('returns empty sections and gaps for a project with no data', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const data = await report(app, 'Empty');
      expect(data.backlog).toEqual({
        total: 0,
        open: 0,
        ready: 0,
        done: 0,
        dropped: 0,
        linked_to_tasks: 0,
        with_incomplete_linked_tasks: 0,
        scheduled_now: 0,
        carried_ever: 0,
      });
      expect(data.active_sprint).toBeNull();
      expect(data.sprints).toEqual([]);
      expect(data.review_history).toEqual([]);
      expect(data.approvals).toEqual([]);
      expect(data.authorizations).toEqual([]);
      expect(data.activity).toEqual([]);
      expect(data.gaps.length).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });

  it('requires read and project membership', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const cross = await get(app, '/api/reporting/scrums?project=Other', 'tok-dev');
      expect(cross.statusCode).toBe(403);
      expect(cross.json().error.code).toBe('project_forbidden');
      const otherWay = await get(app, '/api/reporting/scrums?project=TaskFlow', 'tok-outsider');
      expect(otherWay.statusCode).toBe(403);
      expect(otherWay.json().error.code).toBe('project_forbidden');
      const unknown = await get(app, '/api/reporting/scrums?project=Nope');
      expect(unknown.statusCode).toBe(404);
      expect(unknown.json().error.code).toBe('project_not_found');
    } finally {
      await app.close();
    }
  });
});

describe('project operations and portfolio', () => {
  it('reports task operations from authoritative rows: counts, blockers, review queue', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const blocker = await task(app, 'Blocker');
      const blocked = await task(app, 'Blocked by the other');
      const dependency = await post(app, `/api/tasks/${blocked.id}/dependencies`, {
        depends_on_task_id: blocker.id,
        gate_status: 'Done',
      });
      expect(dependency.statusCode).toBe(200);

      // A third task waiting at For approval, so the review queue is non-empty.
      const review = await task(app, 'Waiting for review');
      // Work starts at On-going (#27), then moves on.
      expect((await move(app, review.id, 'On-going', 'To do')).statusCode).toBe(200);
      expect((await move(app, review.id, 'Ready for testing', 'On-going')).statusCode).toBe(200);
      expect((await move(app, review.id, 'Testing', 'Ready for testing')).statusCode).toBe(200);
      expect((await move(app, review.id, 'For approval', 'Testing')).statusCode).toBe(200);

      const body = await report(app);
      const ops = body.operations;
      expect(ops.tasks.total).toBe(3);
      expect(ops.tasks.by_status['To do']).toBe(2);
      expect(ops.tasks.by_status['For approval']).toBe(1);
      expect(ops.tasks.unassigned).toBe(3);
      expect(ops.blocked).toEqual([
        {
          id: blocked.id,
          title: 'Blocked by the other',
          status: 'To do',
          assignee: null,
          blocked_by: [{ id: blocker.id, status: 'To do', gate_status: 'Done' }],
        },
      ]);
      expect(ops.review_queue).toHaveLength(1);
      expect(ops.review_queue[0]).toMatchObject({ id: review.id, revision: 1 });
      expect(ops.stale).toEqual([]);
      expect(ops.stale_after_days).toBe(7);
    } finally {
      await app.close();
    }
  });

  it('scopes the portfolio to the caller membership and never mutates', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const boss = await get(app, '/api/reporting/portfolio', 'tok-boss');
      expect(boss.statusCode).toBe(200);
      const bossBody = boss.json() as Record<string, any>;
      // The portfolio covers every project the caller can see; the three
      // registered fixtures must be there (the registry may add more).
      expect(bossBody.projects.map((p: any) => p.project)).toEqual(
        expect.arrayContaining(['Empty', 'Other', 'TaskFlow']),
      );

      const dev = await get(app, '/api/reporting/portfolio', 'tok-dev');
      expect(dev.statusCode).toBe(200);
      expect(dev.json().projects.map((p: any) => p.project)).toEqual(['TaskFlow']);

      const outsider = await get(app, '/api/reporting/portfolio', 'tok-outsider');
      expect(outsider.json().projects.map((p: any) => p.project)).toEqual(['Other']);

      const later = await get(app, '/api/reporting/portfolio', 'tok-boss');
      expect(later.json().projects.map((p: any) => p.project)).toEqual(
        bossBody.projects.map((p: any) => p.project),
      );
      // No task rows were created by the reads.
      const again = await report(app);
      expect(again.operations.tasks.total).toBe(0);
    } finally {
      await app.close();
    }
  });
});

describe('operations edge cases', () => {
  it('flags stale work from updated_at, and never a Done task', async () => {
    const { app, config } = await setupApp();
    try {
      await app.ready();
      const old = await task(app, 'Old work');
      const finished = await task(app, 'Finished work');
      expect((await move(app, finished.id, 'On-going', 'To do')).statusCode).toBe(200);
      expect((await move(app, finished.id, 'Ready for testing', 'On-going')).statusCode).toBe(200);
      expect((await move(app, finished.id, 'Testing', 'Ready for testing')).statusCode).toBe(200);
      expect((await move(app, finished.id, 'For approval', 'Testing')).statusCode).toBe(200);
      expect((await approve(app, finished.id)).statusCode).toBe(200);
      expect((await move(app, finished.id, 'Done', 'For approval')).statusCode).toBe(200);

      const db = raw(config);
      try {
        // Only updated_at changes: T18 allows it because no matrix field moved.
        db.prepare("UPDATE tasks SET updated_at = datetime('now','-8 days') WHERE id IN (?, ?)").run(
          old.id,
          finished.id,
        );
      } finally {
        db.close();
      }

      const body = await report(app);
      expect(body.operations.stale).toHaveLength(1);
      expect(body.operations.stale[0]).toMatchObject({ id: old.id, status: 'To do' });
      expect(body.operations.stale[0].age_days).toBeGreaterThanOrEqual(7);
      expect(body.operations.stale_after_days).toBe(7);
    } finally {
      await app.close();
    }
  });

  it('never lists a Done task as blocked, even with an unsatisfied dependency', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const prerequisite = await task(app, 'Open prerequisite');
      const finished = await task(app, 'Done then depended on');
      expect((await move(app, finished.id, 'On-going', 'To do')).statusCode).toBe(200);
      expect((await move(app, finished.id, 'Ready for testing', 'On-going')).statusCode).toBe(200);
      expect((await move(app, finished.id, 'Testing', 'Ready for testing')).statusCode).toBe(200);
      expect((await move(app, finished.id, 'For approval', 'Testing')).statusCode).toBe(200);
      expect((await approve(app, finished.id)).statusCode).toBe(200);
      expect((await move(app, finished.id, 'Done', 'For approval')).statusCode).toBe(200);
      // A dependency added after completion: allowed by the API, and it must
      // not make a terminal task look blocked.
      const dep = await post(app, `/api/tasks/${finished.id}/dependencies`, {
        depends_on_task_id: prerequisite.id,
        gate_status: 'Done',
      });
      expect(dep.statusCode).toBe(200);

      const body = await report(app);
      expect(body.operations.blocked).toEqual([]);
      expect(body.operations.tasks.by_status['Done']).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('gives an agent with no registered project an empty portfolio', async () => {
    const { app } = await setupApp();
    try {
      await app.ready();
      const res = await get(app, '/api/reporting/portfolio', 'tok-ghost');
      expect(res.statusCode).toBe(200);
      expect(res.json().projects).toEqual([]);
    } finally {
      await app.close();
    }
  });
});
