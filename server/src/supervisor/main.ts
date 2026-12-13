// Lobby process supervisor.
//
// The 2026-12-09 outage: the server stayed alive with a dead SQLite handle and
// every request failed until a human restarted it. A supervisor plus the
// /api/ready probe turns that into a restart.
//
// Behaviour:
// - spawn the server as a child of this process (so a crash is visible);
// - probe /api/ready every 10 s; two consecutive failures kill the child;
// - restart with backoff 1s, 2s, 5s, 10s, 30s; reset after 60 s healthy;
// - forward SIGINT/SIGTERM and stop the child.
//
// Run with `npm run supervise`. It is not installed as an OS service by this
// file; see README "Running" for the scheduled-task command.
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  backoffMs,
  inStartupGrace,
  isSameChild,
  isShortExit,
  PROBE_TIMEOUT_MS,
  readinessFailed,
  READINESS_FAILURE_LIMIT,
  shouldGiveUp,
  shouldResetBackoff,
} from './policy.js';

const HOST = process.env.LOBBY_HOST ?? '127.0.0.1';
const PORT_TEXT = process.env.LOBBY_PORT ?? '3005';
const PORT = Number(PORT_TEXT);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65_535) {
  process.stderr.write(
    `${new Date().toISOString()} [supervisor] invalid LOBBY_PORT ${JSON.stringify(PORT_TEXT)}; expected 1-65535\n`,
  );
  process.exit(1);
}
// shortcut: the probe grid must stay longer than PROBE_TIMEOUT_MS, or two ticks
// can overlap and a failure can leak onto a child started after the reset.
const PROBE_MS = 10_000;
// shortcut: keep KILL_GRACE_MS below PROBE_MS; a later stopChild() would clear
// a pending force timer before it fires and a hung child would never be killed.
const KILL_GRACE_MS = 5_000;
const READY_URL = `http://${HOST}:${PORT}/api/ready`;
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

function log(message: string): void {
  process.stdout.write(`${new Date().toISOString()} [supervisor] ${message}\n`);
}

let child: ChildProcess | null = null;
let childStartedAt = 0;
let stopping = false;
let restarts = 0;
let failures = 0;
let shortExits = 0;
let healthySince = 0;
let probeTimer: NodeJS.Timeout | null = null;
let forceTimer: NodeJS.Timeout | null = null;

function start(): void {
  if (stopping) return;
  // Same command as `npm start`, run by the same Node binary.
  child = spawn(process.execPath, ['--import', 'tsx', 'server/src/server.ts'], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: process.env,
  });
  childStartedAt = Date.now();
  failures = 0;
  log(`started child pid ${child.pid ?? 'unknown'}`);
  child.on('exit', (code, signal) => {
    log(`child exited code=${code ?? 'null'} signal=${signal ?? 'null'}`);
    if (forceTimer !== null) {
      clearTimeout(forceTimer);
      forceTimer = null;
    }
    child = null;
    if (stopping) return;
    if (isShortExit(Date.now() - childStartedAt)) {
      shortExits += 1;
      if (shouldGiveUp(shortExits)) {
        log(`gave up after ${shortExits} short-lived exits; check the log above`);
        process.exit(1);
      }
    } else {
      shortExits = 0;
    }
    const delay = backoffMs(restarts);
    restarts += 1;
    log(`restarting in ${delay} ms (attempt ${restarts})`);
    setTimeout(start, delay);
  });
}

function stopChild(): void {
  const current = child;
  if (current === null) return;
  current.kill('SIGTERM');
  if (forceTimer !== null) clearTimeout(forceTimer);
  forceTimer = setTimeout(() => {
    forceTimer = null;
    // Only the child this timer was armed for may be killed. A replacement
    // spawned after an exit must never be touched by the old timer.
    if (
      isSameChild(child, current) &&
      current.exitCode === null &&
      current.signalCode === null
    ) {
      current.kill('SIGKILL');
    }
  }, KILL_GRACE_MS);
  forceTimer.unref();
}

interface ProbeResult {
  ok: boolean;
  ms: number;
  error: string | null;
}

async function probe(): Promise<ProbeResult> {
  const started = performance.now();
  try {
    const response = await fetch(READY_URL, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    const ms = Math.round(performance.now() - started);
    return { ok: response.ok, ms, error: response.ok ? null : `status ${response.status}` };
  } catch (err) {
    const ms = Math.round(performance.now() - started);
    // The ms and the error name separate a timeout (TimeoutError at ~PROBE_TIMEOUT_MS)
    // from a refused connection (fast ECONNREFUSED); OPS-06 needs that difference.
    return { ok: false, ms, error: err instanceof Error ? err.name : 'probe error' };
  }
}

async function tick(): Promise<void> {
  if (child === null) return;
  // A child that has not had time to bind is not evidence of an unhealthy
  // child: probing it from birth turns a slow boot into a restart loop.
  if (inStartupGrace(Date.now() - childStartedAt)) return;
  const result = await probe();
  if (result.ok) {
    failures = 0;
    if (healthySince === 0) healthySince = Date.now();
    if (shouldResetBackoff(Date.now() - healthySince)) restarts = 0;
    return;
  }
  healthySince = 0;
  failures += 1;
  log(`readiness failed (${failures}/${READINESS_FAILURE_LIMIT}) after ${result.ms}ms (${result.error ?? 'not ok'})`);
  if (readinessFailed(failures)) {
    failures = 0;
    log('restarting the child after failed readiness');
    stopChild();
  }
}

function shutdown(signal: NodeJS.Signals): void {
  if (stopping) return;
  stopping = true;
  log(`received ${signal}, stopping`);
  if (probeTimer !== null) clearInterval(probeTimer);
  stopChild();
  setTimeout(() => process.exit(0), KILL_GRACE_MS + 500).unref();
}

log(`watching ${READY_URL}`);
start();
probeTimer = setInterval(() => {
  void tick();
}, PROBE_MS);
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
