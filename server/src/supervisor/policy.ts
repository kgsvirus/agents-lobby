// Supervisor policy - the decisions, separated from the process plumbing so
// they can be tested without spawning a server.

/** Consecutive failed readiness probes before the child is restarted. */
export const READINESS_FAILURE_LIMIT = 2;

/**
 * Abort after this long when probing /api/ready. 5 s matches the SQLite busy
 * timeout, because /api/ready is a synchronous read that can wait the full
 * timeout behind a writer; a 2 s probe killed healthy servers whenever a read
 * queued.
 *
 * Boundary, not a guarantee: a read that consumes the whole 5 s busy timeout
 * still loses that probe, and two consecutive losses terminate the child. This
 * value removes the observed false restarts from short contention; it does not
 * make the probe immune to a busy database.
 */
export const PROBE_TIMEOUT_MS = 5_000;

/** Delay before each restart attempt, capped at 30 s. */
const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000] as const;

export function backoffMs(attempt: number): number {
  const index = Math.min(Math.max(attempt, 0), BACKOFF_MS.length - 1);
  return BACKOFF_MS[index]!;
}

/** True when the readiness failure streak justifies killing the child. */
export function readinessFailed(failures: number): boolean {
  return failures >= READINESS_FAILURE_LIMIT;
}

/**
 * A freshly spawned child gets this long to bind before probes count. Two probes
 * 10 s apart can both land inside a slow `tsx` boot under load; without a grace
 * that is a false "unhealthy" verdict. After the grace the 2-failure rule is
 * unchanged.
 */
export const STARTUP_GRACE_MS = 20_000;

export function inStartupGrace(uptimeMs: number): boolean {
  return uptimeMs < STARTUP_GRACE_MS;
}

/** A force-kill may only target the exact child its timer was armed for. */
export function isSameChild(live: unknown, armed: unknown): boolean {
  return live === armed;
}

/** Reset the restart backoff after this much continuous health. */
export const HEALTHY_RESET_MS = 60_000;

export function shouldResetBackoff(healthyForMs: number): boolean {
  return healthyForMs >= HEALTHY_RESET_MS;
}

/** A child that dies this fast did not become healthy (lock refusal, bad
 *  config, port in use): restarting forever would spin unattended. */
export const SHORT_EXIT_MS = 10_000;

/** Give up after this many consecutive short-lived exits. */
export const SHORT_EXIT_LIMIT = 5;

export function isShortExit(uptimeMs: number): boolean {
  return uptimeMs < SHORT_EXIT_MS;
}

export function shouldGiveUp(consecutiveShortExits: number): boolean {
  return consecutiveShortExits >= SHORT_EXIT_LIMIT;
}
