// ACM delivery ordering: the delivery row is inserted before the prompt is
// sent, so a failed insert must never reach the agent.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { EventBus } from '../src/infrastructure/events/bus.js';
import { AcmService } from '../src/modules/coordination/acm/acm-service.js';
import type { AcmRepository } from '../src/modules/coordination/acm/acm-repository.js';
import { seedTaskDefaults } from '../src/modules/tasks/infrastructure/seed.js';
import { TaskRepository } from '../src/modules/tasks/infrastructure/task-repository.js';
import { tempDir } from './helpers.js';

describe('ACM delivery order', () => {
  it('does not prompt when the delivery row cannot be inserted', async () => {
    const { sqlite, db } = openDatabase(join(tempDir(), 'delivery-order.db'));
    runMigrations(db, migrationsFolder());
    seedTaskDefaults(sqlite);
    const projectId = Number(
      sqlite
        .prepare(
          "INSERT INTO registered_projects (name, path, created_at, created_by) VALUES ('P', '/P', 't', 'human')",
        )
        .run().lastInsertRowid,
    );
    const tasks = new TaskRepository(sqlite);
    const task = tasks.insert({ projectId, phase: 1, title: 'Delivery order', assignee: 'dev' });

    const promptCalls: string[] = [];
    const failingStore = {
      insertDelivery: () => {
        throw new Error('insert failed');
      },
    } as unknown as AcmRepository;
    const service = new AcmService({
      store: failingStore,
      tasks,
      bus: new EventBus(sqlite),
      registry: () => ({
        serverUrl: null,
        boss: null,
        agents: [{ name: 'dev', project: 'P', session: 'ses_dev' }],
      }),
      prompts: {
        isAvailable: () => true,
        async prompt(sessionId) {
          promptCalls.push(sessionId);
        },
      },
      listProjects: async () => [{ id: projectId, name: 'P' }],
    });

    await expect(
      service.deliver(
        { name: 'human', kind: 'human', role: 'human', projects: null },
        task.id,
      ),
    ).rejects.toThrow('insert failed');
    expect(promptCalls).toEqual([]);
    sqlite.close();
  });
});
