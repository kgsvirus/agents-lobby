// ST-01: the bounded delivery read. It is where a cancelling client reads the
// generation (CN-07) and where a stuck `created` row becomes visible.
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
import { correlationKey } from '../src/modules/coordination/domain/correlation.js';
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
  return { app, config, db: new Database(config.dbPath) };
}

function insertMessage(db: Database.Database, sender: string, body: string): number {
  db.prepare('INSERT INTO messages (ts, sender, receiver, body, delivery_state) VALUES (?, ?, ?, ?, ?)').run(
    '2026-01-01T00:00:00.000Z',
    sender,
    'A',
    body,
    1,
  );
  return (db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id;
}

function insertDelivery(
  db: Database.Database,
  key: string,
  state: TransportState,
  extra: { messageId?: number | null; correlationKey?: string | null } = {},
): DeliveryRow {
  return new CoordinationDeliveryRepository(db).insert({
    deliveryKey: key,
    messageId: extra.messageId ?? null,
    sender: 'boss',
    recipient: 'A',
    recipientSession: 'ses_a',
    channel: 'session',
    kind: 'message',
    transportState: state,
    transportConfidence: 'observed',
    correlationKey: extra.correlationKey ?? null,
  });
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function withApp(
  run: (ctx: { app: FastifyInstance; db: Database.Database }) => Promise<void>,
): Promise<void> {
  const { app, db } = setup();
  try {
    await app.ready();
    await run({ app, db });
  } finally {
    db.close();
    await app.close();
  }
}

describe('ST-01: bounded delivery read', () => {
  it('requires a state and a sane limit', async () => {
    await withApp(async ({ app }) => {
      const missing = await app.inject({ method: 'GET', url: '/api/coordination/deliveries', headers: auth('tok-human') });
      expect(missing.statusCode).toBe(400);
      const unknown = await app.inject({
        method: 'GET',
        url: '/api/coordination/deliveries?state=not-a-state',
        headers: auth('tok-human'),
      });
      expect(unknown.statusCode).toBe(400);
      const tooMany = await app.inject({
        method: 'GET',
        url: '/api/coordination/deliveries?state=created&limit=101',
        headers: auth('tok-human'),
      });
      expect(tooMany.statusCode).toBe(400);
    });
  });

  it('refuses a non-human caller with no delivery fields', async () => {
    await withApp(async ({ app }) => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/coordination/deliveries?state=created',
        headers: auth('tok-dev'),
      });
      expect(res.statusCode).toBe(403);
      expect(Object.keys(res.json())).toEqual(['error']);
      expect(Object.keys(res.json().error).sort()).toEqual(['code', 'message']);
    });
  });

  it('returns the accepted fields, the generation and an age, and no prompt or session data', async () => {
    await withApp(async ({ app, db }) => {
      const messageId = insertMessage(db, 'boss', 'hello');
      const row = insertDelivery(db, 'r1:ses_a', 'created', {
        messageId,
        correlationKey: correlationKey('ses_a', 'Boss: hello'),
      });

      const res = await app.inject({
        method: 'GET',
        url: '/api/coordination/deliveries?state=created',
        headers: auth('tok-human'),
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.nextAfter).toBeNull();
      expect(body.deliveries).toHaveLength(1);
      const item = body.deliveries[0];
      expect(Object.keys(item).sort()).toEqual(
        [
          'ageMs',
          'attemptGeneration',
          'attempts',
          'channel',
          'correlationConfidence',
          'correlationState',
          'createdAt',
          'id',
          'lastError',
          'needsAttention',
          'project',
          'recipient',
          'transportConfidence',
          'transportState',
        ].sort(),
      );
      expect(item.id).toBe(row.id);
      expect(item.attemptGeneration).toBe(row.attemptGeneration);
      expect(item.needsAttention).toBeNull();
      expect(typeof item.ageMs).toBe('number');
      expect(res.body).not.toContain('Boss: hello');
      expect(res.body).not.toContain('ses_a');
    });
  });

  it('flags a missing message and a key mismatch on created rows', async () => {
    await withApp(async ({ app, db }) => {
      insertDelivery(db, 'miss:ses_a', 'created', { messageId: null });
      const messageId = insertMessage(db, 'boss', 'hello');
      insertDelivery(db, 'wrong:ses_a', 'created', {
        messageId,
        correlationKey: correlationKey('ses_a', 'Boss: something else'),
      });

      const res = await app.inject({
        method: 'GET',
        url: '/api/coordination/deliveries?state=created',
        headers: auth('tok-human'),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().deliveries.map((d: { needsAttention: string | null }) => d.needsAttention)).toEqual([
        'missing_message',
        'key_mismatch',
      ]);
    });
  });

  it('paginates by ascending id and reports nextAfter only on a full page', async () => {
    await withApp(async ({ app, db }) => {
      const ids = [1, 2, 3].map((index) => insertDelivery(db, `p${index}:ses_a`, 'created').id);

      const first = await app.inject({
        method: 'GET',
        url: '/api/coordination/deliveries?state=created&limit=2',
        headers: auth('tok-human'),
      });
      expect(first.statusCode).toBe(200);
      expect(first.json().deliveries.map((d: { id: number }) => d.id)).toEqual([ids[0], ids[1]]);
      expect(first.json().nextAfter).toBe(ids[1]);

      const second = await app.inject({
        method: 'GET',
        url: `/api/coordination/deliveries?state=created&limit=2&after=${first.json().nextAfter}`,
        headers: auth('tok-human'),
      });
      expect(second.json().deliveries.map((d: { id: number }) => d.id)).toEqual([ids[2]]);
      expect(second.json().nextAfter).toBeNull();
    });
  });

  it('filters by state', async () => {
    await withApp(async ({ app, db }) => {
      insertDelivery(db, 'c:ses_a', 'created');
      insertDelivery(db, 'a:ses_a', 'accepted');

      const created = await app.inject({
        method: 'GET',
        url: '/api/coordination/deliveries?state=created',
        headers: auth('tok-human'),
      });
      const accepted = await app.inject({
        method: 'GET',
        url: '/api/coordination/deliveries?state=accepted',
        headers: auth('tok-human'),
      });
      expect(created.json().deliveries).toHaveLength(1);
      expect(accepted.json().deliveries).toHaveLength(1);
      expect(accepted.json().deliveries[0].transportState).toBe('accepted');
    });
  });
});
