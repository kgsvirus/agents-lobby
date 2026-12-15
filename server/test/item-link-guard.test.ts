// Item link guard: a backlog item has exactly one work row (task id = item id).
// A second work row can never link to it or rewrite its text, and a backlog
// PATCH mirrors into its work row with a proper revision bump (or a clean 409,
// never a T18 500).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/infrastructure/config/index.js';
import {
  migrationsFolder,
  openDatabase,
  runMigrations,
} from '../src/infrastructure/database/client.js';
import { fakeOpenCode } from './chat-fakes.js';
import { makeConfig, registerProject, tempDir } from './helpers.js';

const REGISTRY = {
  serverUrl: 'http://localhost:4096',
  boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
  agents: [
    { name: 'sm', project: 'TaskFlow', session: 'ses_sm', role: 'scrum-master' },
    { name: 'dev', project: 'TaskFlow', session: 'ses_dev', role: 'developer' },
  ],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-boss': { name: 'boss', kind: 'boss' },
    'tok-sm': { name: 'sm', kind: 'agent' },
    'tok-dev': { name: 'dev', kind: 'agent' },
  },
};

async function setupFresh(): Promise<{ app: FastifyInstance; config: AppConfig }> {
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

const auth = (token = 'tok-human') => ({ authorization: `Bearer ${token}` });
const post = (app: FastifyInstance, url: string, payload: unknown) =>
  app.inject({ method: 'POST', url, headers: auth(), payload });
const patch = (app: FastifyInstance, url: string, payload: unknown) =>
  app.inject({ method: 'PATCH', url, headers: auth(), payload });
const get = (app: FastifyInstance, url: string) =>
  app.inject({ method: 'GET', url, headers: auth() });

async function createItem(
  app: FastifyInstance,
  title: string,
  description: string | null = null,
  acceptanceCriteria = 'green',
): Promise<{ id: number; number: number }> {
  const res = await post(app, '/api/backlog', {
    project: 'TaskFlow',
    title,
    type: 'feature',
    description,
    acceptance_criteria: acceptanceCriteria,
  });
  expect(res.statusCode).toBe(200);
  return res.json();
}

const WIDE_T18 = `
  DROP TRIGGER IF EXISTS T18_revision_guard;
  CREATE TRIGGER T18_revision_guard
  BEFORE UPDATE ON tasks
  WHEN (
    (NEW.title IS NOT OLD.title
     OR NEW.description IS NOT OLD.description
     OR NEW.acceptance_criteria IS NOT OLD.acceptance_criteria
     OR NEW.implementation_ref IS NOT OLD.implementation_ref)
    AND NEW.revision <> OLD.revision + 1
  ) OR (
    NEW.title IS OLD.title
    AND NEW.description IS OLD.description
    AND NEW.acceptance_criteria IS OLD.acceptance_criteria
    AND NEW.implementation_ref IS OLD.implementation_ref
    AND NEW.revision <> OLD.revision
  )
  BEGIN
    SELECT RAISE(ABORT, 'revision guard');
  END;
`;

/**
 * A post-merge schema (tasks.acceptance_criteria + widened T18) with item 88
 * and its work row 88, plus a legacy second linked row 1023 (the live incident
 * shape). `wideT18: false` keeps the migration-0021 T18 (no acceptance_criteria)
 * to exercise the clean-409 guard path.
 */
async function setupMerged(wideT18 = true): Promise<{ app: FastifyInstance; config: AppConfig; dbPath: string }> {
  const dir = tempDir();
  const dbPath = join(dir, 'merged.db');
  const handle = openDatabase(dbPath);
  runMigrations(handle.db, migrationsFolder());
  const db = handle.sqlite;
  db.exec('ALTER TABLE tasks ADD COLUMN acceptance_criteria text');
  if (wideT18) db.exec(WIDE_T18);
  db.prepare(
    "INSERT INTO registered_projects (id, name, path, created_at, created_by) VALUES (1, 'TaskFlow', 'E:/fixture', 't', 'human')",
  ).run();
  db.prepare('INSERT INTO project_counters (project_id, next_item_number, next_sprint_number) VALUES (1, 10, 1)').run();
  db.prepare(
    `INSERT INTO backlog_items
      (id, project_id, number, position, title, description, acceptance_criteria, type, estimate,
       status, created_by, created_at, updated_at)
     VALUES (88, 1, 1, 1, 'Original title', 'Original desc', 'Original AC', 'feature', NULL,
             'open', 'human', 't', 't')`,
  ).run();
  const insertTask = db.prepare(
    `INSERT INTO tasks
      (id, project_id, phase, title, description, acceptance_criteria, status, backlog_item_id,
       revision, implementation_ref_norm, created_by, created_at, updated_at)
     VALUES (?, 1, 0, ?, ?, ?, 'To do', 88, 1, '', 'human', 't', 't')`,
  );
  insertTask.run(88, 'Original title', 'Original desc', 'Original AC');
  insertTask.run(1023, 'Deploy task', null, null);
  db.prepare(
    `INSERT INTO task_events (task_id, actor, actor_kind, kind, ts)
     VALUES (88, 'human', 'human', 'created', 't'), (1023, 'human', 'human', 'created', 't')`,
  ).run();
  db.close();

  const registryPath = `${dir}/agents.json`;
  writeFileSync(registryPath, JSON.stringify(REGISTRY));
  const projectsDir = `${dir}/projects`;
  mkdirSync(`${projectsDir}/TaskFlow`, { recursive: true });
  const peerAuthPath = `${dir}/peer-auth.json`;
  writeFileSync(peerAuthPath, JSON.stringify({ tokens: PEER_AUTH.tokens }));
  const base = makeConfig(
    dir,
    { LOBBY_REGISTRY_PATH: registryPath, LOBBY_PROJECTS_DIR: projectsDir },
    `${dir}/server.auth.json`,
    peerAuthPath,
  );
  const config = { ...base, dbPath };
  const app = buildApp(config, { opencode: fakeOpenCode().integration });
  await app.ready();
  return { app, config, dbPath };
}

function row(config: AppConfig, sql: string, ...params: unknown[]): unknown {
  const db = new Database(config.dbPath, { readonly: true });
  try {
    return db.prepare(sql).get(...params);
  } finally {
    db.close();
  }
}

describe('item link guard', () => {
  it('refuses linking a second work row to an item that already has its own work row', async () => {
    const { app, config } = await setupFresh();
    try {
      await app.ready();
      const item = await createItem(app, 'Owned item');
      const own = await get(app, `/api/tasks/${item.id}`);
      expect(own.statusCode).toBe(200);
      expect(own.json().backlog_item_id).toBe(item.id);

      const taskCountBefore = row(config, 'SELECT COUNT(*) AS n FROM tasks') as { n: number };
      const created = await post(app, '/api/tasks', {
        project: 'TaskFlow',
        phase: 0,
        title: 'Second deploy row',
        backlog_item_id: item.id,
      });
      expect(created.statusCode).toBe(409);
      expect(created.json().error.code).toBe('item_already_has_work_row');
      expect(row(config, 'SELECT COUNT(*) AS n FROM tasks')).toEqual(taskCountBefore);

      const other = await post(app, '/api/tasks', {
        project: 'TaskFlow',
        phase: 0,
        title: 'Separate row',
      });
      expect(other.statusCode).toBe(200);
      const otherId = other.json().id as number;
      const before = row(config, 'SELECT * FROM tasks WHERE id = ?', otherId) as Record<string, unknown>;
      const eventsBefore = row(
        config,
        'SELECT COUNT(*) AS n FROM task_events WHERE task_id = ?',
        otherId,
      ) as { n: number };

      const refused = await patch(app, `/api/tasks/${otherId}`, { backlog_item_id: item.id });
      expect(refused.statusCode).toBe(409);
      expect(refused.json().error.code).toBe('item_already_has_work_row');
      expect(row(config, 'SELECT * FROM tasks WHERE id = ?', otherId)).toEqual(before);
      expect(row(config, 'SELECT COUNT(*) AS n FROM task_events WHERE task_id = ?', otherId)).toEqual(
        eventsBefore,
      );

      // The item's own work row keeps carrying the link (unlink and relink).
      expect((await patch(app, `/api/tasks/${item.id}`, { backlog_item_id: null })).statusCode).toBe(200);
      const relinked = await patch(app, `/api/tasks/${item.id}`, { backlog_item_id: item.id });
      expect(relinked.statusCode).toBe(200);
      expect(relinked.json().backlog_item_id).toBe(item.id);
    } finally {
      await app.close();
    }
  });

  it('mirrors task text to the item only for the own work row; a legacy second row never rewrites it', async () => {
    const { app, config } = await setupFresh();
    try {
      await app.ready();
      const item = await createItem(app, 'Item title', 'Item desc', 'Item AC');

      const ownEdit = await patch(app, `/api/tasks/${item.id}`, {
        title: 'Own title',
        description: 'Own desc',
      });
      expect(ownEdit.statusCode).toBe(200);
      expect(ownEdit.json()).toMatchObject({
        title: 'Own title',
        description: 'Own desc',
        revision: 2,
      });
      expect(
        row(config, 'SELECT title, description FROM backlog_items WHERE id = ?', item.id),
      ).toEqual({ title: 'Own title', description: 'Own desc' });

      const ownCriteria = await patch(app, `/api/tasks/${item.id}`, {
        acceptance_criteria: 'Own AC',
      });
      expect(ownCriteria.statusCode).toBe(200);
      expect(
        row(config, 'SELECT acceptance_criteria FROM backlog_items WHERE id = ?', item.id),
      ).toEqual({ acceptance_criteria: 'Own AC' });
      expect(ownCriteria.json().acceptance_criteria).toBe('Own AC');

      // A legacy second linked row: editing its text must leave the item alone.
      const raw = new Database(config.dbPath);
      const projectId = (
        raw.prepare("SELECT id FROM registered_projects WHERE name = 'TaskFlow'").get() as {
          id: number;
        }
      ).id;
      raw
        .prepare(
          `INSERT INTO tasks
            (id, project_id, phase, title, description, status, backlog_item_id, revision,
             implementation_ref_norm, created_by, created_at, updated_at)
           VALUES (1023, ?, 0, 'Deploy row', 'deploy desc', 'To do', ?, 1, '', 'human', 't', 't')`,
        )
        .run(projectId, item.id);
      raw
        .prepare(
          "INSERT INTO task_events (task_id, actor, actor_kind, kind, ts) VALUES (1023, 'human', 'human', 'created', 't')",
        )
        .run();
      raw.close();

      const secondEdit = await patch(app, '/api/tasks/1023', {
        title: 'Deploy edited',
        description: 'changed deploy',
      });
      expect(secondEdit.statusCode).toBe(200);
      expect(secondEdit.json()).toMatchObject({
        title: 'Deploy edited',
        description: 'changed deploy',
        backlog_item_id: item.id,
        revision: 2,
      });
      expect(
        row(config, 'SELECT title, description, acceptance_criteria FROM backlog_items WHERE id = ?', item.id),
      ).toEqual({ title: 'Own title', description: 'Own desc', acceptance_criteria: 'Own AC' });
    } finally {
      await app.close();
    }
  });

  it('backlog PATCH bumps the own work row correctly and restores item text without a T18 500', async () => {
    const { app, config } = await setupMerged();
    try {
      // A normal text change (own row differs) mirrors and bumps the own row;
      // the legacy second row is untouched.
      const bumped = await patch(app, '/api/backlog/88', {
        title: 'New title',
        description: 'New desc',
      });
      expect(bumped.statusCode).toBe(200);
      expect(row(config, 'SELECT title, description FROM backlog_items WHERE id = 88')).toEqual({
        title: 'New title',
        description: 'New desc',
      });
      const db = new Database(config.dbPath, { readonly: true });
      expect(
        db.prepare('SELECT id, title, description, revision FROM tasks ORDER BY id').all(),
      ).toEqual([
        { id: 88, title: 'New title', description: 'New desc', revision: 2 },
        { id: 1023, title: 'Deploy task', description: null, revision: 1 },
      ]);
      db.close();

      // Restore incident shape: the item text was overwritten while the own work
      // row already carries the target text. The PATCH must succeed (own row
      // unchanged, no phantom bump) instead of aborting in T18.
      const writer = new Database(config.dbPath);
      writer
        .prepare("UPDATE backlog_items SET title = 'Corrupted', description = 'corrupt desc' WHERE id = 88")
        .run();
      writer.close();
      const restored = await patch(app, '/api/backlog/88', {
        title: 'New title',
        description: 'New desc',
      });
      expect(restored.statusCode).toBe(200);
      expect(row(config, 'SELECT title, description FROM backlog_items WHERE id = 88')).toEqual({
        title: 'New title',
        description: 'New desc',
      });
      expect(row(config, 'SELECT revision FROM tasks WHERE id = 88')).toEqual({ revision: 2 });

      // Acceptance criteria mirrors and bumps on the merged schema too.
      const criteria = await patch(app, '/api/backlog/88', { acceptance_criteria: 'New AC' });
      expect(criteria.statusCode).toBe(200);
      expect(row(config, 'SELECT acceptance_criteria FROM tasks WHERE id = 88')).toEqual({
        acceptance_criteria: 'New AC',
      });
      expect(row(config, 'SELECT revision FROM tasks WHERE id = 88')).toEqual({ revision: 3 });
      expect(row(config, 'SELECT acceptance_criteria, revision FROM tasks WHERE id = 1023')).toEqual({
        acceptance_criteria: null,
        revision: 1,
      });
    } finally {
      await app.close();
    }
  });

  it('turns a T18 revision-guard abort on the backlog mirror into a clean 409 and rolls back', async () => {
    const { app, config } = await setupMerged(false);
    try {
      const itemBefore = row(config, 'SELECT * FROM backlog_items WHERE id = 88');
      const taskBefore = row(config, 'SELECT * FROM tasks WHERE id = 88');
      const res = await patch(app, '/api/backlog/88', { acceptance_criteria: 'Cannot bump' });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('revision_conflict');
      expect(row(config, 'SELECT * FROM backlog_items WHERE id = 88')).toEqual(itemBefore);
      expect(row(config, 'SELECT * FROM tasks WHERE id = 88')).toEqual(taskBefore);
    } finally {
      await app.close();
    }
  });
});
