// Supervisor policy.
import { describe, expect, it } from 'vitest';
import {
  backoffMs,
  HEALTHY_RESET_MS,
  inStartupGrace,
  isSameChild,
  isShortExit,
  PROBE_TIMEOUT_MS,
  readinessFailed,
  READINESS_FAILURE_LIMIT,
  shouldGiveUp,
  shouldResetBackoff,
  SHORT_EXIT_LIMIT,
  STARTUP_GRACE_MS,
} from '../src/supervisor/policy.js';

describe('supervisor policy', () => {
  it('keeps the readiness probe timeout at 5 s', () => {
    // A 2 s probe aborted healthy servers whenever /api/ready waited on a
    // writer; the probe timeout must stay above that. See policy.ts for the
    // boundary this value does not remove.
    expect(PROBE_TIMEOUT_MS).toBe(5_000);
  });

  it('restarts only after the configured readiness failure streak', () => {
    expect(readinessFailed(0)).toBe(false);
    for (let n = 1; n < READINESS_FAILURE_LIMIT; n += 1) expect(readinessFailed(n)).toBe(false);
    expect(readinessFailed(READINESS_FAILURE_LIMIT)).toBe(true);
    expect(readinessFailed(READINESS_FAILURE_LIMIT + 3)).toBe(true);
  });

  it('backs off from 1 s to a 30 s cap', () => {
    expect(backoffMs(0)).toBe(1_000);
    expect(backoffMs(1)).toBe(2_000);
    expect(backoffMs(2)).toBe(5_000);
    expect(backoffMs(3)).toBe(10_000);
    expect(backoffMs(4)).toBe(30_000);
    expect(backoffMs(50)).toBe(30_000);
    expect(backoffMs(-1)).toBe(1_000);
  });

  it('resets the backoff only after sustained health', () => {
    expect(shouldResetBackoff(HEALTHY_RESET_MS - 1)).toBe(false);
    expect(shouldResetBackoff(HEALTHY_RESET_MS)).toBe(true);
  });

  it('gives up after repeated short-lived exits instead of spinning forever', () => {
    expect(isShortExit(9_999)).toBe(true);
    expect(isShortExit(10_000)).toBe(false);
    for (let n = 0; n < SHORT_EXIT_LIMIT; n += 1) expect(shouldGiveUp(n)).toBe(false);
    expect(shouldGiveUp(SHORT_EXIT_LIMIT)).toBe(true);
  });
});

describe('supervisor startup and process identity', () => {
  it('gives a freshly spawned child a grace before probes count', () => {
    expect(STARTUP_GRACE_MS).toBe(20_000);
    expect(inStartupGrace(0)).toBe(true);
    expect(inStartupGrace(STARTUP_GRACE_MS - 1)).toBe(true);
    expect(inStartupGrace(STARTUP_GRACE_MS)).toBe(false);
    expect(inStartupGrace(STARTUP_GRACE_MS + 30_000)).toBe(false);
  });

  it('force-kills only the child its timer was armed for', () => {
    const first = { pid: 1 };
    const second = { pid: 2 };
    expect(isSameChild(first, first)).toBe(true);
    expect(isSameChild(second, first)).toBe(false);
    expect(isSameChild(null, first)).toBe(false);
    expect(isSameChild(undefined, first)).toBe(false);
  });
});
