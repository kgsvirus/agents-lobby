// Shared test helpers.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { loadConfig, type AppConfig } from '../src/infrastructure/config/index.js';

export function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'lobby-test-'));
}

/** Config for tests: temp db path, no auth file (or an explicit one). */
export const testDbPath = (dir: string): string => join(dir, 'test.db');

export function makeConfig(
  dir: string,
  env: Record<string, string> = {},
  authFile = join(dir, 'absent-auth.json'),
  peerAuthFile = join(dir, 'absent-peer-auth.json'),
): AppConfig {
  return loadConfig({
    env: {
      LOBBY_ROOT: dir,
      ...env,
      LOBBY_DB_PATH: testDbPath(dir),
      LOBBY_OPENCODE_DB_PATH: join(dir, 'absent-opencode.db'),
    },
    authFile,
    peerAuthFile,
  });
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Registers a project folder the way a human would. `token` defaults to the
 *  identity-mode human; shared-token mode must pass its single token. */
const passVerdictCache = new WeakMap<object, Map<string, number>>();

/** Issue (or reuse within one app) a pass verdict for the task's current pair.
 *  T4 requires every approved decision to cite one. */
export async function issuePassVerdict(
  app: FastifyInstance,
  taskId: number,
  token = 'tok-human',
): Promise<number> {
  const detail = await app.inject({
    method: 'GET',
    url: `/api/tasks/${taskId}`,
    headers: { authorization: `Bearer ${token}` },
  });
  if (detail.statusCode !== 200) {
    throw new Error(`issuePassVerdict detail failed: ${detail.statusCode} ${detail.body}`);
  }
  const task = detail.json() as { revision: number; implementation_ref: string | null };
  const key = `${taskId}:${task.revision}:${task.implementation_ref ?? ''}`;
  let cache = passVerdictCache.get(app);
  if (cache === undefined) {
    cache = new Map();
    passVerdictCache.set(app, cache);
  }
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const res = await app.inject({
    method: 'POST',
    url: `/api/tasks/${taskId}/verdicts`,
    headers: { authorization: `Bearer ${token}` },
    payload: {
      decision: 'pass',
      revision: task.revision,
      implementation_ref: task.implementation_ref,
      criteria: [{ criterion: 'tests green', passed: true, evidence: 'ok' }],
      notes: 'pass',
    },
  });
  if (res.statusCode !== 200) {
    throw new Error(`issuePassVerdict failed: ${res.statusCode} ${res.body}`);
  }
  const id = res.json().id as number;
  cache.set(key, id);
  return id;
}

export async function registerProject(
  app: FastifyInstance,
  name: string,
  path: string,
  token = 'tok-human',
): Promise<void> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/projects',
    headers: { authorization: `Bearer ${token}` },
    payload: { name, path },
  });
  if (res.statusCode !== 201) {
    throw new Error(`registerProject failed: ${res.statusCode} ${res.body}`);
  }
}

