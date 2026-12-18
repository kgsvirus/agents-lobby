// @vitest-environment jsdom
// Backlog panel inside the Projects module: ordered items, caller-gated
// controls (plan for writes, human/boss for Done and Reopen), create, reorder.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ProjectDetail } from '../src/components/ProjectDetail';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const jsonResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

interface Item {
  id: number;
  project: string;
  number: number;
  position: number;
  title: string;
  description: string | null;
  acceptance_criteria: string | null;
  type: string;
  estimate: number | null;
  status: string;
  done_override_actor: string | null;
  done_override_reason: string | null;
  done_override_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  dropped_at: string | null;
  linked_tasks: number;
  linked_tasks_done: number;
  sprint: { id: number; number: number; name: string; status: string } | null;
}

const item = (over: Partial<Item>): Item => ({
  id: 1,
  project: 'TaskFlow',
  number: 1,
  position: 1,
  title: 'First',
  description: null,
  acceptance_criteria: 'green',
  type: 'feature',
  estimate: null,
  status: 'open',
  done_override_actor: null,
  done_override_reason: null,
  done_override_at: null,
  created_by: 'human',
  created_at: '2026-12-10T00:00:00.000Z',
  updated_at: '2026-12-10T00:00:00.000Z',
  dropped_at: null,
  linked_tasks: 0,
  linked_tasks_done: 0,
  sprint: null,
  ...over,
});

const ITEMS = [
  item({ id: 1, number: 1, position: 1, title: 'First' }),
  item({ id: 2, number: 2, position: 2, title: 'Second', status: 'ready' }),
  item({ id: 3, number: 3, position: 3, title: 'Third', status: 'done' }),
];

function stubFetch(
  overrides: (url: string, init?: RequestInit) => Response | null = () => null,
  callerKind = 'human',
) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const handled = overrides(url, init);
    if (handled !== null) return handled;
    if (url === '/api/tasks?project=TaskFlow') return jsonResponse(200, []);
    if (url.startsWith('/api/backlog?project=TaskFlow')) return jsonResponse(200, ITEMS);
    if (url === '/api/planning/meta') {
      return jsonResponse(200, {
        types: ['feature', 'bug', 'chore', 'research', 'deploy'],
        statuses: ['open', 'ready', 'done', 'dropped'],
        capabilities: [],
        caller_kind: callerKind,
      });
    }
    return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const renderDetail = (capabilities: string[]) =>
  render(
    <ProjectDetail
      project="TaskFlow"
      view="backlog"
      phases={['Planning']}
      statuses={['To do']}
      counts={{ phases: [0], statuses: { 'To do': 0 } }}
      agents={[]}
      lastActivity={{}}
      capabilities={capabilities}
    />,
  );

async function openPanel(capabilities: string[]): Promise<HTMLElement> {
  renderDetail(capabilities);
  const panel = await screen.findByRole('region', { name: 'Backlog' });
  // Every test's stub answers with at least one row.
  const list = await within(panel).findByRole('region', { name: 'Backlog items' });
  await waitFor(() => expect(within(list).getAllByRole('listitem').length).toBeGreaterThan(0));
  return panel;
}

describe('Backlog panel', () => {
  it('opens from the project header and lists items in order with plan controls', async () => {
    stubFetch();
    const panel = await openPanel(['read', 'plan']);

    const rows = within(panel).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('#1 First'),
      expect.stringContaining('#2 Second'),
      expect.stringContaining('#3 Third'),
    ]);
    expect(within(panel).getByLabelText('New backlog item title')).toBeTruthy();
    // A human may complete a ready item and reopen a terminal one.
    expect(within(panel).getByRole('button', { name: 'Complete Second' })).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Reopen Third' })).toBeTruthy();
    expect(within(panel).getByLabelText('Override reason')).toBeTruthy();
  });

  it('hides every write control without the plan capability', async () => {
    stubFetch();
    const panel = await openPanel(['read']);

    expect(within(panel).queryByLabelText('New backlog item title')).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Complete Second' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Drop First' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Reopen Third' })).toBeNull();
  });

  it('hides Done and Reopen from a plan-only agent', async () => {
    stubFetch(undefined, 'agent');
    const panel = await openPanel(['read', 'plan']);

    expect(within(panel).getByRole('button', { name: 'Mark First ready' })).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Drop First' })).toBeTruthy();
    expect(within(panel).queryByRole('button', { name: 'Complete Second' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Reopen Third' })).toBeNull();
    expect(within(panel).queryByLabelText('Override reason')).toBeNull();
  });

  it('sends the human Done override reason', async () => {
    const fetchMock = stubFetch((url, init) => {
      if (url === '/api/backlog/2/done' && init?.method === 'POST') {
        return jsonResponse(200, item({ id: 2, status: 'done' }));
      }
      return null;
    });
    const panel = await openPanel(['read', 'plan']);

    fireEvent.change(within(panel).getByLabelText('Override reason'), {
      target: { value: 'ship it' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Complete Second' }));

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/backlog/2/done' && init?.method === 'POST',
      );
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({ override_reason: 'ship it' });
    });
  });

  it('creates an item and moves one up through after_id', async () => {
    const fetchMock = stubFetch((url, init) => {
      if (url === '/api/backlog' && init?.method === 'POST') {
        return jsonResponse(200, item({ id: 4, number: 4, position: 4, title: 'Fourth' }));
      }
      if (url === '/api/backlog/2/move' && init?.method === 'POST') {
        return jsonResponse(200, ITEMS[1]);
      }
      return null;
    });
    const panel = await openPanel(['read', 'plan']);

    fireEvent.change(within(panel).getByLabelText('New backlog item title'), {
      target: { value: 'Fourth' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Add item' }));
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST' && init?.body);
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({
        project: 'TaskFlow',
        title: 'Fourth',
        type: 'feature',
      });
    });

    fireEvent.click(within(panel).getByRole('button', { name: 'Move Second up' }));
    await waitFor(() => {
      const move = fetchMock.mock.calls.find(([url]) => String(url) === '/api/backlog/2/move');
      expect(JSON.parse(String(move?.[1]?.body))).toEqual({ after_id: null });
    });
  });

  it('pages with a keyset cursor and returns to page 1 on a page-size change', async () => {
    const rows = Array.from({ length: 30 }, (_, index) =>
      item({
        id: index + 1,
        number: index + 1,
        position: index + 1,
        title: `Item ${index + 1}`,
        created_at: new Date(Date.UTC(2026, 11, 10, 0, 0, 0) - index * 60_000).toISOString(),
      }),
    );
    const requested: string[] = [];
    stubFetch((url) => {
      if (!url.startsWith('/api/backlog?project=TaskFlow')) return null;
      requested.push(url);
      const parsed = new URL(url, 'http://lobby');
      const sort = parsed.searchParams.get('sort') ?? 'newest';
      const limit = Number(parsed.searchParams.get('limit') ?? '25');
      const afterId = parsed.searchParams.get('after_id');
      const ordered =
        sort === 'oldest'
          ? [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id)
          : [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
      const start =
        afterId === null ? 0 : ordered.findIndex((row) => row.id === Number(afterId)) + 1;
      return jsonResponse(200, ordered.slice(start, start + limit));
    });

    const panel = await openPanel(['read']);
    const list = within(panel).getByRole('region', { name: 'Backlog items' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(20));
    // Newest first by default, page 1, default size 20.
    expect((within(panel).getByLabelText('Items per page 20') as HTMLInputElement).checked).toBe(
      true,
    );
    expect(within(list).getAllByRole('listitem')[0]?.textContent).toContain('Item 1');
    expect(within(panel).getByText('Page 1')).toBeTruthy();
    expect(
      (within(panel).getByRole('button', { name: 'Previous backlog page' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    fireEvent.click(within(panel).getByRole('button', { name: 'Next backlog page' }));
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(10));
    const nextRequest = requested.at(-1)!;
    const nextUrl = new URL(nextRequest, 'http://lobby');
    expect(nextUrl.searchParams.get('sort')).toBe('newest');
    expect(nextUrl.searchParams.get('limit')).toBe('20');
    // The cursor is the (created_at, id) PAIR of the previous page's last row.
    expect(nextUrl.searchParams.get('after_part')).toBeNull();
    expect(nextUrl.searchParams.get('after_id')).toBe('20');
    expect(nextUrl.searchParams.get('after_created_at')).toBe(rows[19]?.created_at);
    expect(within(panel).getByText('Page 2')).toBeTruthy();
    expect(
      (within(panel).getByRole('button', { name: 'Next backlog page' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    fireEvent.click(within(panel).getByRole('button', { name: 'Previous backlog page' }));
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(20));
    expect(within(panel).getByText('Page 1')).toBeTruthy();

    // A page-size change starts over at page 1 with the bigger window.
    fireEvent.click(within(panel).getByLabelText('Items per page 50'));
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(30));
    const sizeUrl = new URL(requested.at(-1)!, 'http://lobby');
    expect(sizeUrl.searchParams.get('limit')).toBe('50');
    expect(sizeUrl.searchParams.get('after_id')).toBeNull();
    expect(within(panel).getByText('Page 1')).toBeTruthy();
  });

  it('sorts oldest first when chosen', async () => {
    const rows = Array.from({ length: 3 }, (_, index) =>
      item({
        id: index + 1,
        number: index + 1,
        position: index + 1,
        title: `Item ${index + 1}`,
        created_at: new Date(Date.UTC(2026, 11, 10, 0, 0, 0) - index * 60_000).toISOString(),
      }),
    );
    const requested: string[] = [];
    stubFetch((url) => {
      if (!url.startsWith('/api/backlog?project=TaskFlow')) return null;
      requested.push(url);
      const parsed = new URL(url, 'http://lobby');
      const ordered =
        parsed.searchParams.get('sort') === 'oldest'
          ? [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id)
          : [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
      return jsonResponse(200, ordered);
    });

    const panel = await openPanel(['read']);
    const list = within(panel).getByRole('region', { name: 'Backlog items' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(3));
    expect(within(list).getAllByRole('listitem')[0]?.textContent).toContain('Item 1');

    fireEvent.change(within(panel).getByLabelText('Sort backlog items'), {
      target: { value: 'oldest' },
    });
    await waitFor(() =>
      expect(within(list).getAllByRole('listitem')[0]?.textContent).toContain('Item 3'),
    );
    expect(new URL(requested.at(-1)!, 'http://lobby').searchParams.get('sort')).toBe('oldest');
  });

  it('All walks cursor pages past one API page', async () => {
    const rows = Array.from({ length: 105 }, (_, index) =>
      item({
        id: index + 1,
        number: index + 1,
        position: index + 1,
        title: `Item ${index + 1}`,
        created_at: new Date(Date.UTC(2026, 11, 10, 0, 0, 0) - index * 60_000).toISOString(),
      }),
    );
    const requested: string[] = [];
    stubFetch((url) => {
      if (!url.startsWith('/api/backlog?project=TaskFlow')) return null;
      requested.push(url);
      const parsed = new URL(url, 'http://lobby');
      const limit = Number(parsed.searchParams.get('limit') ?? '25');
      const afterId = parsed.searchParams.get('after_id');
      const ordered = [...rows].sort(
        (a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id,
      );
      const start =
        afterId === null ? 0 : ordered.findIndex((row) => row.id === Number(afterId)) + 1;
      return jsonResponse(200, ordered.slice(start, start + limit));
    });

    const panel = await openPanel(['read']);
    fireEvent.click(await within(panel).findByLabelText('Items per page All'));

    const list = within(panel).getByRole('region', { name: 'Backlog items' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(105));
    // Two bounded requests at the API maximum; the tail row is reachable.
    // (The tab-count probe uses sort=oldest and is not part of this view.)
    const backlogRequests = requested.filter(
      (url) => url.includes('limit=100') && url.includes('sort=newest'),
    );
    expect(backlogRequests).toHaveLength(2);
    expect(within(list).getAllByRole('listitem')[104]?.textContent).toContain('Item 105');
    expect(within(panel).queryByText(/^Page /)).toBeNull();
  });

  it('puts the add form in its own container and keeps the list container item-only', async () => {
    stubFetch();
    const panel = await openPanel(['read', 'plan']);
    const add = within(panel).getByRole('region', { name: 'Add backlog item' });
    expect(within(add).getByLabelText('New backlog item title')).toBeTruthy();
    expect(within(add).getByRole('button', { name: 'Add item' })).toBeTruthy();

    const list = within(panel).getByRole('region', { name: 'Backlog items' });
    expect(within(list).queryByLabelText('New backlog item title')).toBeNull();
    expect(within(list).queryByRole('button', { name: 'Add item' })).toBeNull();
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
  });

  it('refetches the current view after an action on a paged list', async () => {
    const rows = Array.from({ length: 3 }, (_, index) =>
      item({
        id: index + 1,
        number: index + 1,
        position: index + 1,
        title: `Item ${index + 1}`,
        created_at: new Date(Date.UTC(2026, 11, 10, 0, 0, 0) - index * 60_000).toISOString(),
      }),
    );
    const requested: string[] = [];
    stubFetch((url, init) => {
      if (url === '/api/backlog/1/ready' && init?.method === 'POST') {
        return jsonResponse(200, { ...rows[0], status: 'ready' });
      }
      if (!url.startsWith('/api/backlog?project=TaskFlow')) return null;
      requested.push(url);
      return jsonResponse(200, [...rows].sort((a, b) => b.id - a.id));
    });

    const panel = await openPanel(['read', 'plan']);
    const firstRead = requested[0]!;
    fireEvent.click(within(panel).getByRole('button', { name: 'Mark Item 1 ready' }));

    await waitFor(() => expect(requested.length).toBeGreaterThan(1));
    // Same sort, same page size, same (absent) cursor as the visible view.
    expect(requested.at(-1)).toBe(firstRead);
  });
});
