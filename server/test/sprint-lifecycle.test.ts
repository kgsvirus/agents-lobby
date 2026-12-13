// Sprint completion gate: a scheduled item whose linked tasks are all Done but
// whose own status is still open/ready must block completion and list its
// number. Genuinely unfinished items still carry, done items complete, dropped
// items stay dropped, and items without linked tasks keep carrying.
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { seedTaskDefaults } from '../src/modules/tasks/infrastructure/seed.js';
import type { Caller } from '../src/modules/tasks/application/caller.js';
import { SprintService } from '../src/modules/planning/application/sprint-service.js';
import { SprintRepository } from '../src/modules/planning/infrastructure/sprint-repository.js';
import { BacklogRepository } from '../src/modules/planning/infrastructure/backlog-repository.js';
import { tempDir } from './helpers.js';

const HUMAN: Caller = { name: 'human', kind: 'human', role: 'human', projects: null };

function seeded() {
  const dir = tempDir();
  const handle = openDatabase(join(dir, 'db.db'));
  runMigrations(handle.db, migrationsFolder());
  seedTaskDefaults(handle.sqlite);
  handle.sqlite
    .prepare("INSERT INTO registered_projects (id, name, path, created_at, created_by) VALUES (1, 'P', '/p', 't', 'human')")
    .run();
  handle.sqlite
    .prepare('INSERT OR IGNORE INTO project_counters (project_id, next_item_number, next_sprint_number) VALUES (1, 1, 1)')
    .run();
  return handle;
}

function service(sqlite: Database.Database): SprintService {
  return new SprintService({
    store: new SprintRepository(sqlite),
    backlog: new BacklogRepository(sqlite),
    listProjects: async () => [{ id: 1, name: 'P' }],
  });
}

function addItem(sqlite: Database.Database, number: number, title: string): number {
  const created = sqlite
    .prepare(
      `INSERT INTO backlog_items
        (project_id, number, position, title, acceptance_criteria, type, status, created_by, created_at, updated_at)
       VALUES (1, ?, ?, ?, 'green', 'feature', 'ready', 'human', 't', 't')`,
    )
    .run(number, number, title);
  return Number(created.lastInsertRowid);
}

function addTask(sqlite: Database.Database, backlogItemId: number, status: string, title: string): void {
  sqlite
    .prepare(
      `INSERT INTO tasks (project_id, phase, title, status, backlog_item_id, created_at, updated_at)
       VALUES (1, 4, ?, ?, ?, 't', 't')`,
    )
    .run(title, status, backlogItemId);
}

async function startSprint(
  sqlite: Database.Database,
  store: SprintService,
  items: number[],
): Promise<{ sprintId: number; successorId: number }> {
  const sprint = await store.create(HUMAN, { project: 'P', name: 'closing', goal: 'g' });
  for (const item of items) await store.addItem(HUMAN, sprint.id, item);
  await store.start(HUMAN, sprint.id);
  const successor = await store.create(HUMAN, { project: 'P', name: 'next', goal: 'g' });
  return { sprintId: sprint.id, successorId: successor.id };
}

describe('sprint completion gate', () => {
  it('refuses completion and lists scheduled items whose linked tasks are all Done', async () => {
    const handle = seeded();
    const store = service(handle.sqlite);
    const item2 = addItem(handle.sqlite, 2, 'two done tasks');
    addTask(handle.sqlite, item2, 'Done', '2a');
    addTask(handle.sqlite, item2, 'Done', '2b');
    const item3 = addItem(handle.sqlite, 3, 'one done task');
    addTask(handle.sqlite, item3, 'Done', '3a');
    const item4 = addItem(handle.sqlite, 4, 'still in flight');
    addTask(handle.sqlite, item4, 'Done', '4a');
    addTask(handle.sqlite, item4, 'On-going', '4b');
    const item5 = addItem(handle.sqlite, 5, 'no linked tasks');
    const { sprintId, successorId } = await startSprint(handle.sqlite, store, [
      item2,
      item3,
      item4,
      item5,
    ]);

    await expect(store.complete(HUMAN, sprintId, successorId)).rejects.toMatchObject({
      statusCode: 409,
      code: 'sprint_items_not_done',
      details: { item_numbers: [2, 3] },
    });

    expect(handle.sqlite.prepare('SELECT status FROM sprints WHERE id = ?').get(sprintId)).toEqual({
      status: 'active',
    });
    expect(
      handle.sqlite
        .prepare('SELECT COUNT(*) AS n FROM sprint_items WHERE sprint_id = ? AND removed_at IS NOT NULL')
        .get(sprintId),
    ).toEqual({ n: 0 });
    expect(
      handle.sqlite.prepare('SELECT COUNT(*) AS n FROM sprint_items WHERE sprint_id = ?').get(successorId),
    ).toEqual({ n: 0 });
    handle.sqlite.close();
  });

  it('still carries unfinished items, completes done items and records dropped items', async () => {
    const handle = seeded();
    const store = service(handle.sqlite);
    const unfinished = addItem(handle.sqlite, 1, 'one task in flight');
    addTask(handle.sqlite, unfinished, 'Done', '1a');
    addTask(handle.sqlite, unfinished, 'Testing', '1b');
    const noTasks = addItem(handle.sqlite, 2, 'no linked tasks');
    const finished = addItem(handle.sqlite, 3, 'item already done');
    addTask(handle.sqlite, finished, 'Done', '3a');
    const dropped = addItem(handle.sqlite, 4, 'item dropped');
    addTask(handle.sqlite, dropped, 'Done', '4a');
    const { sprintId, successorId } = await startSprint(handle.sqlite, store, [
      unfinished,
      noTasks,
      finished,
      dropped,
    ]);
    // Status changes after scheduling, exactly like the lifecycle routes: a
    // scheduled item can still be marked done or dropped before completion.
    handle.sqlite.prepare("UPDATE backlog_items SET status = 'done' WHERE id = ?").run(finished);
    handle.sqlite.prepare("UPDATE backlog_items SET status = 'dropped', dropped_at = 't' WHERE id = ?").run(dropped);

    await store.complete(HUMAN, sprintId, successorId);

    const rows = handle.sqlite
      .prepare('SELECT backlog_item_id, outcome FROM sprint_items WHERE sprint_id = ? ORDER BY backlog_item_id')
      .all(sprintId) as Array<{ backlog_item_id: number; outcome: string }>;
    expect(rows).toEqual([
      { backlog_item_id: unfinished, outcome: 'carried' },
      { backlog_item_id: noTasks, outcome: 'carried' },
      { backlog_item_id: finished, outcome: 'completed' },
      { backlog_item_id: dropped, outcome: 'dropped' },
    ]);
    expect(
      handle.sqlite
        .prepare('SELECT backlog_item_id FROM sprint_items WHERE sprint_id = ? ORDER BY backlog_item_id')
        .all(successorId),
    ).toEqual([{ backlog_item_id: unfinished }, { backlog_item_id: noTasks }]);
    handle.sqlite.close();
  });
});

describe('sprint start readiness gate', () => {
  it('refuses the start when a scheduled item is no longer ready and leaves the sprint planned', async () => {
    const handle = seeded();
    const store = service(handle.sqlite);
    const closedEarly = addItem(handle.sqlite, 1, 'closed before the start');
    const sprint = await store.create(HUMAN, { project: 'P', name: 'readiness', goal: 'g' });
    await store.addItem(HUMAN, sprint.id, closedEarly);

    // The item moves on between scheduling and the start.
    handle.sqlite.prepare("UPDATE backlog_items SET status = 'done' WHERE id = ?").run(closedEarly);

    await expect(store.start(HUMAN, sprint.id)).rejects.toMatchObject({
      statusCode: 409,
      code: 'sprint_items_not_ready',
    });
    expect((await store.detail(HUMAN, sprint.id)).status).toBe('planned');
    expect(
      handle.sqlite.prepare('SELECT started_at FROM sprints WHERE id = ?').get(sprint.id),
    ).toEqual({ started_at: null });
    handle.sqlite.close();
  });
});
