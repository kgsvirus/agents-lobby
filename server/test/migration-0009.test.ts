// 0009 parity: a database migrated up to 0008 with real task rows must keep
// them (ids, phases, statuses, timestamps) and map project names to ids; a task
// with an unregistered project must abort the migration without losing rows.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { tempDir } from './helpers.js';

interface Journal {
  entries: Array<{ idx: number; tag: string }>;
}

/** A migrations folder containing only 0000-0008, so the test can stop there. */
function migrationsUpTo0008(): string {
  const source = migrationsFolder();
  const dir = tempDir();
  mkdirSync(join(dir, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8')) as Journal;
  const entries = journal.entries.filter((entry) => entry.idx <= 8);
  writeFileSync(join(dir, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }));
  for (const entry of entries) {
    copyFileSync(join(source, `${entry.tag}.sql`), join(dir, `${entry.tag}.sql`));
  }
  return dir;
}

function seedProjectsAndTasks(sqlite: Database.Database, ghost = false): void {
  const project = sqlite.prepare(
    'INSERT INTO registered_projects (name, path, created_at, created_by) VALUES (?, ?, ?, ?)',
  );
  project.run('TaskFlow', '/projects/TaskFlow', '2026-12-09T00:00:00Z', 'human');
  project.run('Elsewhere', '/projects/Elsewhere', '2026-12-09T00:00:00Z', 'human');
  const insert = sqlite.prepare(
    `INSERT INTO tasks (project, phase, title, status, external_ref, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  insert.run('TaskFlow', 0, 'one', 'To do', 'r1', '2026-12-09T00:00:01Z', '2026-12-09T00:00:01Z');
  insert.run('TaskFlow', 4, 'two', 'On-going', 'r2', '2026-12-09T00:00:02Z', '2026-12-09T00:00:02Z');
  insert.run('Elsewhere', 5, 'three', 'For approval', 'r3', '2026-12-09T00:00:03Z', '2026-12-09T00:00:03Z');
  if (ghost) {
    insert.run('Ghost', 0, 'orphan', 'To do', null, '2026-12-09T00:00:04Z', '2026-12-09T00:00:04Z');
  }
}

describe('migration 0009 parity', () => {
  it('keeps rows and maps project names to ids', () => {
    const { sqlite, db } = openDatabase(join(tempDir(), 'parity.db'));
    try {
      runMigrations(db, migrationsUpTo0008());
      seedProjectsAndTasks(sqlite);

      runMigrations(db, migrationsFolder());

      const rows = sqlite
        .prepare(
          `SELECT t.id, t.title, t.phase, t.status, t.external_ref, t.created_at, rp.name AS project
           FROM tasks t JOIN registered_projects rp ON rp.id = t.project_id ORDER BY t.id`,
        )
        .all() as Array<Record<string, unknown>>;
      expect(rows).toEqual([
        {
          id: 1,
          title: 'one',
          phase: 0,
          status: 'To do',
          external_ref: 'r1',
          created_at: '2026-12-09T00:00:01Z',
          project: 'TaskFlow',
        },
        {
          id: 2,
          title: 'two',
          phase: 4,
          status: 'On-going',
          external_ref: 'r2',
          created_at: '2026-12-09T00:00:02Z',
          project: 'TaskFlow',
        },
        {
          id: 3,
          title: 'three',
          phase: 5,
          status: 'For approval',
          external_ref: 'r3',
          created_at: '2026-12-09T00:00:03Z',
          project: 'Elsewhere',
        },
      ]);
      expect(sqlite.pragma('foreign_key_check')).toEqual([]);
      // The rebuilt unique index still exists and still refuses duplicates.
      expect(() =>
        sqlite
          .prepare(
            `INSERT INTO tasks (project_id, phase, title, status, external_ref, created_at, updated_at)
             VALUES (1, 0, 'retry', 'To do', 'r1', '2026-12-09T00:00:05Z', '2026-12-09T00:00:05Z')`,
          )
          .run(),
      ).toThrow(/UNIQUE constraint failed/);
    } finally {
      sqlite.close();
    }
  });

  it('aborts loudly and rolls back when a task names an unregistered project', () => {
    const { sqlite, db } = openDatabase(join(tempDir(), 'parity-bad.db'));
    try {
      runMigrations(db, migrationsUpTo0008());
      seedProjectsAndTasks(sqlite, true);

      expect(() => runMigrations(db, migrationsFolder())).toThrow();

      const columns = (
        sqlite.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>
      ).map((column) => column.name);
      expect(columns).toContain('project'); // old shape still intact
      expect(columns).not.toContain('project_id');
      expect((sqlite.prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n).toBe(4);
    } finally {
      sqlite.close();
    }
  });
});
