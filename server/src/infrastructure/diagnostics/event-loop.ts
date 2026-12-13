// Event-loop lag diagnostic (OPS-06).
//
// Readiness stalls of 6+ seconds were observed while /api/health - a route that
// never touches the database - also stalled, which means the main thread stopped
// serving. This monitor records how long the loop is late so the next stall has
// a server-side witness instead of an inference.
//
// Cheap by design: monitorEventLoopDelay is a libuv timer histogram (no sampling
// thread, no per-request work). One line is written per interval, and only when
// the interval exceeded the threshold - a quiet server stays quiet. Nothing is
// stored in the database and no request data is touched.
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

type Histogram = ReturnType<typeof monitorEventLoopDelay>;

export interface LagLogger {
  warn: (message: string) => void;
}

export interface EventLoopMonitorOptions {
  /** Milliseconds between two readings. */
  intervalMs?: number;
  /** Report only when the interval maximum is at least this many ms. */
  thresholdMs?: number;
}

/** One reading, in milliseconds, rounded for the log line. */
export interface LagReading {
  p50: number;
  p99: number;
  max: number;
}

const NANOS_PER_MS = 1_000_000;

function ms(value: number): number {
  return Math.round(value / NANOS_PER_MS);
}

/** A reading for the interval, or null when the histogram holds no samples. */
export function readLag(histogram: Histogram): LagReading | null {
  if (histogram.count === 0) return null;
  return {
    p50: ms(histogram.percentile(50)),
    p99: ms(histogram.percentile(99)),
    max: ms(histogram.max),
  };
}

/** The log line for a reading that crossed the threshold; null when it did not.
 *  `elapsedMs` is the interval's real duration, so a max far below it can be
 *  attributed to a single block rather than a throttled timer. */
export function lagLine(reading: LagReading, thresholdMs: number, elapsedMs: number): string | null {
  if (reading.max < thresholdMs) return null;
  return `[diagnostics] event loop lag max=${reading.max}ms p99=${reading.p99}ms p50=${reading.p50}ms interval=${elapsedMs}ms`;
}

/**
 * Start the monitor. Returns a stop function; stopping twice is safe. The timer
 * is unref'd so it never holds the process open.
 */
export function startEventLoopMonitor(log: LagLogger, options: EventLoopMonitorOptions = {}): () => void {
  const intervalMs = options.intervalMs ?? 60_000;
  const thresholdMs = options.thresholdMs ?? 500;
  const histogram = monitorEventLoopDelay({ resolution: 10 });
  histogram.enable();
  let lastTick = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    const elapsedMs = Math.round(now - lastTick);
    lastTick = now;
    const reading = readLag(histogram);
    histogram.reset();
    if (reading === null) return;
    const line = lagLine(reading, thresholdMs, elapsedMs);
    if (line !== null) log.warn(line);
  }, intervalMs);
  timer.unref();
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    histogram.disable();
  };
}
