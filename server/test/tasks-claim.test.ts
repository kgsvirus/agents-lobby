// OD-1: scoped developer self-claim. A developer may claim an unassigned task
// in its own registered project; the claim is atomic and auditable. Ownership
// is not a bump field, so the revision is untouched. Nothing else gains the
// capability.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { openDatabase, runMigrations, migrationsFolder } from '../src/infrastructure/database/client.js';
import { seedTaskDefaults } from '../src/modules/tasks/infrastructure/seed.js';
import { TaskRepository } from '../src/modules/tasks/infrastructure/task-repository.js';
import { fakeOpenCode } from './chat-fakes.js';
import { issuePassVerdict, makeConfig, registerProject, tempDir } from './helpers.js';

const REGISTRY = {
  serverUrl: 'http://localhost:4096',
  boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
  agents: [
    { name: 'dev', project: 'TaskFlow', session: 'ses_dev', role: 'developer' },
    { name: 'devb', project: 'TaskFlow', session: 'ses_devb', role: 'developer' },
    { name: 'dev2', project: 'Second', session: 'ses_dev2', role: 'developer' },
    { name: 'qa', project: 'TaskFlow', session: 'ses_qa', role: 'qa-reviewer' },
    { name: 'coord', project: 'TaskFlow', session: 'ses_coord', role: 'coordinator' },
  ],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-boss': { name: 'boss', kind: 'boss' },
    'tok-dev': { name: 'dev', kind: 'agent' },
    'tok-devb': { name: 'devb', kind: 'agent' },
    'tok-dev2': { name: 'dev2', kind: 'agent' },
    'tok-qa': { name: 'qa', kind: 'agent' },
    'tok-coord': { name: 'coord', kind: 'agent' },
  },
};

async function setupApp() {
  const dir = tempDir();
  writeFileSync(`${dir}/agents.json`, JSON.stringify(REGISTRY));
  const projectsDir = `${dir}/projects`;
  mkdirSync(`${projectsDir}/TaskFlow`, { recursive: true });
  mkdirSync(`${projectsDir}/Second`, { recursive: true });
  const peerAuthFile = `${dir}/peer-auth.json`;
  writeFileSync(peerAuthFile, JSON.stringify({ tokens: PEER_AUTH.tokens }));
  const config = makeConfig(
    dir,
    { LOBBY_REGISTRY_PATH: `${dir}/agents.json`, LOBBY_PROJECTS_DIR: projectsDir },
    `${dir}/absent-auth.json`,
    peerAuthFile,
  );
  const app = buildApp(config, { opencode: fakeOpenCode().integration });
  await registerProject(app, 'TaskFlow', join(projectsDir, 'TaskFlow'));
  await registerProject(app, 'Second', join(projectsDir, 'Second'));
  return { app };
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function createTask(app: Awaited<ReturnType<typeof setupApp>>['app']): Promise<number> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/tasks',
    headers: auth('tok-human'),
    payload: { project: 'TaskFlow', phase: 1, title: 'Claim me' },
  });
  expect(res.statusCode).toBe(200);
  return res.json().id as number;
}

const claim = (
  app: Awaited<ReturnType<typeof setupApp>>['app'],
  id: number,
  token: string,
) =>
  app.inject({
    method: 'POST',
    url: `/api/tasks/${id}/claim`,
    headers: auth(token),
  });

const detail = async (
  app: Awaited<ReturnType<typeof setupApp>>['app'],
  id: number,
) => (await app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: auth('tok-human') })).json();

describe('OD-1 scoped self-claim', () => {
  it('lets a developer claim an unassigned task in its own project with event evidence and no revision bump', async () => {
    const { app } = await setupApp();
    const id = await createTask(app);

    const res = await claim(app, id, 'tok-dev');
    expect(res.statusCode).toBe(200);
    expect(res.json().assignee).toBe('dev');
    expect(res.json().status).toBe('On-going');
    expect(res.json().revision).toBe(1);

    const body = await detail(app, id);
    expect(body.status).toBe('On-going');
    // One event only: the claim is the assignment, no extra kind.
    const events = body.events as Array<{ kind: string; field: string; actor: string; actor_kind: string; old_value: string | null; new_value: string }>;
    expect(events.map((event) => event.kind)).toEqual(['created', 'assigned']);
    const event = events.at(-1)!;
    expect(event.field).toBe('assignee');
    expect(event.actor).toBe('dev');
    expect(event.actor_kind).toBe('agent');
    expect(event.old_value).toBeNull();
    expect(event.new_value).toBe('dev');
  });

  it('refuses a second claim and leaves the first assignee untouched', async () => {
    const { app } = await setupApp();
    const id = await createTask(app);
    expect((await claim(app, id, 'tok-dev')).statusCode).toBe(200);
    const before = await detail(app, id);

    const second = await claim(app, id, 'tok-devb');
    expect(second.statusCode).toBe(409);
    expect(second.json().error.code).toBe('task_already_assigned');

    const body = await detail(app, id);
    expect(body.assignee).toBe('dev');
    expect(body.status).toBe('On-going');
    expect(body.revision).toBe(1);
    // Nothing moved: same events, same status.
    expect(body.events).toEqual(before.events);
  });

  it('refuses a claim from an agent of another project (membership gate)', async () => {
    const { app } = await setupApp();
    const id = await createTask(app);

    const res = await claim(app, id, 'tok-dev2');
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('project_forbidden');
    expect((await detail(app, id)).assignee).toBeNull();
  });

  it('refuses roles without the claim capability, including human and boss', async () => {
    const { app } = await setupApp();
    const id = await createTask(app);

    for (const token of ['tok-qa', 'tok-coord', 'tok-human', 'tok-boss']) {
      const res = await claim(app, id, token);
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe('missing_capability');
      expect(res.json().error.details).toEqual({ capability: 'claim' });
    }
    expect((await detail(app, id)).assignee).toBeNull();
  });

  it('keeps exactly one winner under concurrent claims', async () => {
    const { app } = await setupApp();
    const id = await createTask(app);

    const [a, b] = await Promise.all([claim(app, id, 'tok-dev'), claim(app, id, 'tok-devb')]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);

    const body = await detail(app, id);
    expect(['dev', 'devb']).toContain(body.assignee);
    expect(body.revision).toBe(1);
  });

  it('refuses a claim on a Done task', async () => {    const { app } = await setupApp();
    const id = await createTask(app);

    // Reach Done through the real gate: bind evidence, approve, then move.
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/tasks/${id}`,
      headers: auth('tok-human'),
      payload: { implementation_ref: 'abc1234' },
    });
    expect(patched.statusCode).toBe(200);
    const approved = await app.inject({
      method: 'POST',
      url: `/api/tasks/${id}/approvals`,
      headers: auth('tok-boss'),
      payload: { decision: 'approved', verdict_id: await issuePassVerdict(app, id) },
    });
    expect([200, 201]).toContain(approved.statusCode);
    const moved = await app.inject({
      method: 'POST',
      url: `/api/tasks/${id}/move`,
      headers: auth('tok-human'),
      payload: { to_status: 'Done', expected_status: 'To do' },
    });
    expect(moved.statusCode).toBe(200);

    const res = await claim(app, id, 'tok-dev');
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('task_terminal');
  });

  it('the conditional update itself refuses a second claim across two connections', () => {
    // The HTTP test cannot interleave two claims (the critical section is
    // synchronous), so this guards the atomic WHERE clause directly: a second
    // connection must see the committed assignee and refuse the update.
    const path = join(tempDir(), 'claim.db');
    const { sqlite: sqliteA, db } = openDatabase(path);
    runMigrations(db, migrationsFolder());
    seedTaskDefaults(sqliteA);
    const { sqlite: sqliteB } = openDatabase(path);
    const projectId = Number(
      sqliteA
        .prepare('INSERT INTO registered_projects (name, path, created_at, created_by) VALUES (?, ?, ?, ?)')
        .run('Claim', '/claim', new Date().toISOString(), 'human').lastInsertRowid,
    );
    const storeA = new TaskRepository(sqliteA);
    const storeB = new TaskRepository(sqliteB);
    const task = storeA.insert({ projectId, phase: 1, title: 'Store-level claim' });

    expect(storeA.claim(task.id, 'dev')).toBe(true);
    expect(storeB.claim(task.id, 'devb')).toBe(false);
    expect(storeB.findById(task.id)?.assignee).toBe('dev');
    expect(storeB.findById(task.id)?.revision).toBe(1);
    sqliteA.close();
    sqliteB.close();
  });
});
