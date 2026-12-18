// Post-merge id-space fix: archives move to the 1000+ band, every item gets
// its same-id work row (including re-keyed task 99 -> 78 and task 100 -> 79),
// new items create their work row in one transaction, and the invariant holds.
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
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
import {
  assertIdSpaceInvariant,
  fixIdSpace,
  idSpaceViolations,
} from '../src/scripts/fix-id-space.js';
import { fakeOpenCode } from './chat-fakes.js';
import { makeConfig, tempDir } from './helpers.js';

const INTEGRITY = (path: string): void => {
  const db = new Database(path, { readonly: true });
  try {
    expect(db.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
};

const ARCHIVED_TITLES = [
  'Pilot: agent completes a bounded Scrum task',
  'Propose sprint #2 scope, capacity and task breakdown',
  'Propose sprint #3 scope, capacity and task breakdown',
  'Deploy T5 and T6 together and capture post-deploy diagnostics',
  'Apply the allowlist pairs that unblock the reporting line',
  'Deploy the delivery-prompt change and verify the composed prompt live',
  'Quote the delivery prompt you received (live verification of T22)',
  'Plan and drive the backlog-finishing programme',
  'Sprint 5 deploy: merge approved branches and verify live',
  'Sprint 6 deploy: deploy main and verify live',
  'Sprint 7 deploy: deploy main with the #7 migration and verify live',
  'Reproduce the load-sensitive full-suite failures (chat-dedup, ready-db)',
  'Projects module UI/UX: sidebar view switcher, phase as a board filter, column scrolling',
  'Sprint 9 deploy: web export and lobby restart for the Projects UI/UX change',
  'Projects module second round: board sort, live presence, paging for history/backlog/sprints, sidebar order',
  'Sprint 10 deploy: coordination presence and history paging',
  'Sprint 11 deploy: board sort, backlog paging and sidebar order',
  'Sprint 12 deploy: sprint list paging and sort',
  'Work-item status integrity: start moves to On-going, no skipping, claim starts',
  'Sprint 13 deploy: status integrity gate and claim',
  'Sprint 14 deploy: workflow 1:1 stage matrix and revision bump',
  'Sprint 15 deploy: stage ownership, handoff note, phase advance and verdicts',
];

/** A verified backup matching the live post-merge collision state. */
function createVerifiedFixture(): string {
  const dir = tempDir();
  const path = join(dir, 'verified-backup.db');
  const handle = openDatabase(path);
  runMigrations(handle.db, migrationsFolder());
  const db = handle.sqlite;
  // The one-shot merge added this column (and the widened T18 guard) at run time.
  db.exec('ALTER TABLE tasks ADD COLUMN acceptance_criteria text');
  db.exec(`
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
  `);
  db.prepare(
    "INSERT INTO registered_projects (id, name, path, created_at, created_by) VALUES (1, 'Agents-Lobby', 'E:/fixture/Agents-Lobby', 't', 'human')",
  ).run();
  db.prepare(
    "INSERT INTO project_counters (project_id, next_item_number, next_sprint_number) VALUES (1, 43, 18)",
  ).run();

  const insertItem = db.prepare(
    `INSERT INTO backlog_items
      (id, project_id, number, position, title, description, acceptance_criteria,
       type, estimate, status, created_by, created_at, updated_at)
     VALUES (?, 1, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
  );
  insertItem.run(1, 1, 1, 'Existing item one', 'desc', 'green', 'feature', 'ready', 'Sumit', 't1', 't1');
  insertItem.run(2, 2, 2, 'Existing item two', 'desc', 'green', 'bug', 'done', 'Sumit', 't2', 't2');
  insertItem.run(
    35,
    35,
    35,
    'Accepted workflow follow-ups (S15 notes) - register',
    'No work planned now.',
    null,
    'chore',
    'open',
    'Sumit',
    't35',
    't35',
  );
  insertItem.run(
    77,
    40,
    40,
    'Projects module UI/UX 2: sidebar agent list and main-view tabs, event-driven presence',
    'Human-approved UI/UX change.',
    '1. Sidebar shows the agents. 2. Presence is event-driven.',
    'feature',
    'ready',
    'Sumit',
    't77',
    't77',
  );
  insertItem.run(
    78,
    41,
    41,
    'Post-merge id space: archived task ids collide with backlog item ids and a new item has no work row',
    'Found while creating the new Projects UI/UX item.',
    'Every backlog item has one work row with the same id.',
    'bug',
    'ready',
    'Sumit',
    't78',
    't78',
  );
  insertItem.run(
    79,
    42,
    42,
    'Sprint 17 deploy: the post-merge id-space fix window',
    'Work item for the Sprint 17 deploy (task 100 becomes its work row with the same id).',
    'Verified backup first; the script runs with the server stopped.',
    'chore',
    'ready',
    'Sumit',
    't79',
    't79',
  );

  const insertTask = db.prepare(
    `INSERT INTO tasks
      (id, project_id, phase, title, description, assignee, status, backlog_item_id,
       revision, implementation_ref, implementation_ref_norm, created_by, created_at,
       updated_at, handoff_note, acceptance_criteria)
     VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Sumit', ?, ?, NULL, ?)`,
  );
  insertTask.run(1, 4, 'Existing item one', 'desc', 'dev', 'Done', 1, 1, 'REF-1', 'REF-1', 't1', 't1', 'green');
  insertTask.run(2, 4, 'Existing item two', 'desc', 'dev', 'Done', 2, 1, 'REF-2', 'REF-2', 't2', 't2', 'green');

  for (let index = 0; index < 22; index += 1) {
    const id = 77 + index;
    insertTask.run(
      id,
      1,
      ARCHIVED_TITLES[index]!,
      null,
      'Mani',
      'Done',
      null,
      1,
      `OLD-REF-${id}`,
      `OLD-REF-${id}`,
      `ta${id}`,
      `ta${id}`,
      null,
    );
  }
  insertTask.run(
    99,
    4,
    'Post-merge id-space fix: archives to a 1000+ band and a work row for every new item',
    'Item 41 body',
    'Mani',
    'On-going',
    78,
    2,
    null,
    '',
    't99',
    't99',
    'Every backlog item has one work row with the same id.',
  );
  insertTask.run(
    100,
    6,
    'Sprint 17 deploy: the post-merge id-space fix window',
    'Sprint 17 deploy body',
    'Muskan',
    'To do',
    null,
    2,
    null,
    '',
    't100',
    't100',
    null,
  );

  db.exec(`
    CREATE TABLE task_item_map (
      old_task_id INTEGER PRIMARY KEY,
      old_title TEXT NOT NULL,
      disposition TEXT NOT NULL CHECK (disposition IN ('merged', 'derived', 'archived')),
      item_id INTEGER REFERENCES backlog_items(id),
      canonical_task_id INTEGER NOT NULL REFERENCES tasks(id)
    );
  `);
  const insertMap = db.prepare(
    'INSERT INTO task_item_map (old_task_id, old_title, disposition, item_id, canonical_task_id) VALUES (?, ?, ?, ?, ?)',
  );
  for (let index = 0; index < 22; index += 1) {
    const id = 77 + index;
    insertMap.run(101 + index, ARCHIVED_TITLES[index]!, 'archived', null, id);
  }

  const insertEvent = db.prepare(
    'INSERT INTO task_events (task_id, actor, actor_kind, kind, ts) VALUES (?, ?, ?, ?, ?)',
  );
  insertEvent.run(77, 'human', 'human', 'created', 'ta77');
  insertEvent.run(99, 'Sumit', 'agent', 'created', 't99');
  insertEvent.run(99, 'Mani', 'agent', 'moved', 't99b');
  insertEvent.run(100, 'Sumit', 'agent', 'created', 't100');

  db.prepare('INSERT INTO task_dependencies (task_id, depends_on_task_id, gate_status) VALUES (100, 99, ?)').run('Done');
  db.prepare(
    `INSERT INTO task_deliveries
      (task_id, project, to_agent, session, state, created_by, created_at, updated_at)
     VALUES (99, 'Agents-Lobby', 'Mani', 'ses', 'accepted', 'Sumit', 't', 't')`,
  ).run();
  db.prepare(
    `INSERT INTO task_approvals
      (id, task_id, revision, implementation_ref, implementation_ref_norm, decision,
       actor, actor_kind, body, ts)
     VALUES (1, 99, 2, NULL, '', 'approved', 'Nia', 'agent', NULL, 't')`,
  ).run();
  db.prepare(
    `INSERT INTO task_verdicts
      (id, task_id, revision, implementation_ref, implementation_ref_norm, decision,
       criteria_json, notes, actor, actor_kind, ts)
     VALUES (1, 99, 2, NULL, '', 'pass', '[]', NULL, 'Nia', 'agent', 't')`,
  ).run();

  db.close();
  INTEGRITY(path);
  return path;
}

function copyOf(source: string): string {
  const copy = join(tempDir(), 'id-space-copy.db');
  copyFileSync(source, copy);
  return copy;
}

function appOnDb(dbPath: string): FastifyInstance {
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
  const config: AppConfig = { ...base, dbPath };
  const app = buildApp(config, { opencode: fakeOpenCode().integration });
  return app;
}

const auth = (token = 'tok-human') => ({ authorization: `Bearer ${token}` });
const post = (app: FastifyInstance, url: string, payload: unknown, token = 'tok-human') =>
  app.inject({ method: 'POST', url, headers: auth(token), payload });
const get = (app: FastifyInstance, url: string, token = 'tok-human') =>
  app.inject({ method: 'GET', url, headers: auth(token) });

describe('post-merge id-space fix', () => {
  it('moves archives to 1000..1021, re-keys 99/100, repairs items, updates the map and refuses a second run', () => {
    const backup = createVerifiedFixture();
    const backupBytes = readFileSync(backup);
    const copy = copyOf(backup);

    const result = fixIdSpace(copy, {
      backupPath: backup,
      rollbackPoint: 'test-rollback-id-space',
      now: '2026-12-15T00:00:00.000Z',
    });
    expect(result.status).toBe('fixed');
    expect(result.marker).toMatchObject({
      backup_path: backup,
      rollback_point: 'test-rollback-id-space',
      archived_tasks: 22,
      rekeyed_tasks: 2,
      repaired_items: 2,
    });

    const db = new Database(copy, { readonly: true });
    const tasks = db
      .prepare('SELECT id, title, status, backlog_item_id FROM tasks ORDER BY id')
      .all() as Array<{ id: number; title: string; status: string; backlog_item_id: number | null }>;
    const byId = new Map(tasks.map((row) => [row.id, row]));
    for (let index = 0; index < 22; index += 1) {
      const oldId = 77 + index;
      if (oldId <= 79) {
        // Items 77/78/79 keep their ids as work rows, not archives.
        expect(byId.get(oldId)?.backlog_item_id).toBe(oldId);
        expect(byId.get(oldId)?.title).not.toBe(ARCHIVED_TITLES[index]);
      } else {
        expect(byId.has(oldId)).toBe(false);
      }
      expect(byId.get(1000 + index)).toMatchObject({
        title: ARCHIVED_TITLES[index],
        backlog_item_id: null,
      });
    }
    expect(byId.has(99)).toBe(false);
    expect(byId.has(100)).toBe(false);
    expect(byId.get(78)).toMatchObject({ backlog_item_id: 78 });
    expect(byId.get(79)).toMatchObject({ backlog_item_id: 79 });
    expect(byId.get(77)).toMatchObject({ backlog_item_id: 77 });
    expect(byId.get(35)).toMatchObject({ backlog_item_id: 35 });

    const map = db
      .prepare('SELECT old_task_id, disposition, item_id, canonical_task_id, previous_canonical_task_id FROM task_item_map ORDER BY old_task_id')
      .all() as Array<{
      old_task_id: number;
      disposition: string;
      item_id: number | null;
      canonical_task_id: number;
      previous_canonical_task_id: number | null;
    }>;
    const archived = map.filter((row) => row.disposition === 'archived');
    expect(archived).toHaveLength(22);
    for (let index = 0; index < 22; index += 1) {
      expect(archived[index]).toMatchObject({
        canonical_task_id: 1000 + index,
        previous_canonical_task_id: 77 + index,
      });
    }
    expect(map.find((row) => row.old_task_id === 99)).toMatchObject({
      disposition: 'merged',
      item_id: 78,
      canonical_task_id: 78,
      previous_canonical_task_id: 99,
    });
    expect(map.find((row) => row.old_task_id === 100)).toMatchObject({
      disposition: 'merged',
      item_id: 79,
      canonical_task_id: 79,
      previous_canonical_task_id: 100,
    });

    // References follow the re-keyed rows.
    expect(db.prepare('SELECT task_id FROM task_events WHERE task_id IN (78,79) ORDER BY id').all()).toEqual([
      { task_id: 78 },
      { task_id: 78 },
      { task_id: 79 },
    ]);
    expect(db.prepare('SELECT task_id FROM task_approvals').all()).toEqual([{ task_id: 78 }]);
    expect(db.prepare('SELECT task_id FROM task_verdicts').all()).toEqual([{ task_id: 78 }]);
    expect(db.prepare('SELECT task_id FROM task_deliveries').all()).toEqual([{ task_id: 78 }]);
    expect(db.prepare('SELECT task_id, depends_on_task_id FROM task_dependencies').all()).toEqual([
      { task_id: 79, depends_on_task_id: 78 },
    ]);
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM task_events WHERE task_id = 1000").get(),
    ).toEqual({ n: 1 });

    const seq = db.prepare("SELECT name, seq FROM sqlite_sequence WHERE name IN ('tasks','backlog_items') ORDER BY name").all();
    expect(seq).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'tasks', seq: expect.any(Number) }),
      ]),
    );
    const tasksSeq = (seq as Array<{ name: string; seq: number }>).find((row) => row.name === 'tasks')!;
    expect(tasksSeq.seq).toBeGreaterThanOrEqual(1022);

    expect(() => assertIdSpaceInvariant(db)).not.toThrow();
    db.close();

    // The verified backup source was never touched.
    expect(readFileSync(backup).equals(backupBytes)).toBe(true);
    expect(existsSync(`${backup}`)).toBe(true);

    const markerDb = new Database(copy, { readonly: true });
    const snapshot = {
      tasks: markerDb.prepare('SELECT id, title, backlog_item_id FROM tasks ORDER BY id').all(),
      map: markerDb.prepare('SELECT * FROM task_item_map ORDER BY old_task_id').all(),
      seq: markerDb.prepare('SELECT name, seq FROM sqlite_sequence ORDER BY name').all(),
    };
    markerDb.close();

    const again = fixIdSpace(copy, {
      backupPath: backup,
      rollbackPoint: 'second-run-should-not-change-this',
    });
    expect(again.status).toBe('already_applied');
    expect(again.marker.rollback_point).toBe('test-rollback-id-space');
    const after = new Database(copy, { readonly: true });
    expect({
      tasks: after.prepare('SELECT id, title, backlog_item_id FROM tasks ORDER BY id').all(),
      map: after.prepare('SELECT * FROM task_item_map ORDER BY old_task_id').all(),
      seq: after.prepare('SELECT name, seq FROM sqlite_sequence ORDER BY name').all(),
    }).toEqual(snapshot);
    after.close();
  });

  it('refuses a missing backup, the verified backup as the source, and a live server lock', () => {
    const backup = createVerifiedFixture();
    const copy = copyOf(backup);
    const dir = tempDir();

    expect(() =>
      fixIdSpace(copy, { backupPath: join(dir, 'absent.db'), rollbackPoint: 'x' }),
    ).toThrow(/backup/i);

    expect(() =>
      fixIdSpace(backup, { backupPath: backup, rollbackPoint: 'x' }),
    ).toThrow(/backup file itself|source/i);

    const lock = `${copy}.lock`;
    writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: 't', db: copy }));
    try {
      expect(() => fixIdSpace(copy, { backupPath: backup, rollbackPoint: 'x' })).toThrow(
        /server|lobby|running|stopped/i,
      );
    } finally {
      if (existsSync(lock)) unlinkSync(lock);
    }
  });
});

describe('id-space invariant', () => {
  it('passes after the fix and reports regressions including a deploy-like row without an item', () => {
    const backup = createVerifiedFixture();
    const copy = copyOf(backup);
    fixIdSpace(copy, { backupPath: backup, rollbackPoint: 'x' });

    const db = new Database(copy);
    expect(idSpaceViolations(db)).toEqual([]);

    // A deploy-like task with no item is refused by the invariant.
    const ts = '2026-12-15T00:00:00.000Z';
    db.prepare(
      `INSERT INTO tasks
        (id, project_id, phase, title, description, assignee, status, backlog_item_id,
         revision, implementation_ref, implementation_ref_norm, created_by, created_at, updated_at)
       VALUES (555, 1, 6, 'Sprint 18 deploy', 'deploy body', 'Muskan', 'To do', NULL, 1, NULL, '', 'Sumit', ?, ?)`,
    ).run(ts, ts);
    expect(() => assertIdSpaceInvariant(db)).toThrow();
    const deployViolations = idSpaceViolations(db);
    expect(deployViolations.some((entry) => /555/.test(entry))).toBe(true);
    db.prepare('DELETE FROM tasks WHERE id = 555').run();

    // Removing a work row regresses the same-id invariant.
    db.prepare('DELETE FROM task_events WHERE task_id = 77').run();
    db.prepare('DELETE FROM tasks WHERE id = 77').run();
    expect(idSpaceViolations(db).some((entry) => /item 77|77/.test(entry))).toBe(true);

    // An archived row inside the item id range is a regression.
    db.pragma('foreign_keys = OFF');
    db.prepare('UPDATE task_item_map SET canonical_task_id = 70 WHERE canonical_task_id = 1001').run();
    db.prepare('UPDATE tasks SET id = 70 WHERE id = 1001').run();
    expect(() => assertIdSpaceInvariant(db)).toThrow();
    db.close();
  });
});

describe('walk a newly created item end to end', () => {
  it('creates the same-id work row and walks it to Done with a verdict and citing approval', async () => {
    const backup = createVerifiedFixture();
    const copy = copyOf(backup);
    fixIdSpace(copy, { backupPath: backup, rollbackPoint: 'x' });

    const app = appOnDb(copy);
    try {
      await app.ready();
      const created = await post(app, '/api/backlog', {
        project: 'Agents-Lobby',
        title: 'Walk the new identity',
        description: 'Created after the id-space fix.',
        acceptance_criteria: 'The item can be walked end to end.',
        type: 'feature',
      });
      expect(created.statusCode).toBe(200);
      const item = created.json() as { id: number };
      // The first free id after the fix, outside the archived band.
      expect(item.id).toBe(80);

      const detail = await get(app, `/api/tasks/${item.id}`);
      expect(detail.statusCode).toBe(200);
      expect(detail.json()).toMatchObject({
        id: item.id,
        backlog_item_id: item.id,
        title: 'Walk the new identity',
        status: 'To do',
        acceptance_criteria: 'The item can be walked end to end.',
        revision: 1,
      });
      const raw = new Database(copy, { readonly: true });
      expect(
        raw.prepare('SELECT id, backlog_item_id FROM tasks WHERE id = ?').get(item.id),
      ).toEqual({ id: item.id, backlog_item_id: item.id });
      expect(() => assertIdSpaceInvariant(raw)).not.toThrow();
      raw.close();

      expect((await post(app, `/api/backlog/${item.id}/ready`, {})).statusCode).toBe(200);

      const move = (to: string, expected: string, note?: string, token = 'tok-human') =>
        post(
          app,
          `/api/tasks/${item.id}/move`,
          { to_status: to, expected_status: expected, ...(note === undefined ? {} : { note }) },
          token,
        );

      expect((await move('On-going', 'To do')).statusCode).toBe(200);
      const patched = await app.inject({
        method: 'PATCH',
        url: `/api/tasks/${item.id}`,
        headers: auth(),
        payload: { implementation_ref: 'walk-ref' },
      });
      expect(patched.statusCode).toBe(200);
      expect(patched.json().revision).toBe(2);

      const ready = await move('Ready for testing', 'On-going', 'implementation complete');
      expect(ready.statusCode).toBe(200);
      expect(ready.json().assignee).toBe('qa');
      expect((await move('Testing', 'Ready for testing', 'qa starts')).statusCode).toBe(200);

      const verdict = await post(
        app,
        `/api/tasks/${item.id}/verdicts`,
        {
          decision: 'pass',
          revision: 2,
          implementation_ref: 'walk-ref',
          criteria: [{ criterion: 'walk test', passed: true, evidence: 'green' }],
          notes: 'walked',
        },
        'tok-qa',
      );
      expect(verdict.statusCode).toBe(200);
      const verdictId = verdict.json().id as number;

      const forApproval = await move('For approval', 'Testing', 'tests passed');
      expect(forApproval.statusCode).toBe(200);
      expect(forApproval.json().assignee).toBeNull();

      const approval = await post(
        app,
        `/api/tasks/${item.id}/approvals`,
        { decision: 'approved', verdict_id: verdictId, body: 'walked end to end' },
        'tok-boss',
      );
      expect(approval.statusCode).toBe(200);
      expect(approval.json().verdict_id).toBe(verdictId);

      expect((await move('Done', 'For approval')).statusCode).toBe(200);
      const done = await post(app, `/api/backlog/${item.id}/done`, {});
      expect(done.statusCode).toBe(200);
      expect(done.json().status).toBe('done');

      const finalRaw = new Database(copy, { readonly: true });
      expect(
        finalRaw
          .prepare(
            `SELECT task_id, verdict_id FROM task_approvals WHERE task_id = ? ORDER BY id DESC LIMIT 1`,
          )
          .get(item.id),
      ).toEqual({ task_id: item.id, verdict_id: verdictId });
      expect(
        finalRaw.prepare('SELECT COUNT(*) AS n FROM task_events WHERE task_id = ?').get(item.id),
      ).toEqual({ n: expect.any(Number) });
      expect(() => assertIdSpaceInvariant(finalRaw)).not.toThrow();
      finalRaw.close();
    } finally {
      await app.close();
    }
  });
});
