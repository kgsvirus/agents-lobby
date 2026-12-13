// @vitest-environment jsdom
// Task domain client: list query shape, bearer auth and the task.* subscription.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchTask,
  fetchTaskCounts,
  fetchTaskMeta,
  fetchTasks,
  subscribeTaskEvents,
} from '../src/lib/tasks';
import { setHumanToken } from '../src/lib/api';
import { FakeEventSource } from './fake-event-source';

const jsonResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

afterEach(() => {
  setHumanToken(null);
  vi.unstubAllGlobals();
});

describe('fetchTasks', () => {
  it('builds the list query from project and phase', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(200, []));
    vi.stubGlobal('fetch', fetchMock);
    await fetchTasks({ project: 'TaskFlow', phase: 3 });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/tasks?project=TaskFlow&phase=3');
  });

  it('omits the phase when it is not given (the whole project)', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(200, []));
    vi.stubGlobal('fetch', fetchMock);
    await fetchTasks({ project: 'TaskFlow' });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/tasks?project=TaskFlow');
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
    vi.stubGlobal('fetch', vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(200, [item])));
    await expect(fetchTasks({ project: 'TaskFlow', phase: 0 })).resolves.toEqual([item]);
  });

  it('sends the human bearer token on every task read', async () => {
    setHumanToken('tok-human');
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(200, {}));
    vi.stubGlobal('fetch', fetchMock);

    await fetchTaskMeta();
    await fetchTaskCounts();
    await fetchTasks({ project: 'TaskFlow', phase: 1 });
    await fetchTask(7);

    expect(fetchMock).toHaveBeenCalledTimes(4);
    for (const [, init] of fetchMock.mock.calls) {
      expect((init as RequestInit | undefined)?.headers).toMatchObject({
        Authorization: 'Bearer tok-human',
      });
    }
  });
});

describe('fetchTaskMeta / fetchTaskCounts', () => {
  it('reads the fixed paths', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(200, {}));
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
  it('subscribes to all eight task event types and closes cleanly', () => {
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
      'task.dependency_changed',
      'task.dependency_removed',
      'task.commented',
      'task.deleted',
    ]) {
      fake.emit(type, '{}');
    }
    expect(onEvent).toHaveBeenCalledTimes(8);

    es.close();
    expect(fake.closed).toBe(true);
  });
});
