// Workflow 1:1 T6 - the one-shot merge. Always runs against a COPY of a
// verified backup (never the live DB), applies the pending additive migrations
// to that copy, then verifies the merged object, orphan rule, idempotence,
// acceptance_criteria bump and type-profile gate.
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import {
  migrationsFolder,
  openDatabase,
  runMigrations,
} from '../src/infrastructure/database/client.js';
import { mergeTasksIntoItems } from '../src/scripts/merge-tasks-into-items.js';
import { fakeOpenCode } from './chat-fakes.js';
import { makeConfig, tempDir } from './helpers.js';

function integrityOk(path: string): boolean {
  const db = new Database(path, { readonly: true });
  try {
    const integrity = db.pragma('integrity_check') as Array<{ integrity_check: string }>;
    return (
      integrity.length === 1 &&
      integrity[0]?.integrity_check === 'ok' &&
      (db.pragma('foreign_key_check') as unknown[]).length === 0
    );
  } finally {
    db.close();
  }
}

function createFixtureBackup(): string {
  const dir = tempDir();
  const path = join(dir, 'verified-fixture.db');
  const handle = openDatabase(path);
  runMigrations(handle.db, migrationsFolder());
  const db = handle.sqlite;
  db.prepare(
    "INSERT INTO registered_projects (id, name, path, created_at, created_by) VALUES (1, 'Agents-Lobby', 'E:/fixture', 't', 'human')",
  ).run();
  const insertItem = db.prepare(
    `INSERT INTO backlog_items
      (id, project_id, number, position, title, description, acceptance_criteria, type,
       estimate, status, created_by, created_at, updated_at)
     VALUES (?, 1, ?, ?, ?, NULL, 'green', ?, NULL, 'ready', 'human', 't', 't')`,
  );
  insertItem.run(1, 1, 1, 'Feature one', 'feature');
  insertItem.run(2, 2, 2, 'Research one', 'research');
  const insertTask = db.prepare(
    `INSERT INTO tasks
      (id, project_id, phase, title, description, assignee, status, backlog_item_id,
       revision, implementation_ref, implementation_ref_norm, created_by, created_at,
       updated_at, handoff_note)
     VALUES (?, 1, 4, ?, NULL, 'Mani', ?, ?, 1, NULL, '', 'human', 't', 't', NULL)`,
  );
  insertTask.run(10, 'Feature task A', 'Done', 1);
  insertTask.run(11, 'Feature task B', 'Done', 1);
  insertTask.run(20, 'Research task', 'Done', 2);
  insertTask.run(30, 'Sprint 16 deploy: the one-object merge window', 'On-going', null);
  insertTask.run(31, 'Workflow 1:1 programme', 'On-going', null);
  insertTask.run(40, 'Old probe task', 'Done', null);
  db.prepare(
    `INSERT INTO task_approvals
      (id, task_id, revision, implementation_ref, implementation_ref_norm, decision,
       actor, actor_kind, body, ts)
     VALUES (1, 10, 1, NULL, '', 'approved', 'Nia', 'agent', NULL, 't')`,
  ).run();
  db.prepare(
    `INSERT INTO task_approvals
      (id, task_id, revision, implementation_ref, implementation_ref_norm, decision,
       actor, actor_kind, body, ts)
     VALUES (2, 20, 1, NULL, '', 'approved', 'Nia', 'agent', NULL, 't')`,
  ).run();
  db.prepare(
    `INSERT INTO task_events (task_id, actor, actor_kind, kind, ts)
     VALUES (10, 'human', 'human', 'created', 't'), (20, 'human', 'human', 'created', 't'),
            (30, 'human', 'human', 'created', 't'), (40, 'human', 'human', 'created', 't')`,
  ).run();
  db.prepare(
    `INSERT INTO task_deliveries
      (task_id, project, to_agent, session, state, created_by, created_at, updated_at)
     VALUES (10, 'Agents-Lobby', 'Mani', 'ses', 'accepted', 'human', 't', 't')`,
  ).run();
  db.close();
  if (!integrityOk(path)) throw new Error('fixture backup is not verified');
  return path;
}

function findVerifiedBackup(): string {
  const root = tempDir();
  const candidates: string[] = [];
  if (process.env.LOBBY_MERGE_TEST_BACKUP) {
    candidates.push(resolve(process.env.LOBBY_MERGE_TEST_BACKUP));
  }
  const roots = [process.cwd()];
  try {
    const common = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      encoding: 'utf8',
    }).trim();
    roots.push(resolve(common, '..'));
  } catch {
    /* not a git checkout - fall back to cwd only */
  }
  for (const repoRoot of roots) {
    const dir = join(repoRoot, '.data', 'backups');
    if (!existsSync(dir)) continue;
    const files = readdirSync(dir)
      .filter((name) => /^dev-\d{8}T\d{6}Z\.db$/.test(name))
      .map((name) => join(dir, name))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    candidates.push(...files);
  }
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    if (!integrityOk(candidate)) continue;
    const db = new Database(candidate, { readonly: true });
    try {
      const tasks = (db.prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n;
      const items = (db.prepare('SELECT COUNT(*) AS n FROM backlog_items').get() as { n: number })
        .n;
      const merged =
        db
          .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'task_item_merge'")
          .get() !== undefined;
      if (tasks > 0 && items > 0 && !merged) return candidate;
    } finally {
      db.close();
    }
  }
  void root;
  return createFixtureBackup();
}

function copyAndMigrate(sourceBackup: string, dir: string): string {
  const copy = join(dir, 'merge-copy.db');
  copyFileSync(sourceBackup, copy);
  const handle = openDatabase(copy);
  runMigrations(handle.db, migrationsFolder());
  handle.sqlite.close();
  return copy;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

async function appOnDb(dbPath: string): Promise<FastifyInstance> {
  const dir = tempDir();
  const registryPath = `${dir}/agents.json`;
  writeFileSync(
    registryPath,
    JSON.stringify({
      serverUrl: 'http://localhost:4096',
      boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
      agents: [
        { name: 'qa', project: 'Agents-Lobby', session: 'ses_qa', role: 'qa-reviewer' },
        { name: 'dev', project: 'Agents-Lobby', session: 'ses_dev', role: 'developer' },
      ],
    }),
  );
  const projectsDir = `${dir}/projects`;
  mkdirSync(`${projectsDir}/Agents-Lobby`, { recursive: true });
  const peerAuthPath = `${dir}/peer-auth.json`;
  writeFileSync(
    peerAuthPath,
    JSON.stringify({
      tokens: {
        'tok-human': { name: 'human', kind: 'human' },
        'tok-boss': { name: 'boss', kind: 'boss' },
        'tok-qa': { name: 'qa', kind: 'agent' },
        'tok-dev': { name: 'dev', kind: 'agent' },
      },
    }),
  );
  const base = makeConfig(
    dir,
    { LOBBY_REGISTRY_PATH: registryPath, LOBBY_PROJECTS_DIR: projectsDir },
    `${dir}/server.auth.json`,
    peerAuthPath,
  );
  const config = { ...base, dbPath };
  const app = buildApp(config, { opencode: fakeOpenCode().integration });
  await app.ready();
  return app;
}

const auth = (token = 'tok-human') => ({ authorization: `Bearer ${token}` });

describe('one-shot merge', () => {
  it('merges linked pairs, re-points audit rows, applies the orphan rule and refuses a second run', () => {
    const sourceBackup = findVerifiedBackup();
    expect(integrityOk(sourceBackup)).toBe(true);
    const dir = tempDir();
    const copy = copyAndMigrate(sourceBackup, dir);

    const beforeDb = new Database(copy, { readonly: true });
    expect(
      beforeDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'task_item_merge'")
        .get(),
    ).toBeUndefined();
    expect(
      beforeDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'task_item_map'")
        .get(),
    ).toBeUndefined();
    const beforeTasks = beforeDb.prepare('SELECT * FROM tasks ORDER BY id').all() as Array<{
      id: number;
      title: string;
      status: string;
      backlog_item_id: number | null;
    }>;
    const countsBefore = {
      events: (beforeDb.prepare('SELECT COUNT(*) n FROM task_events').get() as { n: number }).n,
      approvals: (beforeDb.prepare('SELECT COUNT(*) n FROM task_approvals').get() as { n: number })
        .n,
      verdicts: (beforeDb.prepare('SELECT COUNT(*) n FROM task_verdicts').get() as { n: number })
        .n,
      deliveries: (beforeDb.prepare('SELECT COUNT(*) n FROM task_deliveries').get() as { n: number })
        .n,
      handoffs: (beforeDb.prepare('SELECT COUNT(*) n FROM task_handoffs').get() as { n: number }).n,
      blockers: (beforeDb.prepare('SELECT COUNT(*) n FROM task_blockers').get() as { n: number }).n,
      bypass: (
        beforeDb.prepare('SELECT COUNT(*) n FROM task_bypass_authorizations').get() as { n: number }
      ).n,
    };
    const linkedBefore = new Map<number, number[]>();
    const liveOrphans: number[] = [];
    const doneOrphans: number[] = [];
    for (const task of beforeTasks) {
      if (task.backlog_item_id !== null) {
        const list = linkedBefore.get(task.backlog_item_id) ?? [];
        list.push(task.id);
        linkedBefore.set(task.backlog_item_id, list);
      } else if (task.status === 'Done') {
        doneOrphans.push(task.id);
      } else {
        liveOrphans.push(task.id);
      }
    }
    beforeDb.close();

    const result = mergeTasksIntoItems(copy, {
      backupPath: sourceBackup,
      rollbackPoint: 'test-backup-rollback-point',
      now: '2026-12-15T00:00:00.000Z',
    });
    expect(result.status).toBe('merged');

    const db = new Database(copy, { readonly: true });
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }]);
    const marker = db.prepare('SELECT * FROM task_item_merge WHERE id = 1').get() as Record<
      string,
      unknown
    >;
    expect(marker).toMatchObject({
      backup_path: resolve(sourceBackup),
      rollback_point: 'test-backup-rollback-point',
      original_tasks: beforeTasks.length,
    });
    const mapping = db.prepare('SELECT * FROM task_item_map').all() as Array<{
      old_task_id: number;
      disposition: string;
      item_id: number | null;
      canonical_task_id: number;
    }>;
    expect(mapping).toHaveLength(beforeTasks.length);
    const mapByOld = new Map(mapping.map((row) => [row.old_task_id, row]));
    for (const task of beforeTasks) expect(mapByOld.has(task.id)).toBe(true);
    for (const row of mapping) {
      expect(
        db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(row.canonical_task_id),
      ).toBeDefined();
    }

    // Every linked group collapses to exactly one row carrying the item's id.
    for (const [itemId, oldTaskIds] of linkedBefore) {
      for (const oldId of oldTaskIds) {
        const row = mapByOld.get(oldId)!;
        expect(row.disposition).toBe('merged');
        expect(row.item_id).toBe(itemId);
        expect(row.canonical_task_id).toBe(itemId);
      }
      const canonical = db
        .prepare('SELECT id, backlog_item_id FROM tasks WHERE backlog_item_id = ?')
        .all(itemId) as Array<{ id: number; backlog_item_id: number }>;
      expect(canonical).toEqual([{ id: itemId, backlog_item_id: itemId }]);
    }

    // Live orphans are derived into items; completed orphans are archived.
    for (const oldId of liveOrphans) {
      const row = mapByOld.get(oldId)!;
      expect(row.disposition).toBe('derived');
      expect(row.item_id).not.toBeNull();
      expect(row.canonical_task_id).toBe(row.item_id);
      const item = db.prepare('SELECT id, title FROM backlog_items WHERE id = ?').get(row.item_id);
      expect(item).toBeDefined();
      const task = db
        .prepare('SELECT id, backlog_item_id FROM tasks WHERE id = ?')
        .get(row.canonical_task_id);
      expect(task).toEqual({ id: row.item_id, backlog_item_id: row.item_id });
    }
    for (const oldId of doneOrphans) {
      const row = mapByOld.get(oldId)!;
      expect(row.disposition).toBe('archived');
      expect(row.item_id).toBeNull();
      expect(
        db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(row.canonical_task_id),
      ).toBeDefined();
      expect(db.prepare('SELECT 1 FROM backlog_items WHERE id = ?').get(row.canonical_task_id)).toBeUndefined();
    }

    // Audit counts are unchanged and every audit row still resolves.
    const count = (sql: string): number => (db.prepare(sql).get() as { n: number }).n;
    expect(count('SELECT COUNT(*) n FROM task_events')).toBe(countsBefore.events);
    expect(count('SELECT COUNT(*) n FROM task_approvals')).toBe(countsBefore.approvals);
    expect(count('SELECT COUNT(*) n FROM task_verdicts')).toBe(countsBefore.verdicts);
    expect(count('SELECT COUNT(*) n FROM task_deliveries')).toBe(countsBefore.deliveries);
    expect(count('SELECT COUNT(*) n FROM task_handoffs')).toBe(countsBefore.handoffs);
    expect(count('SELECT COUNT(*) n FROM task_blockers')).toBe(countsBefore.blockers);
    expect(count('SELECT COUNT(*) n FROM task_bypass_authorizations')).toBe(countsBefore.bypass);
    expect(
      count(
        'SELECT COUNT(*) n FROM task_events e LEFT JOIN tasks t ON t.id = e.task_id WHERE t.id IS NULL',
      ),
    ).toBe(0);
    expect(
      count(
        'SELECT COUNT(*) n FROM task_approvals a LEFT JOIN tasks t ON t.id = a.task_id WHERE t.id IS NULL',
      ),
    ).toBe(0);
    expect(
      count(
        'SELECT COUNT(*) n FROM task_verdicts v LEFT JOIN tasks t ON t.id = v.task_id WHERE t.id IS NULL',
      ),
    ).toBe(0);
    expect(
      count(
        'SELECT COUNT(*) n FROM task_deliveries d LEFT JOIN tasks t ON t.id = d.task_id WHERE t.id IS NULL',
      ),
    ).toBe(0);
    expect(
      count(
        'SELECT COUNT(*) n FROM task_bypass_authorizations a LEFT JOIN tasks t ON t.id = a.task_id WHERE t.id IS NULL',
      ),
    ).toBe(0);
    expect(
      count(
        'SELECT COUNT(*) n FROM coordination_deliveries c WHERE c.task_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = c.task_id)',
      ),
    ).toBe(0);

    const snapshot = {
      tasks: count('SELECT COUNT(*) n FROM tasks'),
      taskIdSum: (db.prepare('SELECT COALESCE(SUM(id),0) s FROM tasks').get() as { s: number }).s,
      marker: marker,
    };
    db.close();

    const again = mergeTasksIntoItems(copy, {
      backupPath: sourceBackup,
      rollbackPoint: 'second-run-should-not-change-this',
    });
    expect(again.status).toBe('already_applied');
    expect(again.marker.rollback_point).toBe('test-backup-rollback-point');
    const dbAfter = new Database(copy, { readonly: true });
    expect(
      (dbAfter.prepare('SELECT COUNT(*) n FROM tasks').get() as { n: number }).n,
    ).toBe(snapshot.tasks);
    expect(
      (dbAfter.prepare('SELECT COALESCE(SUM(id),0) s FROM tasks').get() as { s: number }).s,
    ).toBe(snapshot.taskIdSum);
    expect(dbAfter.prepare('SELECT * FROM task_item_merge WHERE id = 1').get()).toEqual(marker);
    dbAfter.close();

    // The verified backup source was never touched.
    expect(integrityOk(sourceBackup)).toBe(true);
    const sourceDb = new Database(sourceBackup, { readonly: true });
    expect(
      sourceDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'task_item_merge'")
        .get(),
    ).toBeUndefined();
    sourceDb.close();
  });

  it('bumps acceptance_criteria and stales approval, and takes the move profile from the item type', async () => {
    const sourceBackup = findVerifiedBackup();
    const copy = copyAndMigrate(sourceBackup, tempDir());
    const merged = mergeTasksIntoItems(copy, {
      backupPath: sourceBackup,
      rollbackPoint: 'test-rollback-app',
    });
    expect(merged.status).toBe('merged');

    const seedDb = new Database(copy, { readonly: true });
    const candidate = seedDb
      .prepare(
        `SELECT t.id, t.revision FROM tasks t
         WHERE t.backlog_item_id = t.id
           AND EXISTS (
             SELECT 1 FROM task_approvals a
             WHERE a.task_id = t.id AND a.revision = t.revision
               AND a.implementation_ref_norm = t.implementation_ref_norm
               AND a.decision IN ('approved', 'bypass')
           )
         ORDER BY t.id LIMIT 1`,
      )
      .get() as { id: number; revision: number } | undefined;
    const fallback = seedDb
      .prepare('SELECT id, revision FROM tasks WHERE backlog_item_id = id ORDER BY id LIMIT 1')
      .get() as { id: number; revision: number };
    const target = candidate ?? fallback;
    seedDb.close();

    const app = await appOnDb(copy);
    try {
      const before = await app.inject({
        method: 'GET',
        url: `/api/tasks/${target.id}`,
        headers: auth(),
      });
      expect(before.statusCode).toBe(200);
      expect(before.json().revision).toBe(target.revision);
      expect(before.json().acceptance_criteria).toBeTruthy();

      const patched = await app.inject({
        method: 'PATCH',
        url: `/api/tasks/${target.id}`,
        headers: auth(),
        payload: { acceptance_criteria: 'Revised merged acceptance criteria' },
      });
      expect(patched.statusCode).toBe(200);
      expect(patched.json()).toMatchObject({
        revision: target.revision + 1,
        acceptance_criteria: 'Revised merged acceptance criteria',
      });
      expect(patched.json().approval.decision).toBeNull();
      const approvals = await app.inject({
        method: 'GET',
        url: `/api/tasks/${target.id}/approvals`,
        headers: auth(),
      });
      expect(approvals.json().latest_for_pair).toBeNull();
      const raw = new Database(copy, { readonly: true });
      expect(
        raw
          .prepare('SELECT acceptance_criteria FROM backlog_items WHERE id = ?')
          .get(target.id),
      ).toEqual({ acceptance_criteria: 'Revised merged acceptance criteria' });
      raw.close();

      // The unified backlog endpoint is the same artifact and bumps too.
      const backlogPatch = await app.inject({
        method: 'PATCH',
        url: `/api/backlog/${target.id}`,
        headers: auth(),
        payload: { acceptance_criteria: 'Backlog-side acceptance criteria edit' },
      });
      expect(backlogPatch.statusCode).toBe(200);
      const afterBacklog = await app.inject({
        method: 'GET',
        url: `/api/tasks/${target.id}`,
        headers: auth(),
      });
      expect(afterBacklog.json()).toMatchObject({
        revision: target.revision + 2,
        acceptance_criteria: 'Backlog-side acceptance criteria edit',
      });

      // Type-profile gate: a research item uses docs (no Ready for testing);
      // a feature item uses code (Ready for testing is allowed).
      const makeItem = async (title: string, type: string) => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/backlog',
          headers: auth(),
          payload: { project: 'Agents-Lobby', title, type, acceptance_criteria: 'green' },
        });
        expect(res.statusCode).toBe(200);
        return res.json().id as number;
      };
      const makeTask = async (title: string, backlogItemId: number) => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/tasks',
          headers: auth(),
          payload: {
            project: 'Agents-Lobby',
            phase: 4,
            title,
            backlog_item_id: backlogItemId,
          },
        });
        expect(res.statusCode).toBe(200);
        return res.json().id as number;
      };
      const move = (id: number, to: string, expected: string, note?: string) =>
        app.inject({
          method: 'POST',
          url: `/api/tasks/${id}/move`,
          headers: auth(),
          payload: {
            to_status: to,
            expected_status: expected,
            ...(note === undefined ? {} : { note }),
          },
        });

      const research = await makeItem('Research item gate', 'research');
      const docsTask = await makeTask('Docs task gate', research);
      expect((await move(docsTask, 'On-going', 'To do')).statusCode).toBe(200);
      const docsReady = await move(docsTask, 'Ready for testing', 'On-going', 'ready');
      expect(docsReady.statusCode).toBe(409);
      expect(docsReady.json().error.code).toBe('stage_not_allowed');

      const feature = await makeItem('Feature item gate', 'feature');
      const codeTask = await makeTask('Code task gate', feature);
      expect((await move(codeTask, 'On-going', 'To do')).statusCode).toBe(200);
      expect((await move(codeTask, 'Ready for testing', 'On-going', 'ready')).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
