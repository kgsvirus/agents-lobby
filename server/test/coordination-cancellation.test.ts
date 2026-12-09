// D10: human cancellation. Authorization, the created-only fence, the response
// shapes, audit columns, privacy of a 403, and the cancel/claim race.
import { describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { buildApp } from '../src/app.js';
import type { AppConfig } from '../src/infrastructure/config/index.js';
import { CoordinationDeliveryRepository } from '../src/modules/coordination/infrastructure/delivery-repository.js';
import type { DeliveryRow } from '../src/modules/coordination/application/ports.js';
import type { TransportState } from '../src/modules/coordination/domain/delivery.js';
import { fakeOpenCode } from './chat-fakes.js';
import { makeConfig, tempDir } from './helpers.js';

const REGISTRY = {
  serverUrl: 'http://localhost:4096',
  boss: { name: 'boss', project: 'Agents-Lobby', session: 'ses_boss' },
  agents: [{ name: 'dev', project: 'TaskFlow', session: 'ses_dev', role: 'developer' }],
};

const PEER_AUTH = {
  tokens: {
    'tok-human': { name: 'human', kind: 'human' },
    'tok-dev': { name: 'dev', kind: 'agent' },
  },
};

function setup() {
  const dir = tempDir();
  const registryPath = join(dir, 'agents.json');
  writeFileSync(registryPath, JSON.stringify(REGISTRY));
  const peerAuthFile = join(dir, 'peer-auth.json');
  writeFileSync(peerAuthFile, JSON.stringify({ tokens: PEER_AUTH.tokens }));
  mkdirSync(join(dir, 'projects'), { recursive: true });
  const config: AppConfig = makeConfig(
    dir,
    { LOBBY_REGISTRY_PATH: registryPath, LOBBY_PROJECTS_DIR: join(dir, 'projects') },
    join(dir, 'absent.auth.json'),
    peerAuthFile,
  );
  const app = buildApp(config, { opencode: fakeOpenCode().integration });
  return { app, config };
}

/** A second connection to the app's database: fixtures and assertions. */
function dbOf(config: AppConfig): Database.Database {
  return new Database(config.dbPath);
}

function insertDelivery(
  db: Database.Database,
  key: string,
  state: TransportState = 'created',
): DeliveryRow {
  const repo = new CoordinationDeliveryRepository(db);
  const row = repo.insert({
    deliveryKey: key,
    sender: 'boss',
    recipient: 'A',
    recipientSession: 'ses_a',
    channel: 'session',
    kind: 'message',
    transportState: state,
    transportConfidence: 'observed',
    deadCause: state === 'dead' ? 'attempt_cap' : null,
  });
  return row;
}

function deliveryRow(db: Database.Database, id: number): DeliveryRow {
  const repo = new CoordinationDeliveryRepository(db);
  const row = repo.findById(id);
  if (row === null) throw new Error(`delivery ${id} missing`);
  return row;
}

function eventsOf(db: Database.Database): number {
  return (db.prepare("SELECT COUNT(*) n FROM events WHERE type = 'coordination.delivery_changed'").get() as {
    n: number;
  }).n;
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function withApp(
  run: (ctx: { app: FastifyInstance; config: AppConfig; db: Database.Database }) => Promise<void>,
): Promise<void> {
  const { app, config } = setup();
  const db = dbOf(config);
  try {
    await app.ready();
    await run({ app, config, db });
  } finally {
    db.close();
    await app.close();
  }
}

describe('D10: cancelling a created delivery', () => {
  it('cancels, attributes the principal, stores the reason and publishes one event', async () => {
    await withApp(async ({ app, db }) => {
      const row = insertDelivery(db, 'c1:ses_a');
      const res = await app.inject({
        method: 'POST',
        url: `/api/coordination/deliveries/${row.id}/cancel`,
        headers: auth('tok-human'),
        payload: { generation: row.attemptGeneration, reason: '  not needed  ' },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toEqual({
        id: row.id,
        transportState: 'cancelled',
        attemptGeneration: row.attemptGeneration,
        cancelledBy: 'human',
        cancelReason: 'not needed',
        at: expect.any(String),
      });

      const stored = deliveryRow(db, row.id);
      expect(stored.transportState).toBe('cancelled');
      expect(stored.cancelledBy).toBe('human');
      expect(stored.cancelReason).toBe('not needed');
      expect(eventsOf(db)).toBe(1);
    });
  });

  it('refuses an empty or whitespace-only reason with 400 and writes nothing', async () => {
    await withApp(async ({ app, db }) => {
      const row = insertDelivery(db, 'c2:ses_a');
      for (const reason of ['', '   ']) {
        const res = await app.inject({
          method: 'POST',
          url: `/api/coordination/deliveries/${row.id}/cancel`,
          headers: auth('tok-human'),
          payload: { generation: row.attemptGeneration, reason },
        });
        expect(res.statusCode).toBe(400);
      }
      expect(deliveryRow(db, row.id).transportState).toBe('created');
      expect(eventsOf(db)).toBe(0);
    });
  });

  it('refuses an agent principal with 403 and exposes no delivery fields', async () => {
    await withApp(async ({ app, db }) => {
      const row = insertDelivery(db, 'c3:ses_a');
      const res = await app.inject({
        method: 'POST',
        url: `/api/coordination/deliveries/${row.id}/cancel`,
        headers: auth('tok-dev'),
        payload: { generation: row.attemptGeneration, reason: 'let me' },
      });

      expect(res.statusCode).toBe(403);
      expect(Object.keys(res.json())).toEqual(['error']);
      expect(Object.keys(res.json().error).sort()).toEqual(['code', 'message']);
      expect(res.json().error.code).toBe('human_only');
      expect(res.body).not.toContain('cancelledBy');
      expect(res.body).not.toContain('ses_a');
      expect(deliveryRow(db, row.id).transportState).toBe('created');
      expect(eventsOf(db)).toBe(0);
    });
  });

  it('returns 409 state_changed with the current state for every non-created state', async () => {
    await withApp(async ({ app, db }) => {
      const states = [
        'sending',
        'accepted',
        'inbox',
        'outcome_unknown',
        'failed',
        'dead',
        'expired',
        'cancelled',
        'superseded',
      ] as const;
      for (const [index, state] of states.entries()) {
        const row = insertDelivery(db, `s${index}:ses_a`, state);
        const res = await app.inject({
          method: 'POST',
          url: `/api/coordination/deliveries/${row.id}/cancel`,
          headers: auth('tok-human'),
          payload: { generation: row.attemptGeneration, reason: 'nope' },
        });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toEqual({
          error: {
            code: 'state_changed',
            currentState: state,
            attemptGeneration: row.attemptGeneration,
          },
        });
      }
      expect(eventsOf(db)).toBe(0);
    });
  });

  it('returns 409 for a stale generation and leaves the row untouched', async () => {
    await withApp(async ({ app, db }) => {
      const row = insertDelivery(db, 'c5:ses_a');
      const res = await app.inject({
        method: 'POST',
        url: `/api/coordination/deliveries/${row.id}/cancel`,
        headers: auth('tok-human'),
        payload: { generation: row.attemptGeneration + 1, reason: 'stale' },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('state_changed');
      expect(deliveryRow(db, row.id).transportState).toBe('created');
      expect(eventsOf(db)).toBe(0);
    });
  });

  it('lets exactly one of cancel and claim win', async () => {
    await withApp(async ({ app, db }) => {
      const repo = new CoordinationDeliveryRepository(db);
      // Claim wins: the cancel is refused and the prompt proceeds.
      const claimed = insertDelivery(db, 'r1:ses_a');
      expect(repo.claim(claimed.id, { worker: 'w', leaseMs: 60_000, now: new Date().toISOString() })).not.toBeNull();
      const refused = await app.inject({
        method: 'POST',
        url: `/api/coordination/deliveries/${claimed.id}/cancel`,
        headers: auth('tok-human'),
        payload: { generation: claimed.attemptGeneration, reason: 'too late' },
      });
      expect(refused.statusCode).toBe(409);
      expect(deliveryRow(db, claimed.id).transportState).toBe('sending');

      // Cancel wins: the claim matches nothing and no prompt can follow.
      const open = insertDelivery(db, 'r2:ses_a');
      const cancelled = await app.inject({
        method: 'POST',
        url: `/api/coordination/deliveries/${open.id}/cancel`,
        headers: auth('tok-human'),
        payload: { generation: open.attemptGeneration, reason: 'withdrawn' },
      });
      expect(cancelled.statusCode).toBe(200);
      expect(repo.claim(open.id, { worker: 'w', leaseMs: 60_000, now: new Date().toISOString() })).toBeNull();
      expect(deliveryRow(db, open.id).transportState).toBe('cancelled');
    });
  });
  it('refuses a cancel while another writer holds the lock and succeeds after release', async () => {
    await withApp(async ({ db }) => {
      const row = insertDelivery(db, 'busy:ses_a');
      const other = new Database(db.name);
      db.pragma('busy_timeout = 0');
      other.pragma('busy_timeout = 0');
      other.exec('BEGIN IMMEDIATE');
      let code: string | undefined;
      try {
        new CoordinationDeliveryRepository(db).cancelCreated(row.id, {
          generation: row.attemptGeneration,
          actor: 'human',
          reason: 'blocked',
          now: new Date().toISOString(),
        });
      } catch (err) {
        code = (err as { code?: string }).code;
      } finally {
        other.exec('ROLLBACK');
        other.close();
      }
      expect(code).toBe('SQLITE_BUSY');
      expect(deliveryRow(db, row.id).transportState).toBe('created');
      expect(eventsOf(db)).toBe(0);

      const retried = new CoordinationDeliveryRepository(db).cancelCreated(row.id, {
        generation: row.attemptGeneration,
        actor: 'human',
        reason: 'after release',
        now: new Date().toISOString(),
      });
      expect(retried?.transportState).toBe('cancelled');
    });
  });
});