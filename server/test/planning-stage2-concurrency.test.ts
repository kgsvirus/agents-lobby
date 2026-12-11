// NEW-02: a concurrent request marks a backlog item ready between the service's
// pre-read and its guarded UPDATE. Without an in-transaction re-read the CHECK
// failure surfaces as HTTP 500; the fix re-reads the status inside the write
// transaction and answers 400 validation_error with no change written.
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { seedTaskDefaults } from '../src/modules/tasks/infrastructure/seed.js';
import type { Caller } from '../src/modules/tasks/application/caller.js';
import { PlanningService } from '../src/modules/planning/application/planning-service.js';
import { BacklogRepository } from '../src/modules/planning/infrastructure/backlog-repository.js';
import type { BacklogStore } from '../src/modules/planning/application/ports.js';
import { tempDir } from './helpers.js';

const HUMAN: Caller = { name: 'human', kind: 'human', role: 'human', projects: null };

function seeded(dir: string) {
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

/** Delegates to the real store, but runs `interleave` once, immediately before
 *  the write transaction starts - i.e. after the service's pre-read. */
function interleavingStore(inner: BacklogRepository, interleave: () => void): BacklogStore {
  let fired = false;
  return new Proxy(inner, {
    get(target, property, receiver) {
      if (property === 'transaction') {
        return (fn: () => unknown) => {
          if (!fired) {
            fired = true;
            interleave();
          }
          return target.transaction(fn);
        };
      }
      const value = Reflect.get(target, property, receiver) as unknown;
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  }) as BacklogStore;
}

describe('planning service - NEW-02 concurrent ready + AC clear', () => {
  it('answers 400 validation_error (not 500) when the item becomes ready during the patch', async () => {
    const dir = tempDir();
    const writer = seeded(dir);
    const item = await new PlanningService({
      store: new BacklogRepository(writer.sqlite),
      listProjects: async () => [{ id: 1, name: 'P' }],
      linkedTasksOf: () => [],
      membershipsOf: () => [],
    }).create(HUMAN, { project: 'P', title: 'race', type: 'feature', acceptanceCriteria: 'green' });

    // The concurrent writer: a genuine second connection to the same database.
    const other = new Database(join(dir, 'db.db'));
    let interleaved = false;
    const service = new PlanningService({
      store: interleavingStore(new BacklogRepository(writer.sqlite), () => {
        other.prepare("UPDATE backlog_items SET status = 'ready' WHERE id = ?").run(item.id);
        interleaved = true;
      }),
      listProjects: async () => [{ id: 1, name: 'P' }],
      linkedTasksOf: () => [],
      membershipsOf: () => [],
    });

    await expect(
      service.update(HUMAN, item.id, { acceptanceCriteria: null }),
    ).rejects.toMatchObject({ statusCode: 400, code: 'validation_error' });

    expect(interleaved).toBe(true);
    // The external ready mark held; the refused patch wrote nothing.
    expect(
      writer.sqlite
        .prepare('SELECT status, acceptance_criteria FROM backlog_items WHERE id = ?')
        .get(item.id),
    ).toEqual({ status: 'ready', acceptance_criteria: 'green' });
    other.close();
    writer.sqlite.close();
  });
});
