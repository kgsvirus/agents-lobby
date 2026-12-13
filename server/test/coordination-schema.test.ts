import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { tempDir } from './helpers.js';

function freshDb(): Database.Database {
  const dir = tempDir();
  const handle = openDatabase(join(dir, 'coordination.db'));
  runMigrations(handle.db, migrationsFolder());
  return handle.sqlite;
}

function insertDelivery(db: Database.Database, overrides: Record<string, unknown> = {}): void {
  const row = {
    delivery_key: '1:ses_a',
    sender: 'boss',
    recipient: 'A',
    recipient_session: 'ses_a',
    channel: 'session',
    kind: 'message',
    transport_state: 'created',
    transport_confidence: 'observed',
    created_at: '2026-12-10T00:00:00.000Z',
    updated_at: '2026-12-10T00:00:00.000Z',
    ...overrides,
  };
  const cols = Object.keys(row);
  db.prepare(
    `INSERT INTO coordination_deliveries (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
  ).run(...cols.map((c) => row[c]));
}

describe('migration 0010 coordination schema', () => {
  it('creates the five coordination tables and the required delivery columns', () => {
    const db = freshDb();
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((r: { name: string }) => r.name);
    for (const table of [
      'coordination_deliveries',
      'coordination_delivery_attempts',
      'coordination_delivery_resolutions',
      'coordination_rounds',
      'coordination_escalations',
    ]) {
      expect(tables).toContain(table);
    }
    const cols = db.prepare('PRAGMA table_info(coordination_deliveries)').all() as Array<{ name: string }>;
    for (const col of [
      'delivery_key',
      'attempt_generation',
      'attempts',
      'dead_cause',
      'unknown_since',
      'claimed_at',
      'claimed_by',
      'lease_expires_at',
      'correlation_key',
      'transport_state',
    ]) {
      expect(cols.map((c) => c.name)).toContain(col);
    }
    db.close();
  });

  it('inserts the system role with read and comment only', () => {
    const db = freshDb();
    const rows = db
      .prepare("SELECT capability FROM role_permissions WHERE role = 'system' ORDER BY capability")
      .all() as Array<{ capability: string }>;
    expect(rows.map((r) => r.capability)).toEqual(['comment', 'read']);
    db.close();
  });

  it('enforces the transport, channel and correlation enums', () => {
    const db = freshDb();
    expect(() => insertDelivery(db, { transport_state: 'nope' })).toThrow();
    expect(() => insertDelivery(db, { channel: 'nope' })).toThrow();
    expect(() => insertDelivery(db, { correlation_state: 'nope' })).toThrow();
    db.close();
  });

  it('ties unknown_since to outcome_unknown and dead_cause to dead', () => {
    const db = freshDb();
    expect(() => insertDelivery(db, { transport_state: 'outcome_unknown' })).toThrow();
    expect(() =>
      insertDelivery(db, { transport_state: 'outcome_unknown', unknown_since: '2026-12-10T00:00:00.000Z' }),
    ).not.toThrow();
    expect(() =>
      insertDelivery(db, { delivery_key: '2:ses_a', transport_state: 'created', unknown_since: '2026-12-10T00:00:00.000Z' }),
    ).toThrow();
    expect(() =>
      insertDelivery(db, { delivery_key: '3:ses_a', transport_state: 'dead' }),
    ).toThrow(/chk_coord_dead_cause/);
    expect(() =>
      insertDelivery(db, { delivery_key: '3:ses_a', transport_state: 'dead', dead_cause: 'attempt_cap' }),
    ).not.toThrow();
    expect(() =>
      insertDelivery(db, { delivery_key: '4:ses_a', transport_state: 'dead', dead_cause: 'human_no_evidence' }),
    ).not.toThrow();
    expect(() =>
      insertDelivery(db, { delivery_key: '5:ses_a', transport_state: 'dead', dead_cause: 'nope' }),
    ).toThrow(/chk_coord_dead_cause/);
    expect(() =>
      insertDelivery(db, { delivery_key: '6:ses_a', transport_state: 'created', dead_cause: 'attempt_cap' }),
    ).toThrow(/chk_coord_dead_cause/);
    db.close();
  });

  it('allows an archive row with a null session and correlation key, but a unique delivery key', () => {
    const db = freshDb();
    expect(() =>
      insertDelivery(db, {
        delivery_key: '9:archive',
        recipient_session: null,
        correlation_key: null,
        channel: 'archive',
        transport_state: 'accepted',
      }),
    ).not.toThrow();
    expect(() =>
      insertDelivery(db, {
        delivery_key: '9:archive',
        recipient_session: null,
        correlation_key: null,
        channel: 'archive',
        transport_state: 'accepted',
      }),
    ).toThrow();
    db.close();
  });

  it('sets delivery.task_id to null on task delete and cascades rounds/attempts/resolutions', () => {
    const db = freshDb();
    db.prepare("INSERT INTO registered_projects (name, path, created_at, created_by) VALUES ('P','/P','t','human')").run();
    const projectId = (db.prepare("SELECT id FROM registered_projects WHERE name='P'").get() as { id: number }).id;
    db.prepare("INSERT INTO tasks (project_id, phase, title, status, created_at, updated_at) VALUES (?,1,'T','To do','t','t')").run(projectId);
    const taskId = (db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id;
    insertDelivery(db, { delivery_key: '1:ses_a', task_id: taskId });
    const deliveryId = (db.prepare("SELECT id FROM coordination_deliveries WHERE delivery_key='1:ses_a'").get() as { id: number }).id;
    db.prepare("INSERT INTO coordination_delivery_attempts (delivery_id, generation, attempt_no, worker, claimed_at, lease_expires_at, result, created_at) VALUES (?,1,1,'w','t','t','sending','t')").run(deliveryId);
    db.prepare("INSERT INTO coordination_delivery_resolutions (delivery_id, kind, actor, actor_kind, authorization, reason, previous_state, new_state, generation, created_at) VALUES (?, 'resolve','human','human','human','r','outcome_unknown','inbox',1,'t')").run(deliveryId);
    db.prepare("INSERT INTO coordination_rounds (task_id, project, round, owner, state, opened_at, created_at, updated_at) VALUES (?, 'P', 1, 'A', 'open', 't', 't', 't')").run(taskId);
    db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
    expect(db.prepare('SELECT task_id FROM coordination_deliveries WHERE id = ?').get(deliveryId).task_id).toBeNull();
    expect(db.prepare('SELECT COUNT(*) n FROM coordination_rounds').get().n).toBe(0);
    expect(db.prepare('SELECT COUNT(*) n FROM coordination_delivery_attempts').get().n).toBe(1);
    expect(db.prepare('SELECT COUNT(*) n FROM coordination_delivery_resolutions').get().n).toBe(1);
    db.close();
  });

  it('indexes coordination_deliveries.message_id and searches it', () => {
    const db = freshDb();
    const indexes = db.prepare('PRAGMA index_list(coordination_deliveries)').all() as Array<{ name: string }>;
    expect(indexes.map((index) => index.name)).toContain('idx_coord_message');
    db.prepare("INSERT INTO messages (ts, sender, receiver, body, delivery_state) VALUES ('t','boss','A','x',0)").run();
    insertDelivery(db, { delivery_key: '1:ses_a', message_id: 1 });
    const plan = db
      .prepare('EXPLAIN QUERY PLAN SELECT * FROM coordination_deliveries WHERE message_id = ?')
      .all(1) as Array<{ detail: string }>;
    expect(plan.map((step) => step.detail).join(' ')).toContain('idx_coord_message');
    db.close();
  });

  it('enforces the rounds task_id and unique (task_id, round)', () => {
    const db = freshDb();
    expect(() =>
      db.prepare("INSERT INTO coordination_rounds (task_id, project, round, owner, state, opened_at, created_at, updated_at) VALUES (NULL,'P',1,'A','open','t','t','t')").run(),
    ).toThrow();
    db.prepare("INSERT INTO registered_projects (name, path, created_at, created_by) VALUES ('P','/P','t','human')").run();
    const projectId = (db.prepare("SELECT id FROM registered_projects WHERE name='P'").get() as { id: number }).id;
    db.prepare("INSERT INTO tasks (project_id, phase, title, status, created_at, updated_at) VALUES (?,1,'T','To do','t','t')").run(projectId);
    const taskId = (db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id;
    const insert = db.prepare("INSERT INTO coordination_rounds (task_id, project, round, owner, state, opened_at, created_at, updated_at) VALUES (?, 'P', 1, 'A', 'open', 't', 't', 't')");
    insert.run(taskId);
    expect(() => insert.run(taskId)).toThrow();
    db.close();
  });
});
