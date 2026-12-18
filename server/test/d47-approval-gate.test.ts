// D47 (supersedes OD-2): For approval is a real acceptance gate owned by the
// human with Boss as delegate; the qa-reviewer role loses `approve`. The
// policy override lands via migration 0025 so an existing database keeps the
// revocation across restarts and the INSERT OR IGNORE seed never restores it.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/infrastructure/config/index.js';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { seedTaskDefaults } from '../src/modules/tasks/infrastructure/seed.js';
import { cpSync, readdirSync } from 'node:fs';
import { fakeOpenCode } from './chat-fakes.js';
import { issuePassVerdict, makeConfig, registerProject, tempDir } from './helpers.js';

const REGISTRY = {
  serverUrl: 'http://localhost:4096',
  boss: { name: 'boss', project: 'TaskFlow', session: 'ses_boss' },
  agents: [{ name: 'qa', project: 'TaskFlow', session: 'ses_qa', role: 'qa-reviewer' }],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-boss': { name: 'boss', kind: 'boss' },
    'tok-qa': { name: 'qa', kind: 'agent' },
  },
};

async function setupApp(): Promise<{ app: FastifyInstance; config: AppConfig }> {
  const dir = tempDir();
  const registryPath = `${dir}/agents.json`;
  writeFileSync(registryPath, JSON.stringify(REGISTRY));
  const projectsDir = `${dir}/projects`;
  mkdirSync(`${projectsDir}/TaskFlow`, { recursive: true });
  const peerAuthFile = `${dir}/peer-auth.json`;
  writeFileSync(peerAuthFile, JSON.stringify({ tokens: PEER_AUTH.tokens }));
  const config = makeConfig(
    dir,
    { LOBBY_REGISTRY_PATH: registryPath, LOBBY_PROJECTS_DIR: projectsDir },
    `${dir}/server.auth.json`,
    peerAuthFile,
  );
  const app = buildApp(config, { opencode: fakeOpenCode().integration });
  await registerProject(app, 'TaskFlow', join(projectsDir, 'TaskFlow'));
  return { app, config };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const post = (app: FastifyInstance, url: string, payload: unknown, token = 'tok-human') =>
  app.inject({ method: 'POST', url, headers: auth(token), payload });

async function createTask(app: FastifyInstance, token = 'tok-human'): Promise<number> {
  const res = await post(app, '/api/tasks', { project: 'TaskFlow', phase: 0, title: 'D47 flow' }, token);
  expect(res.statusCode).toBe(200);
  return (res.json() as { id: number }).id;
}

async function move(app: FastifyInstance, id: number, to: string, from: string, token = 'tok-human', note?: string): Promise<{ status: number; code?: string }> {
  const res = await post(app, `/api/tasks/${id}/move`, { to_status: to, expected_status: from, ...(note === undefined ? {} : { note }) }, token);
  return { status: res.statusCode, code: (res.json() as { error?: { code?: string } }).error?.code };
}

/** A migrations folder truncated to 0024 so a db can be parked pre-0025. */
function migrationsAt0024(dir: string): string {
  const source = migrationsFolder();
  const target = join(dir, 'migrations-at-0024');
  cpSync(source, target, { recursive: true });
  const journalPath = join(target, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: Array<{ idx: number }> };
  journal.entries = journal.entries.filter((entry) => entry.idx <= 24);
  writeFileSync(journalPath, JSON.stringify(journal, null, 2));
  return target;
}

describe('D47 role matrix', () => {
  it('qa-reviewer seeds without approve; human and boss keep it; the override keeps it that way', () => {
    const dir = tempDir();
    const handle = openDatabase(join(dir, 'd47.db'));
    runMigrations(handle.db, migrationsFolder());
    seedTaskDefaults(handle.sqlite);
    const roleCaps = (role: string): string[] =>
      (handle.sqlite
        .prepare('SELECT capability FROM role_permissions WHERE role = ? ORDER BY rowid')
        .all(role) as Array<{ capability: string }>).map((row) => row.capability);
    expect(roleCaps('qa-reviewer')).toEqual(['read', 'update', 'move', 'comment']);
    expect(roleCaps('human')).toContain('approve');
    expect(roleCaps('boss')).toContain('approve');
    const override = handle.sqlite
      .prepare("SELECT granted, changed_by FROM role_seat_overrides WHERE role = 'qa-reviewer' AND capability = 'approve'")
      .get() as { granted: number; changed_by: string } | undefined;
    expect(override).toMatchObject({ granted: 0, changed_by: 'migration:0025' });
    // Restarting (re-seeding) never restores the revoked capability.
    seedTaskDefaults(handle.sqlite);
    expect(roleCaps('qa-reviewer')).not.toContain('approve');
    handle.sqlite.close();
  });

  it('a database migrated from before 0025 loses the qa-reviewer approve row and the seed does not restore it', () => {
    const dir = tempDir();
    const parkedPath = join(dir, 'parked.db');
    const parked = openDatabase(parkedPath);
    runMigrations(parked.db, migrationsAt0024(dir));
    // Pre-0025 reality: the 0015 seat and an already-seeded approve row exist.
    parked.sqlite.prepare("INSERT OR IGNORE INTO role_permissions (role, capability) VALUES ('qa-reviewer', 'approve')").run();
    expect((parked.sqlite.prepare("SELECT COUNT(*) AS n FROM role_permissions WHERE role = 'qa-reviewer' AND capability = 'approve'").get() as { n: number }).n).toBe(1);
    parked.sqlite.close();

    const upgraded = openDatabase(parkedPath);
    runMigrations(upgraded.db, migrationsFolder());
    const pair = (): number =>
      (upgraded.sqlite.prepare("SELECT COUNT(*) AS n FROM role_permissions WHERE role = 'qa-reviewer' AND capability = 'approve'").get() as { n: number }).n;
    expect(pair()).toBe(0);
    expect(upgraded.sqlite.prepare("SELECT granted, changed_by FROM role_seat_overrides WHERE role = 'qa-reviewer' AND capability = 'approve'").get())
      .toMatchObject({ granted: 0, changed_by: 'migration:0025' });
    seedTaskDefaults(upgraded.sqlite);
    expect(pair()).toBe(0);
    expect(upgraded.sqlite.prepare('SELECT COUNT(*) AS n FROM task_approvals').get()).toEqual({ n: 0 });
    expect(upgraded.sqlite.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(upgraded.sqlite.pragma('foreign_key_check')).toEqual([]);
    upgraded.sqlite.close();
  });
});

describe('D47 acceptance-gate flow', () => {
  it('QA records the verdict and moves Testing -> For approval, but is refused at approve and at For approval -> Done; human and Boss accept', async () => {
    const { app } = await setupApp();
    // Boss creates (D47: the human is the acceptor - creating the task would
    // make the human approval a self-approval).
    const id = await createTask(app, 'tok-boss');
    expect((await move(app, id, 'On-going', 'To do')).status).toBe(200);
    // The move to Ready for testing auto-assigns the qa seat.
    expect((await move(app, id, 'Ready for testing', 'On-going', 'tok-human', 'handoff to QA')).status).toBe(200);
    expect((await move(app, id, 'Testing', 'Ready for testing', 'tok-qa')).status).toBe(200);

    // QA records the per-criterion pass verdict (read/update/verdict path).
    const verdictId = await issuePassVerdict(app, id, 'tok-qa');

    // QA moves Testing -> For approval (move capability, no approve needed).
    expect((await move(app, id, 'For approval', 'Testing', 'tok-qa', 'verdict recorded; awaiting human/Boss acceptance')).status).toBe(200);

    // QA must not approve and must not accept: no approve capability (403),
    // and with no approval in the pair the gate itself refuses the Done move.
    const qaApproval = await post(app, `/api/tasks/${id}/approvals`, { decision: 'approved', verdict_id: verdictId }, 'tok-qa');
    expect(qaApproval.statusCode).toBe(403);
    expect((qaApproval.json() as { error: { code: string } }).error.code).toBe('missing_capability');
    const qaDone = await move(app, id, 'Done', 'For approval', 'tok-qa');
    expect(qaDone.status).toBe(409);
    expect(qaDone.code).toBe('approval_required');

    // Human accepts (Boss path covered by the capability matrix test above).
    const humanApproval = await post(app, `/api/tasks/${id}/approvals`, { decision: 'approved', verdict_id: verdictId }, 'tok-human');
    expect(humanApproval.statusCode).toBe(200);
    expect((await move(app, id, 'Done', 'For approval', 'tok-human')).status).toBe(200);
    await app.close();
  });

  it('Boss accepts a task through the same gate', async () => {
    const { app } = await setupApp();
    const id = await createTask(app);
    for (const [to, from, token] of [['On-going', 'To do', 'tok-human'], ['Ready for testing', 'On-going', 'tok-human'], ['Testing', 'Ready for testing', 'tok-qa']] as const) {
      const res = await move(app, id, to, from, token, token === 'tok-human' ? 'handoff to QA' : undefined);
      expect(res.status).toBe(200);
    }
    const verdictId = await issuePassVerdict(app, id, 'tok-qa');
    expect((await move(app, id, 'For approval', 'Testing', 'tok-qa', 'verdict recorded; awaiting human/Boss acceptance')).status).toBe(200);
    expect((await post(app, `/api/tasks/${id}/approvals`, { decision: 'approved', verdict_id: verdictId }, 'tok-boss')).statusCode).toBe(200);
    expect((await move(app, id, 'Done', 'For approval', 'tok-boss')).status).toBe(200);
    await app.close();
  });
});
