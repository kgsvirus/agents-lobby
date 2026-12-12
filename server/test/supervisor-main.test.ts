// Supervisor end to end: spawn it, wait for readiness, kill the server child,
// and prove it comes back on its own. This is 0.2's "a killed process returns".
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(what: string, timeoutMs: number, probe: () => T | null): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = probe();
    if (value !== null) return value;
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe('supervisor main', () => {
  let supervisor: ChildProcess | null = null;
  let childPid: number | null = null;

  afterEach(() => {
    if (childPid !== null) {
      try {
        process.kill(childPid);
      } catch {
        // already gone
      }
    }
    supervisor?.kill();
    supervisor = null;
    childPid = null;
  });

  it(
    'restarts a killed child and becomes ready again',
    async () => {
      const port = 3800 + (process.pid % 100);
      const db = join(mkdtempSync(join(tmpdir(), 'lobby-supervisor-test-')), 's.db');
      const output: string[] = [];
      supervisor = spawn(
        process.execPath,
        ['--import', 'tsx', 'server/src/supervisor/main.ts'],
        {
          cwd: repoRoot,
          env: { ...process.env, LOBBY_PORT: String(port), LOBBY_DB_PATH: db },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      supervisor.stdout?.on('data', (chunk: Buffer) => output.push(chunk.toString()));
      supervisor.stderr?.on('data', (chunk: Buffer) => output.push(chunk.toString()));

      const pids = () =>
        [...output.join('').matchAll(/started child pid (\d+)/g)].map((m) => Number(m[1]));
      const ready = async () => {
        try {
          const res = await fetch(`http://127.0.0.1:${port}/api/ready`, {
            signal: AbortSignal.timeout(1_000),
          });
          return res.ok ? true : null;
        } catch {
          return null;
        }
      };

      const firstPid = await waitFor('the first child', 30_000, () => pids()[0] ?? null);
      childPid = firstPid;
      await waitFor('readiness', 20_000, ready);

      process.kill(firstPid);
      const secondPid = await waitFor(
        'the restarted child',
        30_000,
        () => pids().find((pid) => pid !== firstPid) ?? null,
      );
      childPid = secondPid;
      await waitFor('readiness after restart', 20_000, ready);

      expect(secondPid).not.toBe(firstPid);
      expect(output.join('')).toMatch(/restarting in \d+ ms/);

      // The replacement must outlive the old kill-grace window (5 s): a timer
      // armed for the previous child must never SIGKILL this one.
      await sleep(6_000);
      expect(pids()).toEqual([firstPid, secondPid]);
      expect(() => process.kill(secondPid, 0)).not.toThrow();
    },
    60_000,
  );
});

describe('supervisor stale-timer regression', () => {
  it(
    'never kills a replacement with the previous child\'s force timer',
    async () => {
      // A child that was healthy stops answering after 15 s, so the supervisor
      // reaches 2/2 ITSELF and arms the force timer. With the pre-fix callback
      // (which dereferenced the mutable child) that timer SIGKILLs the
      // replacement ~5 s later and a third child appears.
      const port = 3900 + (process.pid % 100);
      const db = join(mkdtempSync(join(tmpdir(), 'lobby-stale-timer-')), 's.db');
      const output: string[] = [];
      const fixture = fileURLToPath(new URL('./fixtures/slow-readiness.cjs', import.meta.url));
      const supervisor = spawn(
        process.execPath,
        ['--import', 'tsx', 'server/src/supervisor/main.ts'],
        {
          cwd: repoRoot,
          env: {
            ...process.env,
            NODE_OPTIONS: `--require ${JSON.stringify(fixture)}`,
            SUP_TEST_DELAY_MS: '6000',
            SUP_TEST_DELAY_AFTER_MS: '15000',
            LOBBY_PORT: String(port),
            LOBBY_DB_PATH: db,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      supervisor.stdout?.on('data', (chunk: Buffer) => output.push(chunk.toString()));
      supervisor.stderr?.on('data', (chunk: Buffer) => output.push(chunk.toString()));

      const pids = () =>
        [...output.join('').matchAll(/started child pid (\d+)/g)].map((m) => Number(m[1]));
      const text = () => output.join('');

      try {
        const first = await waitFor('the first child', 30_000, () => pids()[0] ?? null);
        await waitFor('a natural 2/2 readiness failure', 60_000, () =>
          /readiness failed \(2\/2\)/.test(text()) ? true : null,
        );
        const second = await waitFor(
          'the replacement child',
          30_000,
          () => pids().find((pid) => pid !== first) ?? null,
        );
        // The old force timer fires ~5 s after the SIGTERM; observe past it.
        await sleep(7_000);
        expect(pids()).toEqual([first, second]);
        expect(() => process.kill(second, 0)).not.toThrow();
      } finally {
        for (const pid of pids()) {
          try {
            process.kill(pid);
          } catch {
            // already gone
          }
        }
        supervisor.kill();
      }
    },
    120_000,
  );
});
