// Startup seed: the lobby repository is the board's first project. These read
// the same database file directly because the registry's HTTP routes are not
// wired yet.
import { join, basename } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/infrastructure/config/index.js';
import { openDatabase } from '../src/infrastructure/database/client.js';
import { ProjectRegistryRepository } from '../src/modules/projects/infrastructure/project-registry-repository.js';
import { fakeOpenCode } from './chat-fakes.js';
import { makeConfig, tempDir } from './helpers.js';

async function boot(config: AppConfig): Promise<FastifyInstance> {
  const app = buildApp(config, { opencode: fakeOpenCode().integration });
  await app.ready();
  return app;
}

/** Read the registry through a second connection to the same database file. */
function registered(config: AppConfig): Array<{ name: string; path: string }> {
  const { sqlite } = openDatabase(config.dbPath);
  try {
    return new ProjectRegistryRepository(sqlite)
      .all()
      .map(({ name, path }) => ({ name, path }));
  } finally {
    sqlite.close();
  }
}

describe('lobby root seed', () => {
  it('registers the lobby root when the table is empty', async () => {
    const dir = tempDir();
    const config = makeConfig(dir);
    const app = await boot(config);
    await app.close();

    expect(registered(config)).toEqual([
      { name: basename(config.lobbyRoot), path: config.lobbyRoot },
    ]);
  });

  it('does not reseed while another project exists', async () => {
    const dir = tempDir();
    const config = makeConfig(dir);
    await (await boot(config)).close();

    const { sqlite } = openDatabase(config.dbPath);
    try {
      const repo = new ProjectRegistryRepository(sqlite);
      for (const project of repo.all()) repo.remove(project.id);
      repo.insert({
        name: 'TaskFlow',
        path: join(dir, 'projects', 'TaskFlow'),
        createdBy: 'human',
        createdAt: new Date().toISOString(),
      });
    } finally {
      sqlite.close();
    }

    await (await boot(config)).close();

    expect(registered(config)).toEqual([
      {
        name: 'TaskFlow',
        path: join(dir, 'projects', 'TaskFlow'),
      },
    ]);
  });

  it('reseeds once the table is empty again', async () => {
    const dir = tempDir();
    const config = makeConfig(dir);
    await (await boot(config)).close();

    const { sqlite } = openDatabase(config.dbPath);
    try {
      const repo = new ProjectRegistryRepository(sqlite);
      for (const project of repo.all()) repo.remove(project.id);
    } finally {
      sqlite.close();
    }

    await (await boot(config)).close();

    expect(registered(config)).toEqual([{ name: basename(dir), path: config.lobbyRoot }]);
  });
});
