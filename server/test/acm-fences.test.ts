// ACM partial unique fences: one pending handoff per task, one escalation per
// blocker and tier. These guard the DB-level promise behind the service's
// idempotency checks.
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { tempDir } from './helpers.js';

function fresh(): { sqlite: Database.Database; taskId: number } {
  const { sqlite, db } = openDatabase(join(tempDir(), 'fences.db'));
  runMigrations(db, migrationsFolder());
  const projectId = Number(
    sqlite
      .prepare(
        "INSERT INTO registered_projects (name, path, created_at, created_by) VALUES ('P', '/P', 't', 'human')",
      )
      .run().lastInsertRowid,
  );
  const taskId = Number(
    sqlite
      .prepare(
        "INSERT INTO tasks (project_id, phase, title, status, created_at, updated_at) VALUES (?, 1, 'T', 'To do', 't', 't')",
      )
      .run(projectId).lastInsertRowid,
  );
  return { sqlite, taskId };
}

describe('ACM partial unique fences', () => {
  it('allows one pending handoff per task and does not block resolved ones', () => {
    const { sqlite, taskId } = fresh();
    const insert = sqlite.prepare(
      `INSERT INTO task_handoffs (task_id, project, from_agent, to_agent, note, state, created_by, created_at)
       VALUES (?, 'P', 'a', 'b', 'n', ?, 'human', 't')`,
    );
    insert.run(taskId, 'pending');
    expect(() => insert.run(taskId, 'pending')).toThrow(/UNIQUE/);
    // A resolved handoff is outside the partial index.
    expect(() => insert.run(taskId, 'accepted')).not.toThrow();
    expect(() => insert.run(taskId, 'pending')).toThrow(/UNIQUE/);

    // A fresh task may hold a pending handoff next to a resolved one.
    const secondTask = Number(
      sqlite
        .prepare(
          "INSERT INTO tasks (project_id, phase, title, status, created_at, updated_at) VALUES (1, 1, 'T2', 'To do', 't', 't')",
        )
        .run().lastInsertRowid,
    );
    insert.run(secondTask, 'declined');
    expect(() => insert.run(secondTask, 'pending')).not.toThrow();
    sqlite.close();
  });

  it('allows one blocker escalation per subject and tier, and leaves other kinds unfenced', () => {
    const { sqlite } = fresh();
    const insert = sqlite.prepare(
      `INSERT INTO coordination_escalations (subject_kind, subject_id, reason, tier, raised_by, raised_at)
       VALUES (?, ?, 'reason', ?, 'human', 't')`,
    );
    insert.run('blocker', 1, 3);
    expect(() => insert.run('blocker', 1, 3)).toThrow(/UNIQUE/);
    // A different tier is a different escalation.
    expect(() => insert.run('blocker', 1, 2)).not.toThrow();
    // Other subject kinds keep the old semantics (no partial-index fence).
    expect(() => insert.run('delivery', 1, 3)).not.toThrow();
    expect(() => insert.run('delivery', 1, 3)).not.toThrow();
    sqlite.close();
  });
});
