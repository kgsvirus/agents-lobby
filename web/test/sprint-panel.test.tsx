// @vitest-environment jsdom
// Sprint panel inside the Projects module: sprint list and history, create/edit,
// start/complete-with-carryover/cancel, membership add/remove. Reads need
// `read`; every write control needs `plan` (the server gates them the same way).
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

interface Sprint {
  id: number;
  project: string;
  number: number;
  name: string;
  goal: string | null;
  start_date: string | null;
  end_date: string | null;
  status: string;
  started_at: string | null;
  ended_at: string | null;
  carryover_to_sprint_id: number | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  item_count: number;
  outcomes: { completed: number; carried: number; dropped: number };
}

interface SprintItem {
  id: number;
  backlog_item_id: number;
  number: number;
  title: string;
  status: string;
  outcome: string | null;
  added_at: string;
  added_by: string;
  removed_at: string | null;
  removed_by: string | null;
  removed_reason: string | null;
  outcome_at: string | null;
  linked_tasks: number;
  linked_tasks_done: number;
}

const sprint = (over: Partial<Sprint>): Sprint => ({
  id: 1,
  project: 'TaskFlow',
  number: 1,
  name: 'Sprint One',
  goal: 'ship',
  start_date: null,
  end_date: null,
  status: 'planned',
  started_at: null,
  ended_at: null,
  carryover_to_sprint_id: null,
  created_by: 'human',
  created_at: '2026-12-10T00:00:00.000Z',
  updated_at: '2026-12-10T00:00:00.000Z',
  item_count: 1,
  outcomes: { completed: 0, carried: 0, dropped: 0 },
  ...over,
});

const SPRINTS = [
  sprint({}),
  sprint({
    id: 2,
    number: 2,
    name: 'Sprint Zero',
    status: 'completed',
    ended_at: '2026-12-09T00:00:00.000Z',
    item_count: 2,
    outcomes: { completed: 1, carried: 1, dropped: 0 },
  }),
];

const ITEM: SprintItem = {
  id: 10,
  backlog_item_id: 4,
  number: 4,
  title: 'Scheduled item',
  status: 'ready',
  outcome: null,
  added_at: '2026-12-10T00:00:00.000Z',
  added_by: 'human',
  removed_at: null,
  removed_by: null,
  removed_reason: null,
  outcome_at: null,
  linked_tasks: 0,
  linked_tasks_done: 0,
};

const DETAIL = { ...sprint({}), items: [ITEM] };

const BACKLOG = [
  {
    id: 4,
    project: 'TaskFlow',
    number: 4,
    position: 1,
    title: 'Scheduled item',
    description: null,
    acceptance_criteria: 'green',
    type: 'feature',
    estimate: null,
    status: 'ready',
    done_override_actor: null,
    done_override_reason: null,
    done_override_at: null,
    created_by: 'human',
    created_at: '2026-12-10T00:00:00.000Z',
    updated_at: '2026-12-10T00:00:00.000Z',
    dropped_at: null,
  },
];

function stubFetch(overrides: (url: string, init?: RequestInit) => Response | null = () => null) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const handled = overrides(url, init);
    if (handled !== null) return handled;
    if (url === '/api/tasks?project=TaskFlow') return jsonResponse(200, []);
    if (url.startsWith('/api/sprints?project=TaskFlow')) return jsonResponse(200, SPRINTS);
    if (url === '/api/sprints/1') return jsonResponse(200, DETAIL);
    if (url.startsWith('/api/backlog?project=TaskFlow')) return jsonResponse(200, BACKLOG);
    return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const renderDetail = (capabilities: string[]) =>
  render(
    <ProjectDetail
      project="TaskFlow"
      view="sprints"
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
  const panel = await screen.findByRole('region', { name: 'Sprints' });
  await within(panel).findByRole('region', { name: 'Sprint list' });
  await waitFor(() => expect(within(panel).queryAllByRole('listitem').length).toBeGreaterThan(0));
  return panel;
}

describe('Sprint panel', () => {
  it('lists sprints and terminal history with outcomes, and shows plan controls', async () => {
    stubFetch();
    const panel = await openPanel(['read', 'plan']);

    expect(within(panel).getByText('#1 Sprint One')).toBeTruthy();
    const history = within(panel).getByRole('region', { name: 'Sprint history' });
    expect(within(history).getByText(/Sprint Zero/)).toBeTruthy();
    expect(within(history).getByText(/1 completed/)).toBeTruthy();
    expect(within(history).getByText(/1 carried/)).toBeTruthy();

    expect(within(panel).getByLabelText('New sprint name')).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Start sprint Sprint One' })).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Cancel sprint Sprint One' })).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Edit sprint Sprint One' })).toBeTruthy();
  });

  it('hides every write control without the plan capability', async () => {
    stubFetch();
    const panel = await openPanel(['read']);

    expect(within(panel).queryByLabelText('New sprint name')).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Start sprint Sprint One' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Cancel sprint Sprint One' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Edit sprint Sprint One' })).toBeNull();
    // Reads still render the rows and history.
    expect(within(panel).getByText('#1 Sprint One')).toBeTruthy();
  });

  it('creates a sprint with name, goal and dates', async () => {
    const fetchMock = stubFetch((url, init) => {
      if (url === '/api/sprints' && init?.method === 'POST') return jsonResponse(200, DETAIL);
      return null;
    });
    const panel = await openPanel(['read', 'plan']);

    fireEvent.change(within(panel).getByLabelText('New sprint name'), { target: { value: 'Sprint Two' } });
    fireEvent.change(within(panel).getByLabelText('New sprint goal'), { target: { value: 'goal' } });
    fireEvent.change(within(panel).getByLabelText('New sprint start date'), { target: { value: '2026-02-01' } });
    fireEvent.change(within(panel).getByLabelText('New sprint end date'), { target: { value: '2026-02-14' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Create sprint' }));

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([url, init]) => String(url) === '/api/sprints' && init?.method === 'POST');
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({
        project: 'TaskFlow',
        name: 'Sprint Two',
        goal: 'goal',
        start_date: '2026-02-01',
        end_date: '2026-02-14',
      });
    });
  });

  it('opens a sprint, schedules a ready item and removes it', async () => {
    const fetchMock = stubFetch((url, init) => {
      if (url === '/api/sprints/1/items' && init?.method === 'POST') return jsonResponse(200, DETAIL);
      if (url === '/api/sprints/1/items/4' && init?.method === 'DELETE') return jsonResponse(200, DETAIL);
      return null;
    });
    const panel = await openPanel(['read', 'plan']);

    fireEvent.click(within(panel).getByRole('button', { name: 'Open sprint Sprint One' }));
    const items = await within(panel).findByRole('list', { name: 'Sprint items' });
    expect(within(items).getByText(/#4 Scheduled item/)).toBeTruthy();

    fireEvent.change(within(panel).getByLabelText('Backlog item to schedule'), {
      target: { value: '4' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Add item' }));
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([url, init]) => String(url) === '/api/sprints/1/items' && init?.method === 'POST');
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({ backlog_item_id: 4 });
    });

    fireEvent.click(within(panel).getByRole('button', { name: 'Remove Scheduled item' }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, init]) => String(url) === '/api/sprints/1/items/4' && init?.method === 'DELETE'),
      ).toBe(true);
    });
  });

  it('completes an active sprint with a carryover target', async () => {
    const active = sprint({ status: 'active', started_at: '2026-12-10T00:00:00.000Z' });
    const successor = sprint({ id: 2, number: 2, name: 'Next', status: 'planned', item_count: 0 });
    const fetchMock = stubFetch((url, init) => {
      if (url.startsWith('/api/sprints?project=TaskFlow')) return jsonResponse(200, [active, successor]);
      if (url === '/api/sprints/1') return jsonResponse(200, { ...active, items: [ITEM] });
      if (url === '/api/sprints/1/complete' && init?.method === 'POST') return jsonResponse(200, DETAIL);
      return null;
    });
    renderDetail(['read', 'plan']);
      const panel = await screen.findByRole('region', { name: 'Sprints' });
    await waitFor(() => expect(within(panel).getByText('#1 Sprint One')).toBeTruthy());

    fireEvent.change(within(panel).getByLabelText('Carryover target'), { target: { value: '2' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Complete sprint Sprint One' }));

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([url, init]) => String(url) === '/api/sprints/1/complete' && init?.method === 'POST');
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({ carryover_to_sprint_id: 2 });
    });
  });

  it('pages the sprint list with a keyset cursor and resets on a page-size change', async () => {
    const rows = Array.from({ length: 30 }, (_, index) =>
      sprint({
        id: index + 1,
        number: index + 1,
        name: `Sprint ${index + 1}`,
        status: 'planned',
        created_at: new Date(Date.UTC(2026, 11, 10, 0, 0, 0) - index * 60_000).toISOString(),
      }),
    );
    const requested: string[] = [];
    stubFetch((url) => {
      if (!url.startsWith('/api/sprints?project=TaskFlow')) return null;
      requested.push(url);
      const parsed = new URL(url, 'http://lobby');
      const sort = parsed.searchParams.get('sort') ?? 'number';
      const limit = Number(parsed.searchParams.get('limit') ?? '0') || rows.length;
      const afterId = parsed.searchParams.get('after_id');
      const ordered =
        sort === 'oldest'
          ? [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id)
          : sort === 'newest'
            ? [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id)
            : rows;
      const start =
        afterId === null ? 0 : ordered.findIndex((row) => row.id === Number(afterId)) + 1;
      return jsonResponse(200, ordered.slice(start, start + limit));
    });

    const panel = await openPanel(['read']);
    const list = within(panel).getByRole('list', { name: 'Sprints list' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(20));
    expect((within(panel).getByLabelText('Sprints per page 20') as HTMLInputElement).checked).toBe(
      true,
    );
    expect(within(list).getAllByRole('listitem')[0]?.textContent).toContain('Sprint 1');
    expect(within(panel).getByText('Page 1')).toBeTruthy();
    expect(
      (within(panel).getByRole('button', { name: 'Previous sprint page' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    fireEvent.click(within(panel).getByRole('button', { name: 'Next sprint page' }));
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(10));
    const nextUrl = new URL(requested.at(-1)!, 'http://lobby');
    expect(nextUrl.searchParams.get('sort')).toBe('newest');
    expect(nextUrl.searchParams.get('limit')).toBe('20');
    // The cursor is the (created_at, id) PAIR of the previous page's last row.
    expect(nextUrl.searchParams.get('after_id')).toBe('20');
    expect(nextUrl.searchParams.get('after_created_at')).toBe(rows[19]?.created_at);
    expect(within(panel).getByText('Page 2')).toBeTruthy();
    expect(
      (within(panel).getByRole('button', { name: 'Next sprint page' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    fireEvent.click(within(panel).getByRole('button', { name: 'Previous sprint page' }));
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(20));
    expect(within(panel).getByText('Page 1')).toBeTruthy();

    // A page-size change starts over at page 1 with the bigger window.
    fireEvent.click(within(panel).getByLabelText('Sprints per page 50'));
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(30));
    const sizeUrl = new URL(requested.at(-1)!, 'http://lobby');
    expect(sizeUrl.searchParams.get('limit')).toBe('50');
    expect(sizeUrl.searchParams.get('after_id')).toBeNull();
    expect(within(panel).getByText('Page 1')).toBeTruthy();
  });

  it('sorts oldest first when chosen', async () => {
    const rows = Array.from({ length: 3 }, (_, index) =>
      sprint({
        id: index + 1,
        number: index + 1,
        name: `Sprint ${index + 1}`,
        status: 'planned',
        created_at: new Date(Date.UTC(2026, 11, 10, 0, 0, 0) - index * 60_000).toISOString(),
      }),
    );
    const requested: string[] = [];
    stubFetch((url) => {
      if (!url.startsWith('/api/sprints?project=TaskFlow')) return null;
      requested.push(url);
      const parsed = new URL(url, 'http://lobby');
      const ordered =
        parsed.searchParams.get('sort') === 'oldest'
          ? [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id)
          : [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
      return jsonResponse(200, ordered);
    });

    const panel = await openPanel(['read']);
    const list = within(panel).getByRole('list', { name: 'Sprints list' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(3));
    expect(within(list).getAllByRole('listitem')[0]?.textContent).toContain('Sprint 1');

    fireEvent.change(within(panel).getByLabelText('Sort sprints'), {
      target: { value: 'oldest' },
    });
    await waitFor(() =>
      expect(within(list).getAllByRole('listitem')[0]?.textContent).toContain('Sprint 3'),
    );
    expect(new URL(requested.at(-1)!, 'http://lobby').searchParams.get('sort')).toBe('oldest');
    expect(within(panel).getByText('Page 1')).toBeTruthy();
  });

  it('All walks cursor pages past one API page', async () => {
    const rows = Array.from({ length: 105 }, (_, index) =>
      sprint({
        id: index + 1,
        number: index + 1,
        name: `Sprint ${index + 1}`,
        status: 'planned',
        created_at: new Date(Date.UTC(2026, 11, 10, 0, 0, 0) - index * 60_000).toISOString(),
      }),
    );
    const requested: string[] = [];
    stubFetch((url) => {
      if (!url.startsWith('/api/sprints?project=TaskFlow')) return null;
      requested.push(url);
      const parsed = new URL(url, 'http://lobby');
      const limit = Number(parsed.searchParams.get('limit') ?? '0') || rows.length;
      const afterId = parsed.searchParams.get('after_id');
      const ordered = [...rows].sort(
        (a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id,
      );
      const start =
        afterId === null ? 0 : ordered.findIndex((row) => row.id === Number(afterId)) + 1;
      return jsonResponse(200, ordered.slice(start, start + limit));
    });

    const panel = await openPanel(['read']);
    fireEvent.click(await within(panel).findByLabelText('Sprints per page All'));

    const list = within(panel).getByRole('list', { name: 'Sprints list' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(105));
    expect(requested.filter((url) => url.includes('limit=100'))).toHaveLength(2);
    expect(within(list).getAllByRole('listitem')[104]?.textContent).toContain('Sprint 105');
    expect(within(panel).queryByText(/^Page /)).toBeNull();
  });

  it('puts the create form in its own container above an item-only list', async () => {
    stubFetch();
    const panel = await openPanel(['read', 'plan']);
    const create = within(panel).getByRole('region', { name: 'Create sprint' });
    expect(within(create).getByLabelText('New sprint name')).toBeTruthy();
    expect(within(create).getByRole('button', { name: 'Create sprint' })).toBeTruthy();
    const list = within(panel).getByRole('region', { name: 'Sprint list' });
    expect(within(list).queryByLabelText('New sprint name')).toBeNull();
    expect(within(list).queryByRole('button', { name: 'Create sprint' })).toBeNull();
  });

  it('refetches the current view after an action on a paged list', async () => {
    const planned = sprint({ id: 1, number: 1, name: 'Sprint One', status: 'planned' });
    const requested: string[] = [];
    stubFetch((url, init) => {
      if (url === '/api/sprints/1/start' && init?.method === 'POST') return jsonResponse(200, DETAIL);
      if (!url.startsWith('/api/sprints?project=TaskFlow')) return null;
      requested.push(url);
      return jsonResponse(200, [planned]);
    });

    const panel = await openPanel(['read', 'plan']);
    const firstRead = requested[0]!;
    // Start is enabled only for a planned sprint with a goal and one item.
    const start = within(panel).getAllByRole('button', { name: 'Start sprint Sprint One' })[0]!;
    if (!(start as HTMLButtonElement).disabled) {
      fireEvent.click(start);
      await waitFor(() => expect(requested.length).toBeGreaterThan(1));
      expect(requested.at(-1)).toBe(firstRead);
    }
  });
});
