import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { CoordinationDeliveryRepository } from '../src/modules/coordination/infrastructure/delivery-repository.js';
import { CoordinationRoundRepository } from '../src/modules/coordination/infrastructure/round-repository.js';
import { CoordinationEscalationRepository } from '../src/modules/coordination/infrastructure/escalation-repository.js';
import { tempDir } from './helpers.js';

const T = '2026-12-10T00:00:00.000Z';

function setup() {
  const dir = tempDir();
  const handle = openDatabase(join(dir, 'repo.db'));
  runMigrations(handle.db, migrationsFolder());
  const db = handle.sqlite;
  db.prepare("INSERT INTO messages (ts, sender, receiver, body, delivery_state) VALUES (?, 'boss', 'A', 'hello', 0)").run(T);
  const messageId = (db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id;
  const deliveries = new CoordinationDeliveryRepository(db);
  const rounds = new CoordinationRoundRepository(db);
  const escalations = new CoordinationEscalationRepository(db);
  return { db, messageId, deliveries, rounds, escalations };
}

function insert(db: Database.Database, deliveries: CoordinationDeliveryRepository, messageId: number, key = '1:ses_a') {
  return deliveries.insert({
    deliveryKey: key,
    messageId,
    sender: 'boss',
    recipient: 'A',
    recipientSession: 'ses_a',
    channel: 'session',
    kind: 'message',
    transportState: 'created',
    transportConfidence: 'observed',
    now: T,
  });
}

describe('coordination delivery repository', () => {
  it('inserts and finds a delivery by key and id', () => {
    const { db, deliveries, messageId } = setup();
    const row = insert(db, deliveries, messageId);
    expect(row.deliveryKey).toBe('1:ses_a');
    expect(row.transportState).toBe('created');
    expect(deliveries.findByKey('1:ses_a')?.id).toBe(row.id);
    expect(deliveries.findById(row.id)?.deliveryKey).toBe('1:ses_a');
    expect(() => insert(db, deliveries, messageId)).toThrow();
    db.close();
  });

  it('claims atomically, writes the attempt row, and loses the second race', () => {
    const { db, deliveries, messageId } = setup();
    const row = insert(db, deliveries, messageId);
    const first = deliveries.claim(row.id, { worker: 'w1', leaseMs: 60_000, now: T });
    expect(first?.transportState).toBe('sending');
    expect(first?.attempts).toBe(1);
    expect(first?.claimedBy).toBe('w1');
    expect(first?.leaseExpiresAt).toBe('2026-12-10T00:01:00.000Z');
    expect(deliveries.claim(row.id, { worker: 'w2', leaseMs: 60_000, now: T })).toBeNull();
    expect(deliveries.listAttempts(row.id)).toEqual([
      expect.objectContaining({ generation: 1, attemptNo: 1, worker: 'w1', result: 'sending' }),
    ]);
    db.close();
  });

  it('records a result only for the current generation and updates the attempt', () => {
    const { db, deliveries, messageId } = setup();
    const row = insert(db, deliveries, messageId);
    deliveries.claim(row.id, { worker: 'w1', leaseMs: 60_000, now: T });
    expect(deliveries.recordResult(row.id, 2, 'accepted', { now: T })).toBeNull();
    const accepted = deliveries.recordResult(row.id, 1, 'accepted', { now: T });
    expect(accepted?.transportState).toBe('accepted');
    expect(accepted?.acceptedAt).toBe(T);
    expect(deliveries.listAttempts(row.id)[0]?.result).toBe('accepted');
    db.close();
  });

  it('moves an expired lease to outcome_unknown with a stable unknown_since', () => {
    const { db, deliveries, messageId } = setup();
    const row = insert(db, deliveries, messageId);
    deliveries.claim(row.id, { worker: 'w1', leaseMs: 60_000, now: T });
    expect(deliveries.expireLeases('2026-12-10T00:00:30.000Z', 1)).toBe(0);
    expect(deliveries.expireLeases('2026-12-10T00:01:01.000Z', 1)).toBe(1);
    const unknown = deliveries.findById(row.id);
    expect(unknown?.transportState).toBe('outcome_unknown');
    expect(unknown?.unknownSince).toBe('2026-12-10T00:01:01.000Z');
    deliveries.touch(row.id, { lastError: 'still unknown', now: '2026-12-10T00:02:00.000Z' });
    expect(deliveries.findById(row.id)?.unknownSince).toBe('2026-12-10T00:01:01.000Z');
    db.close();
  });

  it('resolves only allowed pairs, requires a reason for dead, and audits the result', () => {
    const { db, deliveries, messageId } = setup();
    const row = insert(db, deliveries, messageId);
    deliveries.claim(row.id, { worker: 'w1', leaseMs: 60_000, now: T });
    deliveries.recordResult(row.id, 1, 'outcome_unknown', { now: T });

    expect(() =>
      deliveries.resolve(row.id, {
        resolution: 'accepted',
        evidenceSource: 'no_evidence',
        actor: 'human',
        actorKind: 'human',
        authorization: 'human',
        reason: 'x',
        now: T,
      }),
    ).toThrow();

    expect(() =>
      deliveries.resolve(row.id, {
        resolution: 'dead',
        evidenceSource: 'no_evidence',
        actor: 'human',
        actorKind: 'human',
        authorization: 'human',
        reason: ' ',
        now: T,
      }),
    ).toThrow();

    const inbox = deliveries.resolve(row.id, {
      resolution: 'accepted',
      evidenceSource: 'inbox_event',
      evidenceRef: 'evt_1',
      actor: 'human',
      actorKind: 'human',
      authorization: 'human',
      reason: 'exact match',
      now: T,
    });
    expect(inbox?.transportState).toBe('inbox');
    expect(inbox?.transportConfidence).toBe('observed');
    expect(inbox?.unknownSince).toBeNull();
    const audit = deliveries.listResolutions(row.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      kind: 'resolve',
      evidenceSource: 'inbox_event',
      previousState: 'outcome_unknown',
      newState: 'inbox',
      generation: 1,
    });
    db.close();
  });

  it('requeues from dead with a new generation, cleared claim/lease/dead_cause, and an audit row', () => {
    const { db, deliveries, messageId } = setup();
    const row = deliveries.insert({
      deliveryKey: '1:ses_a',
      messageId,
      sender: 'boss',
      recipient: 'A',
      recipientSession: 'ses_a',
      channel: 'session',
      kind: 'message',
      transportState: 'dead',
      transportConfidence: 'observed',
      deadCause: 'attempt_cap',
      now: T,
    });
    const requeued = deliveries.requeue(row.id, { actor: 'human', reason: 'retry', now: T });
    expect(requeued?.transportState).toBe('created');
    expect(requeued?.attemptGeneration).toBe(2);
    expect(requeued?.attempts).toBe(0);
    expect(requeued?.claimedAt).toBeNull();
    expect(requeued?.leaseExpiresAt).toBeNull();
    expect(requeued?.deadCause).toBeNull();
    expect(deliveries.listResolutions(row.id)[0]).toMatchObject({
      kind: 'requeue',
      previousState: 'dead',
      newState: 'created',
      generation: 2,
    });
    db.close();
  });

  it('clears accepted_at and inbox_at when requeueing a timestamped expired delivery', () => {
    const { db, deliveries, messageId } = setup();
    const row = deliveries.insert({
      deliveryKey: '1:ses_timestamped',
      messageId,
      sender: 'boss',
      recipient: 'A',
      recipientSession: 'ses_a',
      channel: 'session',
      kind: 'message',
      transportState: 'inbox',
      transportConfidence: 'observed',
      now: T,
    });
    expect(row.acceptedAt).toBe(T);
    expect(row.inboxAt).toBe(T);
    db.prepare("UPDATE coordination_deliveries SET transport_state = 'expired' WHERE id = ?").run(row.id);
    const requeued = deliveries.requeue(row.id, { actor: 'human', reason: 'retry', now: T });
    expect(requeued.acceptedAt).toBeNull();
    expect(requeued.inboxAt).toBeNull();
    db.close();
  });

  it('does not insert a stale attempt when the attempt row is missing', () => {
    const { db, deliveries, messageId } = setup();
    const row = insert(db, deliveries, messageId);
    expect(deliveries.recordStaleAttempt(row.id, 1, 1, 'w1', 'late', T)).toBe(false);
    expect(deliveries.listAttempts(row.id)).toHaveLength(0);
    deliveries.claim(row.id, { worker: 'w1', leaseMs: 60_000, now: T });
    expect(deliveries.recordStaleAttempt(row.id, 1, 1, 'w1', 'late', T)).toBe(true);
    expect(deliveries.listAttempts(row.id)[0]?.result).toBe('stale');
    db.close();
  });

  it('derives the message projection and keeps 1 sticky', () => {
    const { db, deliveries, messageId } = setup();
    const accepted = deliveries.insert({
      deliveryKey: '1:ses_a',
      messageId,
      sender: 'boss',
      recipient: 'A',
      recipientSession: 'ses_a',
      channel: 'session',
      kind: 'message',
      transportState: 'accepted',
      transportConfidence: 'observed',
      now: T,
    });
    const failed = deliveries.insert({
      deliveryKey: '1:ses_b',
      messageId,
      sender: 'boss',
      recipient: 'B',
      recipientSession: 'ses_b',
      channel: 'session',
      kind: 'message',
      transportState: 'failed',
      transportConfidence: 'observed',
      now: T,
    });
    expect(deliveries.refreshMessageProjection(messageId)).toBe(3);
    db.prepare("UPDATE messages SET delivery_state = 1 WHERE id = ?").run(messageId);
    deliveries.recordResult(accepted.id, 1, 'accepted', { now: T });
    expect(deliveries.refreshMessageProjection(messageId)).toBe(1);
    deliveries.touch(failed.id, { lastError: 'no change', now: T });
    expect(deliveries.refreshMessageProjection(messageId)).toBe(1);
    db.close();
  });

  it('projects an explicitly zero-recipient message to 2 but leaves a missing-row message alone', () => {
    const { db, deliveries, messageId } = setup();
    expect(deliveries.refreshMessageProjection(messageId)).toBe(0);
    expect(deliveries.refreshMessageProjection(messageId, { noIntended: true })).toBe(2);
    expect((db.prepare('SELECT delivery_state FROM messages WHERE id = ?').get(messageId) as { delivery_state: number }).delivery_state).toBe(2);
    db.close();
  });

  it('reads every existing delivery key grouped by message in one call', () => {
    const { db, deliveries, messageId } = setup();
    insert(db, deliveries, messageId, '1:ses_a');
    insert(db, deliveries, messageId, '1:ses_b');
    db.prepare("INSERT INTO messages (ts, sender, receiver, body, delivery_state) VALUES (?, 'boss', 'A', 'second', 0)").run(T);
    const second = (db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id;
    deliveries.insert({
      deliveryKey: `${second}:archive`,
      messageId: second,
      sender: 'boss',
      recipient: 'human',
      recipientSession: null,
      channel: 'archive',
      kind: 'message',
      transportState: 'accepted',
      transportConfidence: 'observed',
      now: T,
    });
    expect(deliveries.deliveryKeysByMessage()).toEqual(
      new Map([
        [messageId, ['1:ses_a', '1:ses_b']],
        [second, [`${second}:archive`]],
      ]),
    );
    db.close();
  });

  it('refreshes every message projection set-based, keeping a sticky 1 and a row-less message unchanged', () => {
    const { db, deliveries, messageId } = setup();
    insert(db, deliveries, messageId, '1:ses_a');
    db.prepare("UPDATE coordination_deliveries SET transport_state = 'accepted' WHERE delivery_key = '1:ses_a'").run();
    db.prepare("INSERT INTO messages (ts, sender, receiver, body, delivery_state) VALUES (?, 'boss', 'A', 'mixed', 0)").run(T);
    const mixed = (db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id;
    deliveries.insert({
      deliveryKey: `${mixed}:accepted`,
      messageId: mixed,
      sender: 'boss',
      recipient: 'A',
      recipientSession: 'ses_a',
      channel: 'session',
      kind: 'message',
      transportState: 'accepted',
      transportConfidence: 'observed',
      now: T,
    });
    deliveries.insert({
      deliveryKey: `${mixed}:failed`,
      messageId: mixed,
      sender: 'boss',
      recipient: 'B',
      recipientSession: 'ses_b',
      channel: 'session',
      kind: 'message',
      transportState: 'failed',
      transportConfidence: 'observed',
      now: T,
    });
    db.prepare("INSERT INTO messages (ts, sender, receiver, body, delivery_state) VALUES (?, 'boss', 'A', 'sticky', 1)").run(T);
    const sticky = (db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id;
    deliveries.insert({
      deliveryKey: `${sticky}:failed`,
      messageId: sticky,
      sender: 'boss',
      recipient: 'A',
      recipientSession: 'ses_a',
      channel: 'session',
      kind: 'message',
      transportState: 'failed',
      transportConfidence: 'observed',
      now: T,
    });
    db.prepare("INSERT INTO messages (ts, sender, receiver, body, delivery_state) VALUES (?, 'boss', 'A', 'orphan', 0)").run(T);
    const orphan = (db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id;

    deliveries.refreshAllMessageProjections();

    const state = (id: number) =>
      (db.prepare('SELECT delivery_state FROM messages WHERE id = ?').get(id) as { delivery_state: number }).delivery_state;
    expect(state(messageId)).toBe(1);
    expect(state(mixed)).toBe(3);
    expect(state(sticky)).toBe(1);
    expect(state(orphan)).toBe(0);
    db.close();
  });

  it('sets accepted_at and inbox_at on resolve and archive insert', () => {
    const { db, deliveries, messageId } = setup();
    const accepted = deliveries.insert({
      deliveryKey: '1:ses_accepted',
      messageId,
      sender: 'boss',
      recipient: 'A',
      recipientSession: 'ses_accepted',
      channel: 'session',
      kind: 'message',
      transportState: 'outcome_unknown',
      transportConfidence: 'estimated',
      now: T,
    });
    const a = deliveries.resolve(accepted.id, {
      resolution: 'accepted',
      evidenceSource: 'session_row',
      actor: 'human',
      actorKind: 'human',
      authorization: 'human',
      reason: 'session row',
      now: T,
    });
    expect(a.transportState).toBe('accepted');
    expect(a.acceptedAt).toBe(T);

    const inbox = deliveries.insert({
      deliveryKey: '1:ses_inbox',
      messageId,
      sender: 'boss',
      recipient: 'A',
      recipientSession: 'ses_inbox',
      channel: 'session',
      kind: 'message',
      transportState: 'outcome_unknown',
      transportConfidence: 'estimated',
      now: T,
    });
    const i = deliveries.resolve(inbox.id, {
      resolution: 'accepted',
      evidenceSource: 'inbox_event',
      actor: 'system',
      actorKind: 'system',
      authorization: 'automatic',
      reason: 'late exact event',
      now: T,
    });
    expect(i.transportState).toBe('inbox');
    expect(i.acceptedAt).toBe(T);
    expect(i.inboxAt).toBe(T);

    const archive = deliveries.insert({
      deliveryKey: '1:archive',
      messageId,
      sender: 'boss',
      recipient: 'human',
      recipientSession: null,
      channel: 'archive',
      kind: 'message',
      transportState: 'accepted',
      transportConfidence: 'observed',
      now: T,
    });
    expect(archive.acceptedAt).toBe(T);
    db.close();
  });

  it('enforces the resolve authorization matrix', () => {
    const { db, deliveries, messageId } = setup();
    const make = (key: string, attempts = 1) => {
      const row = deliveries.insert({
        deliveryKey: key,
        messageId,
        sender: 'boss',
        recipient: 'A',
        recipientSession: 'ses_a',
        channel: 'session',
        kind: 'message',
        transportState: 'outcome_unknown',
        transportConfidence: 'estimated',
        now: T,
      });
      db.prepare('UPDATE coordination_deliveries SET attempts = ? WHERE id = ?').run(attempts, row.id);
      return row;
    };
    const human = { actor: 'human', actorKind: 'human' as const, authorization: 'human' as const };
    const system = { actor: 'system', actorKind: 'system' as const, authorization: 'automatic' as const };

    expect(() =>
      deliveries.resolve(make('1:a').id, { resolution: 'accepted', evidenceSource: 'session_row', ...system, reason: 'x', now: T }),
    ).toThrow();
    expect(() =>
      deliveries.resolve(make('1:b').id, { resolution: 'unknown', evidenceSource: 'human_investigation', ...system, reason: 'x', now: T }),
    ).toThrow();
    expect(() =>
      deliveries.resolve(make('1:c').id, { resolution: 'dead', evidenceSource: 'no_evidence', ...system, reason: 'x', now: T }),
    ).toThrow();

    expect(
      deliveries.resolve(make('1:d').id, { resolution: 'accepted', evidenceSource: 'inbox_event', ...system, reason: 'late exact event', now: T })
        .transportState,
    ).toBe('inbox');
    expect(
      deliveries.resolve(make('1:e').id, { resolution: 'failed', evidenceSource: 'port_refusal', ...system, reason: 'late refusal', now: T })
        .transportState,
    ).toBe('failed');
    expect(
      deliveries.resolve(make('1:f').id, { resolution: 'unknown', evidenceSource: 'human_investigation', ...human, reason: 'inconclusive', now: T })
        .transportState,
    ).toBe('outcome_unknown');
    expect(
      deliveries.resolve(make('1:g').id, { resolution: 'dead', evidenceSource: 'no_evidence', ...human, reason: 'no evidence', now: T })
        .deadCause,
    ).toBe('human_no_evidence');
    expect(
      deliveries.resolve(make('1:h', 2).id, { resolution: 'failed', evidenceSource: 'port_refusal', ...human, reason: 'refused twice', now: T })
        .deadCause,
    ).toBe('attempt_cap');
    db.close();
  });

  it('refuses requeue from non-requeueable states and requires a reason', () => {
    const { db, deliveries, messageId } = setup();
    const row = (key: string, state: string) =>
      deliveries.insert({
        deliveryKey: key,
        messageId,
        sender: 'boss',
        recipient: 'A',
        recipientSession: 'ses_a',
        channel: 'session',
        kind: 'message',
        transportState: state as never,
        transportConfidence: 'observed',
        deadCause: state === 'dead' ? 'attempt_cap' : null,
        now: T,
      });
    for (const state of ['accepted', 'inbox', 'created', 'cancelled', 'superseded']) {
      expect(() => deliveries.requeue(row(`1:${state}`, state).id, { actor: 'human', reason: 'x', now: T })).toThrow();
    }
    const sending = deliveries.insert({
      deliveryKey: '1:sending',
      messageId,
      sender: 'boss',
      recipient: 'A',
      recipientSession: 'ses_a',
      channel: 'session',
      kind: 'message',
      transportState: 'sending',
      transportConfidence: 'observed',
      now: T,
    });
    expect(() => deliveries.requeue(sending.id, { actor: 'human', reason: 'x', now: T })).toThrow();
    expect(() => deliveries.requeue(row('1:dead', 'dead').id, { actor: 'human', reason: ' ', now: T })).toThrow();
    for (const state of ['outcome_unknown', 'expired', 'failed', 'dead']) {
      const requeued = deliveries.requeue(row(`1:r-${state}`, state).id, { actor: 'human', reason: 'retry', now: T });
      expect(requeued.transportState).toBe('created');
      expect(requeued.attemptGeneration).toBe(2);
    }
    db.close();
  });

  it('scopes the lease sweep by generation', () => {
    const { db, deliveries, messageId } = setup();
    const row = deliveries.insert({
      deliveryKey: '1:leased',
      messageId,
      sender: 'boss',
      recipient: 'A',
      recipientSession: 'ses_a',
      channel: 'session',
      kind: 'message',
      transportState: 'sending',
      transportConfidence: 'observed',
      now: T,
    });
    db.prepare("UPDATE coordination_deliveries SET attempt_generation = 2, lease_expires_at = '2026-12-10T00:00:01.000Z' WHERE id = ?").run(row.id);
    expect(deliveries.expireLeases('2026-12-10T00:01:00.000Z', 1)).toBe(0);
    expect(deliveries.expireLeases('2026-12-10T00:01:00.000Z', 2)).toBe(1);
    db.close();
  });

  it('persists rounds and escalations', () => {
    const { db, deliveries, rounds, escalations, messageId } = setup();
    const p = db.prepare("INSERT INTO registered_projects (name, path, created_at, created_by) VALUES ('P','/P','t','human')").run();
    const projectId = (db.prepare("SELECT id FROM registered_projects WHERE name='P'").get() as { id: number }).id;
    db.prepare("INSERT INTO tasks (project_id, phase, title, status, created_at, updated_at) VALUES (?,1,'T','To do','t','t')").run(projectId);
    const taskId = (db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id;
    const round = rounds.create({ taskId, project: 'P', round: 1, owner: 'A', state: 'open', openedAt: T, now: T });
    expect(rounds.find(taskId, 1)?.id).toBe(round.id);
    expect(() => rounds.create({ taskId, project: 'P', round: 1, owner: 'A', state: 'open', openedAt: T, now: T })).toThrow();
    const escalation = escalations.create({ subjectKind: 'delivery', subjectId: 1, reason: 'stuck', tier: 1, raisedBy: 'A', now: T });
    expect(escalations.list()[0]?.id).toBe(escalation.id);
    db.close();
  });
});
