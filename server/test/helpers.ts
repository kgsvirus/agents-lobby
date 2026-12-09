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

