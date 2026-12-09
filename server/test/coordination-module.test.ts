import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { createCoordinationModule } from '../src/modules/coordination/coordination-module.js';
import { tempDir } from './helpers.js';

describe('coordination module', () => {
  it('composes the P0.1 repositories without registering routes', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'module.db'));
    runMigrations(handle.db, migrationsFolder());
    const module = createCoordinationModule(handle.sqlite);
    expect(module.deliveries.findById(1)).toBeNull();
    expect(module.rounds.find(1, 1)).toBeNull();
    expect(module.escalations.list()).toEqual([]);
    handle.sqlite.close();
  });
});
