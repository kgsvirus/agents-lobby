// Planning service edge cases that the HTTP fixtures cannot reach: write-lock
// contention (503 database_busy) and the completion gate's linked-task arms
// (the link column arrives in a later stage; the reader is injected for now).
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { seedTaskDefaults } from '../src/modules/tasks/infrastructure/seed.js';
import type { Caller } from '../src/modules/tasks/application/caller.js';
import { PlanningService } from '../src/modules/planning/application/planning-service.js';
import { BacklogRepository } from '../src/modules/planning/infrastructure/backlog-repository.js';
import { tempDir } from './helpers.js';

const HUMAN: Caller = { name: 'human', kind: 'human', role: 'human', projects: null };

function seededDb(dir: string, options: { timeout?: number } = {}) {
  const handle = openDatabase(join(dir, 'db.db'), options);
  runMigrations(handle.db, migrationsFolder());
  seedTaskDefaults(handle.sqlite);
  handle.sqlite
    .prepare(
      "INSERT OR IGNORE INTO registered_projects (id, name, path, created_at, created_by) VALUES (1, 'P', '/p', 't', 'human')",
    )
    .run();
  handle.sqlite
    .prepare(
      'INSERT OR IGNORE INTO project_counters (project_id, next_item_number, next_sprint_number) VALUES (1, 1, 1)',
    )
    .run();
  return handle;
}

const serviceFor = (
  sqlite: Database.Database,
  linkedTasks: Array<{ status: string }> = [],
  memberships: Array<{ removedAt: string | null }> = [],
) =>
  new PlanningService({
    store: new BacklogRepository(sqlite),
    listProjects: async () => [{ id: 1, name: 'P' }],
    linkedTasksOf: () => linkedTasks,
    membershipsOf: () => memberships,
  });

describe('planning service - concurrency', () => {
  it('maps a held write lock to 503 database_busy and succeeds after release', async () => {
    const dir = tempDir();
    const holder = seededDb(dir);
    const service = serviceFor(seededDb(dir, { timeout: 50 }).sqlite, [], []);

    holder.sqlite.exec('BEGIN IMMEDIATE');
    holder.sqlite.prepare('UPDATE project_counters SET next_item_number = next_item_number WHERE project_id = 1').run();
    await expect(
      service.create(HUMAN, { project: 'P', title: 'blocked', type: 'feature' }),
    ).rejects.toMatchObject({ statusCode: 503, code: 'database_busy' });
    holder.sqlite.exec('COMMIT');

    const created = await service.create(HUMAN, { project: 'P', title: 'after', type: 'feature' });
    expect(created).toMatchObject({ number: 1, position: 1, status: 'open' });
    holder.sqlite.close();
  });
});

describe('planning service - completion gate', () => {
  async function readyItem(service: PlanningService): Promise<number> {
    const item = await service.create(HUMAN, {
      project: 'P',
      title: 'gate',
      type: 'feature',
      acceptanceCriteria: 'green',
    });
    await service.ready(HUMAN, item.id);
    return item.id;
  }

  it('completes when every linked task is Done', async () => {
    const dir = tempDir();
    const handle = seededDb(dir);
    const service = serviceFor(handle.sqlite, [{ status: 'Done' }, { status: 'Done' }]);
    const id = await readyItem(service);
    const done = await service.done(HUMAN, id);
    expect(done.status).toBe('done');
    expect(done.doneOverrideActor).toBeNull();
    handle.sqlite.close();
  });

  it('refuses with item_not_completable{reason:open_tasks}', async () => {
    const dir = tempDir();
    const handle = seededDb(dir);
    const service = serviceFor(handle.sqlite, [{ status: 'Done' }, { status: 'To do' }]);
    const id = await readyItem(service);
    await expect(service.done(HUMAN, id)).rejects.toMatchObject({
      statusCode: 409,
      code: 'item_not_completable',
      details: { reason: 'open_tasks' },
    });
    handle.sqlite.close();
  });

  it('refuses a drop while a membership is open (item_scheduled)', async () => {
    const dir = tempDir();
    const handle = seededDb(dir);
    const service = serviceFor(handle.sqlite, [], [{ removedAt: null }]);
    const item = await service.create(HUMAN, { project: 'P', title: 'scheduled', type: 'feature' });
    await expect(service.drop(HUMAN, item.id)).rejects.toMatchObject({
      statusCode: 409,
      code: 'item_scheduled',
    });
    handle.sqlite.close();
  });

  it('refuses to reopen a done item while a membership is open (item_scheduled)', async () => {
    const dir = tempDir();
    const handle = seededDb(dir);
    const service = serviceFor(handle.sqlite, [{ status: 'Done' }], [{ removedAt: null }]);
    const item = await service.create(HUMAN, {
      project: 'P',
      title: 'scheduled done',
      type: 'feature',
      acceptanceCriteria: 'green',
    });
    await service.ready(HUMAN, item.id);
    await service.done(HUMAN, item.id);
    await expect(service.reopen(HUMAN, item.id)).rejects.toMatchObject({
      statusCode: 409,
      code: 'item_scheduled',
    });
    // A closed membership no longer blocks it.
    const handle2 = seededDb(tempDir());
    const free = serviceFor(handle2.sqlite, [{ status: 'Done' }], [{ removedAt: 't' }]);
    const other = await free.create(HUMAN, {
      project: 'P',
      title: 'free done',
      type: 'feature',
      acceptanceCriteria: 'green',
    });
    await free.ready(HUMAN, other.id);
    await free.done(HUMAN, other.id);
    await expect(free.reopen(HUMAN, other.id)).resolves.toMatchObject({ status: 'open' });
    handle.sqlite.close();
    handle2.sqlite.close();
  });

  it('a second connection creates the next number and position successfully', async () => {
    const dir = tempDir();
    const first = seededDb(dir);
    const second = seededDb(dir);
    const serviceA = serviceFor(first.sqlite);
    const serviceB = serviceFor(second.sqlite);
    const a = await serviceA.create(HUMAN, { project: 'P', title: 'a', type: 'feature' });
    const b = await serviceB.create(HUMAN, { project: 'P', title: 'b', type: 'feature' });
    expect([a.number, a.position]).toEqual([1, 1]);
    expect([b.number, b.position]).toEqual([2, 2]);
    first.sqlite.close();
    second.sqlite.close();
  });
});
