// 0009: tasks store project_id with a real FK; the wire keeps the project name.
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import {
  migrationsFolder,
  openDatabase,
  runMigrations,
} from '../src/infrastructure/database/client.js';
import { TaskRepository } from '../src/modules/tasks/infrastructure/task-repository.js';
import { tempDir } from './helpers.js';

function setup() {
  const { sqlite, db } = openDatabase(join(tempDir(), 'p.db'));
  runMigrations(db, migrationsFolder());
  sqlite
    .prepare('INSERT INTO registered_projects (name, path, created_at, created_by) VALUES (?, ?, ?, ?)')
    .run('TaskFlow', '/projects/TaskFlow', '2026-12-09T00:00:00Z', 'human');
  const id = (
    sqlite.prepare("SELECT id FROM registered_projects WHERE name = 'TaskFlow'").get() as { id: number }
  ).id;
  return { sqlite, id };
}

describe('tasks.project_id (0009)', () => {
  it('stores the id and serves the name', () => {
    const { sqlite, id } = setup();
    const store = new TaskRepository(sqlite);
    const task = store.insert({ projectId: id, phase: 0, title: 'Wire it' });
    expect(task.projectId).toBe(id);
    expect(task.project).toBe('TaskFlow');
    expect(store.findById(task.id)).toMatchObject({ projectId: id, project: 'TaskFlow' });
    sqlite.close();
  });

  it('refuses a project id that is not registered', () => {
    const { sqlite } = setup();
    const store = new TaskRepository(sqlite);
    expect(() => store.insert({ projectId: 999_999, phase: 0, title: 'Orphan' })).toThrow(
      /FOREIGN KEY constraint failed/,
    );
    sqlite.close();
  });

  it('refuses to delete a project that still holds tasks', () => {
    const { sqlite, id } = setup();
    const store = new TaskRepository(sqlite);
    store.insert({ projectId: id, phase: 0, title: 'Keep me' });
    expect(() => sqlite.prepare('DELETE FROM registered_projects WHERE id = ?').run(id)).toThrow(
      /FOREIGN KEY constraint failed/,
    );
    sqlite.close();
  });
});
