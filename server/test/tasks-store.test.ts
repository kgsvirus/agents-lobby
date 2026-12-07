import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { openDatabase, runMigrations, migrationsFolder } from '../src/infrastructure/database/client.js';
import type { EventBus } from '../src/infrastructure/events/bus.js';
import { TaskService } from '../src/modules/tasks/application/task-service.js';
import { seedTaskDefaults } from '../src/modules/tasks/infrastructure/seed.js';
import { TaskRepository } from '../src/modules/tasks/infrastructure/task-repository.js';
import { tempDir } from './helpers.js';

const makeStore = (): TaskRepository => {
  const { sqlite, db } = openDatabase(join(tempDir(), 't.db'));
  runMigrations(db, migrationsFolder());
  seedTaskDefaults(sqlite);
  return new TaskRepository(sqlite);
};

describe('task store', () => {
  it('inserts a task in To do and reads it back', () => {
    const store = makeStore();
    const task = store.insert({ project: 'TaskFlow', phase: 3, title: 'Spec the board' });
    expect(task.status).toBe('To do');
    expect(task.id).toBeGreaterThan(0);
    expect(store.findById(task.id)?.title).toBe('Spec the board');
  });

  it('lists by project and phase, newest last', () => {
    const store = makeStore();
    store.insert({ project: 'TaskFlow', phase: 3, title: 'First' });
    store.insert({ project: 'TaskFlow', phase: 4, title: 'Other phase' });
    store.insert({ project: 'TaskFlow', phase: 3, title: 'Second' });
    store.insert({ project: 'Elsewhere', phase: 3, title: 'Other project' });

    const rows = store.list({ project: 'TaskFlow', phase: 3 });
    expect(rows.map((r) => r.title)).toEqual(['First', 'Second']);
  });

  it('refuses a duplicate external_ref per project', () => {
    const store = makeStore();
    store.insert({ project: 'TaskFlow', phase: 0, title: 'Original', externalRef: 'ref-1' });
    expect(() =>
      store.insert({ project: 'TaskFlow', phase: 0, title: 'Retry', externalRef: 'ref-1' }),
    ).toThrow(/UNIQUE constraint failed/);
    // The same ref is fine in another project.
    expect(() =>
      store.insert({ project: 'Elsewhere', phase: 0, title: 'Other', externalRef: 'ref-1' }),
    ).not.toThrow();
  });

  it('counts per project per phase and per status', () => {
    const store = makeStore();
    const first = store.insert({ project: 'TaskFlow', phase: 3, title: 'One' });
    store.insert({ project: 'TaskFlow', phase: 3, title: 'Two' });
    store.insert({ project: 'TaskFlow', phase: 5, title: 'Three' });
    store.insert({ project: 'Elsewhere', phase: 4, title: 'Four' });
    store.move(first.id, 'Done');

    const counts = store.counts();
    expect(counts.TaskFlow?.phases).toEqual([0, 0, 0, 2, 0, 1, 0, 0]);
    expect(counts.TaskFlow?.statuses).toEqual({
      'To do': 2,
      'On-going': 0,
      'Ready for testing': 0,
      Testing: 0,
      'For approval': 0,
      Done: 1,
    });
    expect(counts.Elsewhere?.phases).toEqual([0, 0, 0, 0, 1, 0, 0, 0]);
    expect(counts.Elsewhere?.statuses['To do']).toBe(1);
  });

  it('counts the tasks a project holds', () => {
    const store = makeStore();
    store.insert({ project: 'TaskFlow', phase: 0, title: 'One' });
    store.insert({ project: 'TaskFlow', phase: 1, title: 'Two' });
    store.insert({ project: 'Elsewhere', phase: 0, title: 'Other' });

    expect(store.countByProject('TaskFlow')).toBe(2);
    expect(store.countByProject('Elsewhere')).toBe(1);
    expect(store.countByProject('Missing')).toBe(0);
  });

  it('counts a project named __proto__ without polluting Object.prototype', () => {
    const store = makeStore();
    store.insert({ project: '__proto__', phase: 0, title: 'Prototype work' });

    const counts = store.counts();
    expect(Object.getPrototypeOf(counts)).toBeNull();
    expect(counts['__proto__']?.phases[0]).toBe(1);
    expect(({} as Record<string, unknown>).phases).toBeUndefined();
  });

  it('stores dependencies with the parent status joined', () => {
    const store = makeStore();
    const parent = store.insert({ project: 'TaskFlow', phase: 0, title: 'Parent' });
    const child = store.insert({ project: 'TaskFlow', phase: 0, title: 'Child' });

    store.addDependency(child.id, parent.id, 'Testing');
    expect(store.dependenciesOf(child.id)).toEqual([
      { dependsOnTaskId: parent.id, gateStatus: 'Testing', parentStatus: 'To do' },
    ]);

    store.move(parent.id, 'Testing');
    expect(store.dependenciesOf(child.id)[0]?.parentStatus).toBe('Testing');
  });

  it('replaces a role matrix row set', () => {
    const store = makeStore();
    expect(store.roles().developer).toEqual(['read', 'update', 'move', 'comment']);

    store.setRoleCapabilities('developer', ['read']);
    const roles = store.roles();
    expect(roles.developer).toEqual(['read']);
    expect(roles.human).toHaveLength(6);
  });

  it('lists a registry role named toString as an empty capability set', async () => {
    const store = makeStore();
    const service = new TaskService({
      store,
      bus: {} as unknown as EventBus,
      listProjects: async () => [],
      listAgentRoles: () => ['toString'],
    });

    const rows = await service.roles({ name: 'human', kind: 'human', role: null });
    expect(rows.find((row) => row.role === 'toString')).toEqual({
      role: 'toString',
      capabilities: [],
    });
  });
});
