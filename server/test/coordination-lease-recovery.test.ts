// D9: expired-lease recovery. The sweeper lists fenced candidates and recovers
// one under a six-part fence, in one transaction with the stale-attempt mark.
import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { migrationsFolder, openDatabase, runMigrations } from '../src/infrastructure/database/client.js';
import { CoordinationDeliveryRepository } from '../src/modules/coordination/infrastructure/delivery-repository.js';
import type { DeliveryRow } from '../src/modules/coordination/application/ports.js';
import { tempDir } from './helpers.js';

const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-01-01T00:01:01.000Z'; // T0 + 61 s: a 60 s lease is expired
const LEASE_MS = 60_000;

function setup() {
  const path = join(tempDir(), 'leases.db');
  const handle = openDatabase(path);
  runMigrations(handle.db, migrationsFolder());
  return { path, sqlite: handle.sqlite, repo: new CoordinationDeliveryRepository(handle.sqlite) };
}

function sendingRow(
  repo: CoordinationDeliveryRepository,
  options: { key?: string; worker?: string; now?: string; leaseMs?: number } = {},
): DeliveryRow {
  const created = repo.insert({
    deliveryKey: options.key ?? 'd1:ses_a',
    sender: 'boss',
    recipient: 'A',
    recipientSession: 'ses_a',
    channel: 'session',
    kind: 'message',
    transportState: 'created',
    transportConfidence: 'observed',
    now: options.now ?? T0,
  });
  const claimed = repo.claim(created.id, {
    worker: options.worker ?? 'worker-1',
    leaseMs: options.leaseMs ?? LEASE_MS,
    now: options.now ?? T0,
  });
  if (claimed === null) throw new Error('claim failed in fixture');
  return claimed;
}

function attemptRow(db: Database.Database, id: number): { result: string; error: string | null } {
  return db
    .prepare('SELECT result, error FROM coordination_delivery_attempts WHERE delivery_id = ? ORDER BY id DESC LIMIT 1')
    .get(id) as { result: string; error: string | null };
}

function events(db: Database.Database): number {
  return (db.prepare('SELECT COUNT(*) n FROM events').get() as { n: number }).n;
}

describe('D9: listing expired leases', () => {
  it('selects only sending, claimed, expired rows with the five fields', () => {
    const f = setup();
    const expired = sendingRow(f.repo, { key: 'a:ses_a' });
    const fresh = sendingRow(f.repo, { key: 'b:ses_a', leaseMs: 3_600_000 });
    const created = f.repo.insert({
      deliveryKey: 'c:ses_a',
      sender: 'boss',
      recipient: 'A',
      channel: 'session',
      kind: 'message',
      transportState: 'created',
      transportConfidence: 'observed',
      now: T0,
    });
    // A sending row without a claimant is not recoverable by this path (LM-05).
    const noClaimant = sendingRow(f.repo, { key: 'd:ses_a' });
    f.sqlite.prepare('UPDATE coordination_deliveries SET claimed_by = NULL WHERE id = ?').run(noClaimant.id);

    const listed = f.repo.listExpiredLeases(T1, 10);

    expect(listed.map((row) => row.id)).toEqual([expired.id]);
    expect(listed[0]).toEqual({
      id: expired.id,
      attemptGeneration: expired.attemptGeneration,
      attemptNo: expired.attempts,
      claimedBy: 'worker-1',
      leaseExpiresAt: expired.leaseExpiresAt,
    });
    expect(listed.some((row) => row.id === fresh.id)).toBe(false);
    expect(listed.some((row) => row.id === created.id)).toBe(false);
  });

  it('treats a lease expiring exactly now as expired and orders by expiry with a limit', () => {
    const f = setup();
    const first = sendingRow(f.repo, { key: 'a:ses_a', leaseMs: 30_000 }); // expires 00:00:30
    const second = sendingRow(f.repo, { key: 'b:ses_a' }); // expires 00:01:00

    const atBoundary = f.repo.listExpiredLeases(first.leaseExpiresAt as string, 10);
    expect(atBoundary.map((row) => row.id)).toEqual([first.id]);

    const limited = f.repo.listExpiredLeases(T1, 1);
    expect(limited.map((row) => row.id)).toEqual([first.id]);
    expect(f.repo.listExpiredLeases(T1, 10).map((row) => row.id)).toEqual([first.id, second.id]);
  });
});

describe('D9: recovering one expired lease', () => {
  it('moves the delivery to outcome_unknown and marks the attempt stale in one step', () => {
    const f = setup();
    const row = sendingRow(f.repo);

    const recovered = f.repo.recoverExpiredLease({
      id: row.id,
      generation: row.attemptGeneration,
      attemptNo: row.attempts,
      claimedBy: 'worker-1',
      now: T1,
    });

    expect(recovered).not.toBeNull();
    expect(recovered?.transportState).toBe('outcome_unknown');
    expect(recovered?.transportConfidence).toBe('estimated');
    expect(recovered?.unknownSince).toBe(T1);
    expect(recovered?.updatedAt).toBe(T1);
    expect(attemptRow(f.sqlite, row.id)).toEqual({
      result: 'stale',
      error: 'worker-1: lease_expired',
    });
    expect(events(f.sqlite)).toBe(0);
  });

  it('refuses a stale generation, attempt number or claimant without writing anything', () => {
    const f = setup();
    const row = sendingRow(f.repo);
    const before = f.repo.findById(row.id);
    const attemptBefore = attemptRow(f.sqlite, row.id);

    const cases = [
      { id: row.id, generation: row.attemptGeneration + 1, attemptNo: row.attempts, claimedBy: 'worker-1' },
      { id: row.id, generation: row.attemptGeneration, attemptNo: row.attempts + 1, claimedBy: 'worker-1' },
      { id: row.id, generation: row.attemptGeneration, attemptNo: row.attempts, claimedBy: 'worker-2' },
    ];
    for (const input of cases) {
      expect(f.repo.recoverExpiredLease({ ...input, now: T1 })).toBeNull();
    }

    expect(f.repo.findById(row.id)).toEqual(before);
    expect(attemptRow(f.sqlite, row.id)).toEqual(attemptBefore);
    expect(events(f.sqlite)).toBe(0);
  });

  it('refuses an unexpired lease and any non-sending delivery', () => {
    const f = setup();
    const row = sendingRow(f.repo);
    const created = f.repo.insert({
      deliveryKey: 'c:ses_a',
      sender: 'boss',
      recipient: 'A',
      channel: 'session',
      kind: 'message',
      transportState: 'created',
      transportConfidence: 'observed',
      now: T0,
    });

    expect(
      f.repo.recoverExpiredLease({
        id: row.id,
        generation: row.attemptGeneration,
        attemptNo: row.attempts,
        claimedBy: 'worker-1',
        now: T0,
      }),
    ).toBeNull();
    expect(
      f.repo.recoverExpiredLease({
        id: created.id,
        generation: created.attemptGeneration,
        attemptNo: created.attempts,
        claimedBy: 'worker-1',
        now: T1,
      }),
    ).toBeNull();
    expect(f.repo.findById(row.id)?.transportState).toBe('sending');
    expect(f.repo.findById(created.id)?.transportState).toBe('created');
    expect(attemptRow(f.sqlite, row.id)).toEqual({ result: 'sending', error: null });
  });

  it('is a no-op on the second call from a second worker', () => {
    const f = setup();
    const row = sendingRow(f.repo);
    const input = { id: row.id, generation: row.attemptGeneration, attemptNo: row.attempts, now: T1 };

    expect(f.repo.recoverExpiredLease({ ...input, claimedBy: 'worker-1' })).not.toBeNull();
    const settled = f.repo.findById(row.id);

    expect(f.repo.recoverExpiredLease({ ...input, claimedBy: 'worker-1' })).toBeNull();
    expect(f.repo.recoverExpiredLease({ ...input, claimedBy: 'worker-2' })).toBeNull();
    expect(f.repo.findById(row.id)).toEqual(settled);
    expect(attemptRow(f.sqlite, row.id)).toEqual({ result: 'stale', error: 'worker-1: lease_expired' });
  });

  it('rolls the delivery update back when the stale-attempt mark fails', () => {
    const f = setup();
    const row = sendingRow(f.repo);
    const before = f.repo.findById(row.id);
    // Inject a failure at the attempt write, which runs after the delivery update.
    f.sqlite.exec(
      "CREATE TRIGGER d9_fail_attempt BEFORE UPDATE ON coordination_delivery_attempts WHEN NEW.delivery_id = " +
        `${row.id} BEGIN SELECT RAISE(ABORT, 'd9 injected'); END`,
    );

    let thrown: unknown;
    try {
      f.repo.recoverExpiredLease({
        id: row.id,
        generation: row.attemptGeneration,
        attemptNo: row.attempts,
        claimedBy: 'worker-1',
        now: T1,
      });
    } catch (err) {
      thrown = err;
    }

    expect(String((thrown as Error | undefined)?.message)).toContain('d9 injected');

    expect(f.repo.findById(row.id)).toEqual(before);
    expect(attemptRow(f.sqlite, row.id).result).toBe('sending');
    expect(events(f.sqlite)).toBe(0);
  });
  it('lets exactly one of two workers holding the same candidate list recover it', () => {
    const f = setup();
    const row = sendingRow(f.repo);

    // Two workers each list the same expired lease before either writes.
    const listA = f.repo.listExpiredLeases(T1, 10);
    const listB = f.repo.listExpiredLeases(T1, 10);
    expect(listA.map((lease) => lease.id)).toEqual([row.id]);
    expect(listB.map((lease) => lease.id)).toEqual([row.id]);

    const claimOf = (lease: { id: number; attemptGeneration: number; attemptNo: number; claimedBy: string }) => ({
      id: lease.id,
      generation: lease.attemptGeneration,
      attemptNo: lease.attemptNo,
      claimedBy: lease.claimedBy,
      now: T1,
    });
    const winner = f.repo.recoverExpiredLease(claimOf(listA[0]!));
    const loser = f.repo.recoverExpiredLease(claimOf(listB[0]!));

    expect(winner).not.toBeNull();
    expect(loser).toBeNull();
    const stale = f.sqlite
      .prepare("SELECT COUNT(*) n FROM coordination_delivery_attempts WHERE delivery_id = ? AND result = 'stale'")
      .get(row.id) as { n: number };
    expect(stale.n).toBe(1);
  });

  it('fails with SQLITE_BUSY while another writer holds the database, then succeeds on retry', () => {
    const f = setup();
    const row = sendingRow(f.repo);
    const other = new Database(f.path);
    f.sqlite.pragma('busy_timeout = 0');
    other.pragma('busy_timeout = 0');
    other.exec('BEGIN IMMEDIATE');
    try {
      let code: string | undefined;
      try {
        f.repo.recoverExpiredLease({
          id: row.id,
          generation: row.attemptGeneration,
          attemptNo: row.attempts,
          claimedBy: 'worker-1',
          now: T1,
        });
      } catch (err) {
        code = (err as { code?: string }).code;
      }
      expect(code).toBe('SQLITE_BUSY');
    } finally {
      other.exec('ROLLBACK');
      other.close();
    }

    expect(f.repo.findById(row.id)?.transportState).toBe('sending');
    expect(attemptRow(f.sqlite, row.id).result).toBe('sending');

    const retried = f.repo.recoverExpiredLease({
      id: row.id,
      generation: row.attemptGeneration,
      attemptNo: row.attempts,
      claimedBy: 'worker-1',
      now: T1,
    });
    expect(retried?.transportState).toBe('outcome_unknown');
  });
  it('refuses a stale tuple after the row was recovered, requeued and claimed again', () => {
    const f = setup();
    const row = sendingRow(f.repo);
    const staleTuple = {
      id: row.id,
      generation: row.attemptGeneration,
      attemptNo: row.attempts,
      claimedBy: 'worker-1',
      now: T1,
    };

    expect(f.repo.recoverExpiredLease(staleTuple)?.transportState).toBe('outcome_unknown');
    const requeued = f.repo.requeue(row.id, { actor: 'human', reason: 'retry', now: T1 });
    expect(requeued.transportState).toBe('created');
    expect(requeued.attemptGeneration).toBe(row.attemptGeneration + 1);
    const reclaimed = f.repo.claim(row.id, { worker: 'worker-2', leaseMs: 60_000, now: T1 });
    expect(reclaimed?.attempts).toBe(1);

    // The old worker's tuple names the previous generation and claimant.
    expect(f.repo.recoverExpiredLease(staleTuple)).toBeNull();
    expect(f.repo.findById(row.id)?.transportState).toBe('sending');
    expect(f.repo.listExpiredLeases(T1, 10).map((lease) => lease.id)).not.toContain(row.id);
    expect(attemptRow(f.sqlite, row.id).result).toBe('sending');
  });
});