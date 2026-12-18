// Server and web capability vocabularies must stay identical (R-69 / D8). The
// web bundle is a static export, so an old cached client can send a list without
// `plan`; the server answers `client_outdated` instead of reading it as a
// revocation. This test is the tripwire for the two constants drifting apart.
import { describe, expect, it } from 'vitest';
import { CAPABILITIES as SERVER_CAPABILITIES } from '../src/modules/tasks/domain/capabilities.js';
import { CAPABILITIES as WEB_CAPABILITIES } from '../../web/src/lib/tasks.js';
import { seedTaskDefaults } from '../src/modules/tasks/infrastructure/seed.js';
import { openDatabase } from '../src/infrastructure/database/client.js';
import { migrationsFolder, runMigrations } from '../src/infrastructure/database/client.js';
import { join } from 'node:path';
import { tempDir } from './helpers.js';

describe('capability parity', () => {
  it('server and web constants are the same array in the same order', () => {
    expect(WEB_CAPABILITIES).toEqual(SERVER_CAPABILITIES);
    expect([...SERVER_CAPABILITIES]).toEqual([
      'read',
      'create',
      'update',
      'assign',
      'claim',
      'move',
      'comment',
      'plan',
      'approve',
    ]);
  });

  it('the seeded matrix grants plan only to human, boss and scrum-master, and approve only to human, boss and qa-reviewer', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'fresh.db'));
    runMigrations(handle.db, migrationsFolder());
    seedTaskDefaults(handle.sqlite);
    const planning = handle.sqlite
      .prepare("SELECT role FROM role_permissions WHERE capability = 'plan' ORDER BY role")
      .all() as Array<{ role: string }>;
    expect(planning.map((row) => row.role)).toEqual(['boss', 'human', 'scrum-master']);
    const approvals = handle.sqlite
      .prepare("SELECT role FROM role_permissions WHERE capability = 'approve' ORDER BY role")
      .all() as Array<{ role: string }>;
    expect(approvals.map((row) => row.role)).toEqual(['boss', 'human', 'qa-reviewer']);
    // OD-1: self-claim is a developer capability (both developer seats).
    const claims = handle.sqlite
      .prepare("SELECT role FROM role_permissions WHERE capability = 'claim' ORDER BY role")
      .all() as Array<{ role: string }>;
    expect(claims.map((row) => row.role)).toEqual(['developer', 'senior-developer']);
    // Coordinator keeps the six pre-0012 capabilities (unchanged).
    const coordinator = handle.sqlite
      .prepare("SELECT capability FROM role_permissions WHERE role = 'coordinator' ORDER BY rowid")
      .all() as Array<{ capability: string }>;
    expect(coordinator.map((row) => row.capability)).toEqual([
      'read',
      'create',
      'update',
      'assign',
      'move',
      'comment',
    ]);
    expect(handle.sqlite.prepare('SELECT COUNT(*) AS n FROM role_permissions').get()).toEqual({ n: 53 });
    handle.sqlite.close();
  });
});
