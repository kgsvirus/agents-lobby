// @vitest-environment jsdom
// useTaskEvents - one version bump per 100 ms burst of task.* frames, so a
// board action's several events cause one refetch instead of one per frame.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useTaskEvents } from '../src/hooks/useTaskEvents';
import { FakeEventSource } from './fake-event-source';

beforeEach(() => {
  FakeEventSource.instances.length = 0;
  vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const last = (): FakeEventSource =>
  FakeEventSource.instances[FakeEventSource.instances.length - 1];

describe('useTaskEvents', () => {
  it('increments once for a burst of task events', () => {
    const { result } = renderHook(() => useTaskEvents(true));
    const es = last();

    act(() => {
      es.emit('task.created', '{}');
      es.emit('task.moved', '{}');
    });
    act(() => vi.advanceTimersByTime(100));

    expect(result.current).toBe(1);
  });

  it('increments again for a later event', () => {
    const { result } = renderHook(() => useTaskEvents(true));
    const es = last();

    act(() => es.emit('task.created', '{}'));
    act(() => vi.advanceTimersByTime(100));
    act(() => es.emit('task.updated', '{}'));
    act(() => vi.advanceTimersByTime(100));

    expect(result.current).toBe(2);
  });

  it('subscribes only while active', () => {
    const { rerender } = renderHook(({ active }) => useTaskEvents(active), {
      initialProps: { active: false },
    });
    expect(FakeEventSource.instances).toHaveLength(0);

    rerender({ active: true });
    expect(FakeEventSource.instances).toHaveLength(1);

    rerender({ active: false });
    expect(last().closed).toBe(true);
  });

  it('closes the stream on unmount', () => {
    const { unmount } = renderHook(() => useTaskEvents(true));
    const es = last();

    unmount();

    expect(es.closed).toBe(true);
  });

  it('drops the pending bump when deactivated before the window ends', () => {
    const { result, rerender } = renderHook(({ active }) => useTaskEvents(active), {
      initialProps: { active: true },
    });

    act(() => last().emit('task.created', '{}'));
    rerender({ active: false });
    act(() => vi.advanceTimersByTime(100));

    expect(result.current).toBe(0);
  });
});
