// Task domain client: list query shape and the task.* event subscription.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchTaskCounts, fetchTaskMeta, fetchTasks, subscribeTaskEvents } from '../src/lib/tasks';
import { FakeEventSource } from './fake-event-source';

const jsonResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

afterEach(() => vi.unstubAllGlobals());

describe('fetchTasks', () => {
  it('builds the list query from project and phase', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, []));
    vi.stubGlobal('fetch', fetchMock);
    await fetchTasks({ project: 'TaskFlow', phase: 3 });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/tasks?project=TaskFlow&phase=3');
  });

  it('returns the list payload unchanged', async () => {
    const item = {
      id: 7,
      project: 'TaskFlow',
      phase: 0,
      title: 'Spec the board',
      description: null,
      assignee: null,
      status: 'To do',
      tag: null,
      created_at: '2026-12-07T10:00:00.000Z',
      updated_at: '2026-12-07T10:00:00.000Z',
      blocked_by: [],
    };
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [item])));
    await expect(fetchTasks({ project: 'TaskFlow', phase: 0 })).resolves.toEqual([item]);
  });
});

describe('fetchTaskMeta / fetchTaskCounts', () => {
  it('reads the fixed paths', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {}));
    vi.stubGlobal('fetch', fetchMock);
    await fetchTaskMeta();
    await fetchTaskCounts();
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      '/api/tasks/meta',
      '/api/tasks/counts',
    ]);
  });
});

describe('subscribeTaskEvents', () => {
  it('subscribes to all six task event types and closes cleanly', () => {
    const fake = new FakeEventSource();
    vi.stubGlobal('EventSource', vi.fn(() => fake));
    const onEvent = vi.fn();

    const es = subscribeTaskEvents(onEvent);
    expect(es).toBeInstanceOf(FakeEventSource);
    expect(es.url).toBe('/api/events');

    for (const type of [
      'task.created',
      'task.moved',
      'task.updated',
      'task.dependency_added',
      'task.dependency_removed',
      'task.commented',
    ]) {
      fake.emit(type, '{}');
    }
    expect(onEvent).toHaveBeenCalledTimes(6);

    es.close();
    expect(fake.closed).toBe(true);
  });
});
