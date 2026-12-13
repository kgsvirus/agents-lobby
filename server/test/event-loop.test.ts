// OPS-06 event-loop diagnostic: the reading and the log-line decision. The
// monitor itself is a timer around a libuv histogram; only its pure parts are
// asserted here so the test never depends on wall-clock scheduling.
import { describe, expect, it } from 'vitest';
import { lagLine, readLag } from '../src/infrastructure/diagnostics/event-loop.js';

const histogram = (values: { p50: number; p99: number; max: number; count?: number }) =>
  ({
    count: values.count ?? 10,
    percentile: (p: number) => (p === 50 ? values.p50 : values.p99),
    max: values.max,
  }) as never;

describe('event-loop diagnostic', () => {
  it('reports a reading in milliseconds', () => {
    expect(readLag(histogram({ p50: 1_000_000, p99: 250_000_000, max: 6_400_000_000 }))).toEqual({
      p50: 1,
      p99: 250,
      max: 6400,
    });
  });

  it('has no reading when the histogram holds no samples', () => {
    expect(readLag(histogram({ p50: 0, p99: 0, max: 0, count: 0 }))).toBeNull();
  });

  it('logs nothing when the interval stayed under the threshold', () => {
    expect(lagLine({ p50: 1, p99: 4, max: 499 }, 500, 60_000)).toBeNull();
  });

  it('reports the elapsed interval beside an on-time reading', () => {
    expect(lagLine({ p50: 1, p99: 4, max: 500 }, 500, 60_000)).toBe(
      '[diagnostics] event loop lag max=500ms p99=4ms p50=1ms interval=60000ms',
    );
  });

  it('reports the actual elapsed interval when the timer fired late', () => {
    expect(lagLine({ p50: 1, p99: 19, max: 6_700 }, 500, 66_800)).toBe(
      '[diagnostics] event loop lag max=6700ms p99=19ms p50=1ms interval=66800ms',
    );
  });
});
