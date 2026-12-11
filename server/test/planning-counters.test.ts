// Project registration seeds the per-project counters row in the same
// transaction as the project row (N-14), so numbering works on every new
// project and repeated startup remains insert-or-ignore.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { ProjectRegistryRepository } from '../src/modules/projects/infrastructure/project-registry-repository.js';
import { tempDir } from './helpers.js';

function migratedRepo(): {
  repo: ProjectRegistryRepository;
  db: ReturnType<typeof openDatabase>['sqlite'];
} {
  const dir = tempDir();
  const handle = openDatabase(join(dir, 'db.db'));
  runMigrations(handle.db, migrationsFolder());
  return { repo: new ProjectRegistryRepository(handle.sqlite), db: handle.sqlite };
}

const counters = (db: ReturnType<typeof openDatabase>['sqlite']) =>
  db.prepare('SELECT project_id, next_item_number, next_sprint_number FROM project_counters ORDER BY project_id').all();

describe('project registration counters', () => {
  it('inserts a 1/1 counter row with the project', () => {
    const { repo, db } = migratedRepo();
    const id = repo.insert({ name: 'P', path: '/p', createdBy: 'human', createdAt: 't' });
    expect(counters(db)).toEqual([{ project_id: id, next_item_number: 1, next_sprint_number: 1 }]);
    db.close();
  });

  it('does not fail or duplicate when the same project is registered again', () => {
    const { repo, db } = migratedRepo();
    const first = repo.insert({ name: 'P', path: '/p', createdBy: 'human', createdAt: 't' });
    const again = repo.insertIgnore({ name: 'P', path: '/p', createdBy: 'human', createdAt: 't' });
    expect(again).toBe(false);
    expect(counters(db)).toEqual([{ project_id: first, next_item_number: 1, next_sprint_number: 1 }]);
    db.close();
  });
});
