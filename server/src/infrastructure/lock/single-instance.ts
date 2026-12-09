// Single-instance lock, keyed by the database path. Two lobby processes on one
// database double-capture OpenCode events; the README rule is now enforced.
//
// The lock is a pid file created with O_EXCL. A lock left behind by a crash is
// taken over when its pid is no longer alive.
import { closeSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';

export class AlreadyRunningError extends Error {
  readonly code = 'already_running';

  constructor(message: string) {
    super(message);
    this.name = 'AlreadyRunningError';
  }
}

export interface LockHandle {
  /** Idempotent; never removes a lock owned by another pid. */
  release(): void;
}

interface LockFile {
  readonly pid: number;
  readonly startedAt: string;
  readonly db: string;
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but belongs to another user.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readLock(file: string): LockFile | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null) return null;
    const value = parsed as Record<string, unknown>;
    if (typeof value.pid !== 'number') return null;
    return {
      pid: value.pid,
      startedAt: typeof value.startedAt === 'string' ? value.startedAt : '',
      db: typeof value.db === 'string' ? value.db : '',
    };
  } catch {
    return null;
  }
}

/**
 * Acquire the lock for `dbPath`. Throws AlreadyRunningError when a live
 * process owns it. The lock file is `${dbPath}.lock`.
 */
export function acquireSingleInstanceLock(dbPath: string): LockHandle {
  const file = `${dbPath}.lock`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(file, 'wx');
      const body: LockFile = { pid: process.pid, startedAt: new Date().toISOString(), db: dbPath };
      try {
        writeSync(fd, JSON.stringify(body));
      } finally {
        closeSync(fd);
      }
      return makeHandle(file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const owner = readLock(file);
      if (owner !== null && pidAlive(owner.pid)) {
        if (process.env.LOBBY_LOCK_FORCE === '1') {
          console.warn(
            `[lock] LOBBY_LOCK_FORCE=1: taking over the lock held by live pid ${owner.pid}; two servers on one database corrupt chat capture`,
          );
        } else {
          throw new AlreadyRunningError(
            `another lobby instance is already running (pid ${owner.pid}) on ${dbPath}; refused to start (set LOBBY_LOCK_FORCE=1 only if that pid is not a lobby)`,
          );
        }
      }
      // Stale or malformed: take it over once.
      try {
        unlinkSync(file);
      } catch (unlinkErr) {
        if ((unlinkErr as NodeJS.ErrnoException).code !== 'ENOENT') throw unlinkErr;
      }
    }
  }
  throw new AlreadyRunningError(`could not acquire the lobby lock for ${dbPath}`);
}

function makeHandle(file: string): LockHandle {
  let released = false;
  return {
    release(): void {
      if (released) return;
      released = true;
      const owner = readLock(file);
      if (owner !== null && owner.pid !== process.pid) return; // not ours
      try {
        unlinkSync(file);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    },
  };
}
