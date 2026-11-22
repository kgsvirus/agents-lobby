// Typing-state tracker: the ephemeral per-agent activity map that feeds the
// chat's "is typing" line. No persistence, no history - phase changes only.
import { describe, expect, it, vi } from 'vitest';
import { createTypingTracker } from '../src/modules/chat/application/typing-tracker.js';

describe('typing tracker', () => {
  it('starts an entry on the first phase and publishes it once', () => {
    const t = createTypingTracker();
    const seen: Array<[string, string | null]> = [];
    t.subscribe((name, phase) => seen.push([name, phase]));

    t.note('boss', 'thinking', 1_000);

    expect(t.snapshot()).toEqual([{ name: 'boss', phase: 'thinking' }]);
    expect(seen).toEqual([['boss', 'thinking']]);
  });

  it('stays silent when the same phase is noted again', () => {
    const t = createTypingTracker();
    const listener = vi.fn();
    t.subscribe(listener);

    t.note('ruben', 'working', 1_000);
    t.note('ruben', 'working', 1_500);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith('ruben', 'working');
  });

  it('publishes a phase change', () => {
    const t = createTypingTracker();
    const listener = vi.fn();
    t.subscribe(listener);

    t.note('ruben', 'thinking', 1_000);
    t.note('ruben', 'typing', 1_100);

    expect(listener).toHaveBeenLastCalledWith('ruben', 'typing');
    expect(t.snapshot()).toEqual([{ name: 'ruben', phase: 'typing' }]);
  });

  it('clears on done and publishes the removal', () => {
    const t = createTypingTracker();
    const listener = vi.fn();
    t.subscribe(listener);

    t.note('boss', 'working', 1_000);
    t.note('boss', 'done', 1_100);

    expect(t.snapshot()).toEqual([]);
    expect(listener).toHaveBeenLastCalledWith('boss', null);
  });

  it('ignores done for an entry that is not active', () => {
    const t = createTypingTracker();
    const listener = vi.fn();
    t.subscribe(listener);

    t.note('ghost', 'done', 1_000);

    expect(listener).not.toHaveBeenCalled();
    expect(t.snapshot()).toEqual([]);
  });

  it('keeps a long-running tool visible: the default ttl covers silent runs', () => {
    const t = createTypingTracker();
    t.note('boss', 'working', 0);
    t.sweep(6 * 60_000); // a six-minute build, no events in between
    expect(t.snapshot()).toEqual([{ name: 'boss', phase: 'working' }]);
  });

  it('sweeps entries older than the ttl and keeps fresh ones', () => {
    const t = createTypingTracker({ ttlMs: 90_000 });
    const listener = vi.fn();
    t.subscribe(listener);

    t.note('stale', 'typing', 0);
    t.note('fresh', 'thinking', 80_000);

    t.sweep(100_000);

    expect(t.snapshot()).toEqual([{ name: 'fresh', phase: 'thinking' }]);
    expect(listener).toHaveBeenCalledWith('stale', null);
    expect(listener).not.toHaveBeenCalledWith('fresh', null);
  });

  it('lists several active agents in snapshot order', () => {
    const t = createTypingTracker();

    t.note('boss', 'thinking', 1_000);
    t.note('ruben', 'working', 1_001);

    expect(t.snapshot()).toEqual([
      { name: 'boss', phase: 'thinking' },
      { name: 'ruben', phase: 'working' },
    ]);
  });
});
