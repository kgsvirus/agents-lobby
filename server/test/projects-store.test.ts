import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { openDatabase, runMigrations, migrationsFolder } from '../src/infrastructure/database/client.js';
import { ProjectRegistryRepository } from '../src/modules/projects/infrastructure/project-registry-repository.js';
import { tempDir } from './helpers.js';

const makeStore = (): { store: ProjectRegistryRepository; sqlite: Database.Database } => {
  const { sqlite, db } = openDatabase(join(tempDir(), 'p.db'));
  runMigrations(db, migrationsFolder());
  return { store: new ProjectRegistryRepository(sqlite), sqlite };
};

const row = (name: string, path: string): {
  name: string;
  path: string;
  createdBy: string;
  createdAt: string;
} => ({ name, path, createdBy: 'human', createdAt: '2026-12-08T00:00:00.000Z' });

describe('project registry store', () => {
  it('round-trips a project and orders the listing by name', () => {
    const { store } = makeStore();
    const taskFlowId = store.insert(row('TaskFlow', 'E:/projects/TaskFlow'));
    store.insert({ ...row('Agents-Lobby', 'E:/projects/Agents-Lobby'), createdAt: '2026-12-08T00:00:01.000Z' });

    expect(store.count()).toBe(2);
    expect(store.names()).toEqual(['Agents-Lobby', 'TaskFlow']);

    const taskFlow = { id: taskFlowId, name: 'TaskFlow', path: 'E:/projects/TaskFlow' };
    expect(store.byId(taskFlowId)).toEqual(taskFlow);
    expect(store.byName('TaskFlow')).toEqual(taskFlow);
    expect(store.byPath('E:/projects/TaskFlow')).toEqual(taskFlow);
    expect(store.all()).toEqual([
      { id: taskFlowId + 1, name: 'Agents-Lobby', path: 'E:/projects/Agents-Lobby' },
      taskFlow,
    ]);

    expect(store.remove(taskFlowId)).toBe(true);
    expect(store.count()).toBe(1);
    expect(store.byId(taskFlowId)).toBeNull();
    expect(store.remove(taskFlowId)).toBe(false);
  });

  it('refuses a duplicate name or path', () => {
    const { store } = makeStore();
    store.insert(row('TaskFlow', 'E:/projects/TaskFlow'));

    expect(() => store.insert(row('TaskFlow', 'E:/projects/Other'))).toThrow(
      /UNIQUE constraint failed/,
    );
    expect(() => store.insert(row('Other', 'E:/projects/TaskFlow'))).toThrow(
      /UNIQUE constraint failed/,
    );
    expect(store.count()).toBe(1);
  });

  it('ignores a duplicate insert instead of throwing', () => {
    const { store } = makeStore();

    expect(store.insertIgnore(row('TaskFlow', 'E:/projects/TaskFlow'))).toBe(true);
    expect(store.insertIgnore(row('TaskFlow', 'E:/projects/TaskFlow'))).toBe(false);

    expect(store.count()).toBe(1);
    expect(store.all()).toEqual([{ id: 1, name: 'TaskFlow', path: 'E:/projects/TaskFlow' }]);
  });

  it('survives an agents-mirror refresh', () => {
    const { store, sqlite } = makeStore();
    store.insert(row('TaskFlow', 'E:/projects/TaskFlow'));

    // AgentMirrorRepository.replaceAll wipes and reinserts the `projects`
    // mirror on every /api/agents read; the registry must not be affected.
    sqlite.exec("INSERT INTO projects (name) VALUES ('TaskFlow')");
    sqlite.exec('DELETE FROM projects');
    sqlite.exec("INSERT INTO projects (name) VALUES ('TaskFlow')");

    expect(store.all()).toEqual([
      { id: 1, name: 'TaskFlow', path: 'E:/projects/TaskFlow' },
    ]);
    expect(store.count()).toBe(1);
  });
});
