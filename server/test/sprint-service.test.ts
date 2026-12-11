// Sprint service edge cases reached through the store: the unique-constraint
// backstops (a bypassed pre-check must still answer 409, never 500) and the
// completion classification for an item whose stored status is `dropped`.
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { seedTaskDefaults } from '../src/modules/tasks/infrastructure/seed.js';
import type { Caller } from '../src/modules/tasks/application/caller.js';
import { SprintService } from '../src/modules/planning/application/sprint-service.js';
import { SprintRepository } from '../src/modules/planning/infrastructure/sprint-repository.js';
import { BacklogRepository } from '../src/modules/planning/infrastructure/backlog-repository.js';
import type { SprintStore } from '../src/modules/planning/application/ports.js';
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

/** Delegates to the real store but forces chosen lookups to "not found", so a
 *  lifecycle write reaches the database's own constraint. */
function bypassingStore(
  inner: SprintRepository,
  lie: (property: string | symbol) => boolean,
): SprintStore {
  return new Proxy(inner, {
    get(target, property, receiver) {
      if (lie(property)) return () => null;
      const value = Reflect.get(target, property, receiver) as unknown;
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  }) as SprintStore;
}

function addReadyItem(sqlite: Database.Database, number: number, title: string): number {
  const created = sqlite
    .prepare(
      `INSERT INTO backlog_items
        (project_id, number, position, title, acceptance_criteria, type, status, created_by, created_at, updated_at)
       VALUES (1, ?, ?, ?, 'green', 'feature', 'ready', 'human', 't', 't')`,
    )
    .run(number, number, title);
  return Number(created.lastInsertRowid);
}

describe('sprint service - unique-constraint backstops', () => {
  it('maps a raw open-membership unique failure to 409 item_already_scheduled', async () => {
    const handle = seeded();
    const plain = service(handle.sqlite);
    const item = addReadyItem(handle.sqlite, 1, 'scheduled elsewhere');
    const a = await plain.create(HUMAN, { project: 'P', name: 'A', goal: 'g' });
    await plain.addItem(HUMAN, a.id, item);
    const b = await plain.create(HUMAN, { project: 'P', name: 'B', goal: 'g' });

    // The pre-check is bypassed: the partial unique is the only guard left.
    const bypassed = new SprintService({
      store: bypassingStore(new SprintRepository(handle.sqlite), (prop) => prop === 'findOpenMembershipForItem'),
      backlog: new BacklogRepository(handle.sqlite),
      listProjects: async () => [{ id: 1, name: 'P' }],
    });
    await expect(bypassed.addItem(HUMAN, b.id, item)).rejects.toMatchObject({
      statusCode: 409,
      code: 'item_already_scheduled',
    });
    expect(
      handle.sqlite.prepare('SELECT COUNT(*) AS n FROM sprint_items WHERE sprint_id = ?').get(b.id),
    ).toEqual({ n: 0 });
    handle.sqlite.close();
  });

  it('maps a raw active-sprint unique failure to 409 sprint_already_active', async () => {
    const handle = seeded();
    const plain = service(handle.sqlite);
    const itemA = addReadyItem(handle.sqlite, 1, 'a');
    const itemB = addReadyItem(handle.sqlite, 2, 'b');
    const a = await plain.create(HUMAN, { project: 'P', name: 'A', goal: 'g' });
    await plain.addItem(HUMAN, a.id, itemA);
    await plain.start(HUMAN, a.id);
    const b = await plain.create(HUMAN, { project: 'P', name: 'B', goal: 'g' });
    await plain.addItem(HUMAN, b.id, itemB);

    const bypassed = new SprintService({
      store: bypassingStore(new SprintRepository(handle.sqlite), (prop) => prop === 'countActive'),
      backlog: new BacklogRepository(handle.sqlite),
      listProjects: async () => [{ id: 1, name: 'P' }],
    });
    await expect(bypassed.start(HUMAN, b.id)).rejects.toMatchObject({
      statusCode: 409,
      code: 'sprint_already_active',
    });
    expect(handle.sqlite.prepare('SELECT status FROM sprints WHERE id = ?').get(b.id)).toEqual({
      status: 'planned',
    });
    handle.sqlite.close();
  });
});

describe('sprint service - completion classification', () => {
  it('never carries a dropped item into the successor', async () => {
    const handle = seeded();
    const store = service(handle.sqlite);
    const dropped = addReadyItem(handle.sqlite, 1, 'will be dropped');
    const done = addReadyItem(handle.sqlite, 2, 'will finish');
    const open = addReadyItem(handle.sqlite, 3, 'will carry');
    const sprint = await store.create(HUMAN, { project: 'P', name: 'closing', goal: 'g' });
    await store.addItem(HUMAN, sprint.id, dropped);
    await store.addItem(HUMAN, sprint.id, done);
    await store.addItem(HUMAN, sprint.id, open);
    await store.start(HUMAN, sprint.id);
    // Direct store write: the backlog drop route refuses a scheduled item, so
    // this is the only way to reach completion with a dropped membership.
    handle.sqlite.prepare("UPDATE backlog_items SET status = 'done' WHERE id = ?").run(done);
    handle.sqlite.prepare("UPDATE backlog_items SET status = 'dropped', dropped_at = 't' WHERE id = ?").run(dropped);
    const successor = await store.create(HUMAN, { project: 'P', name: 'next', goal: 'g' });

    await store.complete(HUMAN, sprint.id, successor.id);

    const rows = handle.sqlite
      .prepare('SELECT backlog_item_id, outcome FROM sprint_items WHERE sprint_id = ? ORDER BY backlog_item_id')
      .all(sprint.id) as Array<{ backlog_item_id: number; outcome: string }>;
    expect(rows).toEqual([
      { backlog_item_id: dropped, outcome: 'dropped' },
      { backlog_item_id: done, outcome: 'completed' },
      { backlog_item_id: open, outcome: 'carried' },
    ]);
    // Only the carried item is copied; the dropped item is never re-scheduled.
    expect(
      handle.sqlite.prepare('SELECT backlog_item_id FROM sprint_items WHERE sprint_id = ?').all(successor.id),
    ).toEqual([{ backlog_item_id: open }]);
    handle.sqlite.close();
  });
});
