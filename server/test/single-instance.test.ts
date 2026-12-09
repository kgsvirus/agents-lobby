// Single-instance lock.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { acquireSingleInstanceLock, AlreadyRunningError } from '../src/infrastructure/lock/single-instance.js';

function tempDb(): string {
  return join(mkdtempSync(join(tmpdir(), 'lobby-lock-')), 'dev.db');
}

function deadPid(): number {
  // A child that has already exited: its pid is not alive afterwards.
  const child = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
  expect(child.error).toBeUndefined();
  return child.pid ?? 4_194_304;
}

describe('single-instance lock', () => {
  it('creates a lock owned by this process', () => {
    const db = tempDb();
    const lock = acquireSingleInstanceLock(db);
    try {
      const body = JSON.parse(readFileSync(`${db}.lock`, 'utf8')) as { pid: number; db: string };
      expect(body.pid).toBe(process.pid);
      expect(body.db).toBe(db);
    } finally {
      lock.release();
    }
    expect(() => readFileSync(`${db}.lock`, 'utf8')).toThrow();
  });

  it('refuses a second live instance', () => {
    const db = tempDb();
    const lock = acquireSingleInstanceLock(db);
    try {
      expect(() => acquireSingleInstanceLock(db)).toThrow(AlreadyRunningError);
      expect(() => acquireSingleInstanceLock(db)).toThrow(/already running/);
    } finally {
      lock.release();
    }
  });

  it('takes over a stale lock whose pid is dead', () => {
    const db = tempDb();
    writeFileSync(`${db}.lock`, JSON.stringify({ pid: deadPid(), startedAt: '', db }));
    const lock = acquireSingleInstanceLock(db);
    try {
      const body = JSON.parse(readFileSync(`${db}.lock`, 'utf8')) as { pid: number };
      expect(body.pid).toBe(process.pid);
    } finally {
      lock.release();
    }
  });

  it('takes over a malformed lock file', () => {
    const db = tempDb();
    writeFileSync(`${db}.lock`, 'not json');
    const lock = acquireSingleInstanceLock(db);
    lock.release();
    expect(() => readFileSync(`${db}.lock`, 'utf8')).toThrow();
  });

  it('release is idempotent and never deletes another owner\'s lock', () => {
    const db = tempDb();
    const lock = acquireSingleInstanceLock(db);
    writeFileSync(`${db}.lock`, JSON.stringify({ pid: 999_999, startedAt: '', db }));
    lock.release(); // must not remove it
    expect(JSON.parse(readFileSync(`${db}.lock`, 'utf8'))).toMatchObject({ pid: 999_999 });
    lock.release(); // idempotent
  });

  it('takes over a live lock only with the documented force flag', () => {
    const db = tempDb();
    const first = acquireSingleInstanceLock(db);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      process.env.LOBBY_LOCK_FORCE = '1';
      const forced = acquireSingleInstanceLock(db);
      forced.release();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('LOBBY_LOCK_FORCE');
    } finally {
      delete process.env.LOBBY_LOCK_FORCE;
      warn.mockRestore();
      first.release();
    }
  });
});
