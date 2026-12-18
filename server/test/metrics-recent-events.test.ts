// Recent-events feed (Metrics T6): MetricsEventsRepository.recentEvents composes
// the panel rows from stored activity per spec 6.4. Real SQLite via migrations;
// rows are seeded directly.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { MetricsEventsRepository } from '../src/modules/metrics/infrastructure/events-repository.js';
import { tempDir } from './helpers.js';

type Sqlite = ReturnType<typeof openDatabase>['sqlite'];

function migratedDb(): Sqlite {
  const handle = openDatabase(join(tempDir(), 'db.db'));
  runMigrations(handle.db, migrationsFolder());
  return handle.sqlite;
}

// Timestamps strictly increase in seed order, so the newest row is the last
// seeded and "newest first" is readable straight off the seed sequence.
let clock = 0;
const nextTs = (): string => new Date(Date.UTC(2026, 11, 19, 10, 0, 0) + ++clock).toISOString();

const addProject = (db: Sqlite, name: string): number =>
  db
    .prepare(`INSERT INTO registered_projects (name, path, created_at, created_by) VALUES (?, ?, ?, ?)`)
    .run(name, `/${name.toLowerCase()}`, nextTs(), 'human').lastInsertRowid as number;

const addTask = (db: Sqlite, projectId: number, title: string): number =>
  db
    .prepare(
      `INSERT INTO tasks (project_id, phase, title, status, created_at, updated_at) VALUES (?, 4, ?, 'On-going', ?, ?)`,
    )
    .run(projectId, title, nextTs(), nextTs()).lastInsertRowid as number;

const addEvent = (db: Sqlite, type: string, payload: object): number =>
  db.prepare(`INSERT INTO events (type, payload, ts) VALUES (?, ?, ?)`).run(type, JSON.stringify(payload), nextTs())
    .lastInsertRowid as number;

const addApproval = (
  db: Sqlite,
  taskId: number,
  decision: string,
  opts: { actor?: string; revision?: number; bypass?: boolean } = {},
): number => {
  // A bypass decision is trigger-enforced to cite a live matching
  // authorization row (0015 t17), so the seed inserts one first.
  let bypassKind: string | null = null;
  let bypassAuthorizationId: number | null = null;
  let humanAuthorizer: string | null = null;
  let bossActor: string | null = null;
  let actor = opts.actor ?? 'Priyanka';
  let actorKind = 'human';
  if (opts.bypass) {
    bypassKind = 'missing';
    humanAuthorizer = 'human';
    bossActor = 'boss';
    actor = 'boss';
    actorKind = 'boss';
    const at = nextTs();
    bypassAuthorizationId = db
      .prepare(
        `INSERT INTO task_bypass_authorizations
           (task_id, revision, authorized_boss, reason, authorized_by, authorized_at, expires_at)
         VALUES (?, ?, 'boss', 'test bypass', 'human', ?, '2027-01-01T00:00:00.000Z')`,
      )
      .run(taskId, opts.revision ?? 2, at).lastInsertRowid as number;
  }
  return db
    .prepare(
      `INSERT INTO task_approvals
         (task_id, revision, decision, bypass_kind, bypass_authorization_id, human_authorizer, boss_actor, actor, actor_kind, ts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(taskId, opts.revision ?? 2, decision, bypassKind, bypassAuthorizationId, humanAuthorizer, bossActor, actor, actorKind, nextTs())
    .lastInsertRowid as number;
};

const addMessage = (db: Sqlite, sender: string, body: string, receiver: string | null = null): number =>
  db.prepare(`INSERT INTO messages (ts, sender, receiver, body) VALUES (?, ?, ?, ?)`).run(nextTs(), sender, receiver, body)
    .lastInsertRowid as number;

/** One mixed seed: Alpha and Beta activity, an approval, a bypass, a message. */
function seedMixed(db: Sqlite): { taskA: number; taskB: number } {
  const projectA = addProject(db, 'Alpha');
  const projectB = addProject(db, 'Beta');
  const taskA = addTask(db, projectA, 'Alpha task');
  const taskB = addTask(db, projectB, 'Beta task');
  addEvent(db, 'task.created', { taskId: taskA, project: 'Alpha', phase: 4, status: 'To do', actor: 'Sumit' });
  addEvent(db, 'task.blocker.raised', {
    taskId: taskA,
    blockerId: 1,
    project: 'Alpha',
    severity: 'high',
    responsible: null,
    actor: 'Anya',
  });
  addEvent(db, 'task.commented', { taskId: taskB, actor: 'Mantosh' });
  addEvent(db, 'task.created', { taskId: taskB, project: 'Beta', phase: 4, status: 'To do', actor: 'Sumit' });
  addApproval(db, taskA, 'approved');
  addApproval(db, taskA, 'bypass', { bypass: true });
  addMessage(db, 'Human', 'hello world');
  return { taskA, taskB };
}

describe('MetricsEventsRepository.recentEvents', () => {
  it('keeps only the project task/blocker/approval rows and drops messages under a project filter', () => {
    const db = migratedDb();
    seedMixed(db);
    const rows = new MetricsEventsRepository(db).recentEvents({
      project: 'Alpha',
      limit: 20,
      includeMessages: true,
    });
    // Newest first: approval, blocker, then the Alpha created event. The Beta
    // rows, the bypass approval and the message are all gone.
    expect(rows.map((r) => [r.category, r.text, r.id])).toEqual([
      ['approval', 'Priyanka approved "Alpha task" rev 2', 'approval:1'],
      ['blocker', 'Anya raised a blocker on "Alpha task" (high)', 'events:2'],
      ['task', 'Sumit created "Alpha task" in Alpha', 'events:1'],
    ]);
  });

  it('keeps messages too when there is no filter and includeMessages is true', () => {
    const db = migratedDb();
    seedMixed(db);
    const rows = new MetricsEventsRepository(db).recentEvents({ project: null, limit: 20, includeMessages: true });
    expect(rows.map((r) => [r.category, r.text, r.id])).toEqual([
      ['message', 'Human -> all: hello world', 'message:1'],
      ['approval', 'Priyanka approved "Alpha task" rev 2', 'approval:1'],
      ['task', 'Sumit created "Beta task" in Beta', 'events:4'],
      ['task', 'Mantosh commented on "Beta task"', 'events:3'],
      ['blocker', 'Anya raised a blocker on "Alpha task" (high)', 'events:2'],
      ['task', 'Sumit created "Alpha task" in Alpha', 'events:1'],
    ]);
  });

  it('drops messages when includeMessages is false, even without a filter', () => {
    const db = migratedDb();
    seedMixed(db);
    const rows = new MetricsEventsRepository(db).recentEvents({ project: null, limit: 20, includeMessages: false });
    expect(rows.map((r) => r.category)).toEqual(['approval', 'task', 'task', 'blocker', 'task']);
    expect(rows.some((r) => r.category === 'message')).toBe(false);
  });

  it('merges newest first by ts and slices to the limit', () => {
    const db = migratedDb();
    const projectA = addProject(db, 'Alpha');
    const taskA = addTask(db, projectA, 'Alpha task');
    for (let i = 1; i <= 25; i++) {
      addEvent(db, 'task.created', { taskId: taskA, project: 'Alpha', phase: 4, status: 'To do', actor: `a${i}` });
    }
    const repo = new MetricsEventsRepository(db);
    const rows = repo.recentEvents({ project: null, limit: 20, includeMessages: false });
    expect(rows).toHaveLength(20);
    expect(rows[0]?.text).toBe('a25 created "Alpha task" in Alpha');
    expect(rows[19]?.text).toBe('a6 created "Alpha task" in Alpha');
  });

  it('clamps limit=100 to 50', () => {
    const db = migratedDb();
    const projectA = addProject(db, 'Alpha');
    const taskA = addTask(db, projectA, 'Alpha task');
    for (let i = 1; i <= 60; i++) {
      addEvent(db, 'task.created', { taskId: taskA, project: 'Alpha', phase: 4, status: 'To do', actor: `a${i}` });
    }
    const rows = new MetricsEventsRepository(db).recentEvents({ project: null, limit: 100, includeMessages: false });
    expect(rows).toHaveLength(50);
    expect(rows[0]?.text).toBe('a60 created "Alpha task" in Alpha');
  });

  it('drops a task.moved event whose task row was deleted under a project filter and shows #<id> under All', () => {
    const db = migratedDb();
    const projectA = addProject(db, 'Alpha');
    const taskA = addTask(db, projectA, 'Alpha task');
    addEvent(db, 'task.moved', { taskId: taskA, from: 'To do', to: 'Done', actor: 'Anya' });
    db.prepare('DELETE FROM tasks WHERE id = ?').run(taskA);
    const repo = new MetricsEventsRepository(db);
    expect(repo.recentEvents({ project: 'Alpha', limit: 20, includeMessages: false })).toEqual([]);
    const all = repo.recentEvents({ project: null, limit: 20, includeMessages: false });
    expect(all).toHaveLength(1);
    expect(all[0]?.category).toBe('task');
    expect(all[0]?.text).toBe(`Anya moved "#${taskA}" to Done`);
  });

  it('collapses message whitespace, keeps a named receiver and cuts the body at 100 characters', () => {
    const db = migratedDb();
    addMessage(db, 'Human', 'line one\n   two\tthree  ');
    addMessage(db, 'Bot', 'x'.repeat(150));
    addMessage(db, 'Human', 'hi', 'Sumit');
    const rows = new MetricsEventsRepository(db).recentEvents({ project: null, limit: 20, includeMessages: true });
    expect(rows.map((r) => [r.category, r.text])).toEqual([
      ['message', 'Human -> Sumit: hi'],
      ['message', `Bot -> all: ${'x'.repeat(100)}...`],
      ['message', 'Human -> all: line one two three'],
    ]);
  });
});
