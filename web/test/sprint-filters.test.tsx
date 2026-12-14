// @vitest-environment jsdom
// Sprints history filters: status, outcome and search are server-side (so they
// hold across keyset pages), combine with each other and the sort, and any
// filter or sort change returns to page 1. The Sprints tab carries the total
// sprint count with a title stating it.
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

const sprint = (over: Partial<Sprint> & { id: number }): Sprint => ({
  project: 'TaskFlow',
  number: over.id,
  name: `Sprint ${over.id}`,
  goal: null,
  start_date: null,
  end_date: null,
  status: 'planned',
  started_at: null,
  ended_at: null,
  carryover_to_sprint_id: null,
  created_by: 'human',
  created_at: new Date(Date.UTC(2026, 11, 1, 0, 0, 0) + over.id * 60_000).toISOString(),
  updated_at: '2026-12-10T00:00:00.000Z',
  item_count: 0,
  outcomes: { completed: 0, carried: 0, dropped: 0 },
  ...over,
});

const ROWS: Sprint[] = [
  sprint({
    id: 1,
    name: 'Alpha report',
    goal: 'first',
    status: 'completed',
    item_count: 2,
    outcomes: { completed: 1, carried: 1, dropped: 0 },
  }),
  sprint({
    id: 2,
    name: 'Beta report',
    goal: 'ALPHA target',
    status: 'completed',
    item_count: 1,
    outcomes: { completed: 1, carried: 0, dropped: 0 },
  }),
  sprint({
    id: 3,
    name: 'Gamma alpha',
    goal: null,
    status: 'cancelled',
    item_count: 1,
    outcomes: { completed: 0, carried: 0, dropped: 1 },
  }),
  sprint({
    id: 4,
    name: 'Delta',
    goal: 'alpha combos',
    status: 'completed',
    item_count: 2,
    outcomes: { completed: 1, carried: 1, dropped: 0 },
  }),
  sprint({ id: 5, name: 'Epsilon', goal: 'other', status: 'planned' }),
  sprint({
    id: 6,
    name: 'Zeta',
    goal: 'last',
    status: 'completed',
    item_count: 1,
    outcomes: { completed: 1, carried: 0, dropped: 0 },
  }),
  sprint({ id: 7, name: 'Eta', goal: null, status: 'active' }),
];

/** Mirrors the server list contract: filters, sort, keyset cursor, limit. */
function filterRows(rows: Sprint[], url: string): { rows: Sprint[]; parsed: URL } {
  const parsed = new URL(url, 'http://lobby');
  const query = parsed.searchParams;
  let out = [...rows];
  const status = query.get('status');
  if (status !== null) out = out.filter((row) => row.status === status);
  const outcome = query.get('outcome');
  if (outcome === 'clean') out = out.filter((row) => row.outcomes.carried === 0);
  if (outcome === 'carried') out = out.filter((row) => row.outcomes.carried > 0);
  if (outcome === 'dropped') out = out.filter((row) => row.outcomes.dropped > 0);
  const search = query.get('search');
  if (search !== null) {
    const needle = search.toLowerCase();
    out = out.filter(
      (row) =>
        row.name.toLowerCase().includes(needle) || (row.goal ?? '').toLowerCase().includes(needle),
    );
  }
  const sort = query.get('sort');
  if (sort !== null) {
    out.sort((a, b) => {
      const byTime = a.created_at.localeCompare(b.created_at);
      if (byTime !== 0) return sort === 'oldest' ? byTime : -byTime;
      return sort === 'oldest' ? a.id - b.id : b.id - a.id;
    });
  }
  const afterId = query.get('after_id');
  const start = afterId === null ? 0 : out.findIndex((row) => row.id === Number(afterId)) + 1;
  const limit = query.get('limit');
  if (limit !== null) out = out.slice(start, start + Number(limit));
  return { rows: out, parsed };
}

function stubFetch(rows: Sprint[]): { requested: string[] } {
  const requested: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/tasks?project=TaskFlow') return jsonResponse(200, []);
      if (url.startsWith('/api/sprints?project=TaskFlow')) {
        requested.push(url);
        return jsonResponse(200, filterRows(rows, url).rows);
      }
      if (url.startsWith('/api/backlog?project=TaskFlow')) return jsonResponse(200, []);
      return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
    }),
  );
  return { requested };
}

const renderDetail = () =>
  render(
    <ProjectDetail
      project="TaskFlow"
      view="sprints"
      phases={['Planning']}
      statuses={['To do']}
      counts={{ phases: [0], statuses: { 'To do': 0 } }}
      agents={[]}
      lastActivity={{}}
      capabilities={['read', 'plan']}
    />,
  );

async function openPanel(): Promise<HTMLElement> {
  renderDetail();
  const panel = await screen.findByRole('region', { name: 'Sprints' });
  await within(panel).findByRole('region', { name: 'Sprint list' });
  await waitFor(() => expect(within(panel).queryAllByRole('listitem').length).toBeGreaterThan(0));
  return panel;
}

const listUrl = (requested: string[]): URL => new URL(requested.at(-1)!, 'http://lobby');

describe('Sprint history filters', () => {
  it('offers the accepted filter options and sends no filter parameters by default', async () => {
    const { requested } = stubFetch(ROWS);
    const panel = await openPanel();

    const status = within(panel).getByLabelText('Filter sprints by status') as HTMLSelectElement;
    expect([...status.options].map((option) => option.text)).toEqual([
      'All',
      'Planned',
      'Active',
      'Completed',
      'Cancelled',
    ]);
    expect(status.value).toBe('');

    const outcome = within(panel).getByLabelText('Filter sprints by outcome') as HTMLSelectElement;
    expect([...outcome.options].map((option) => option.text)).toEqual([
      'All',
      'Clean (0 carried)',
      'Carried > 0',
      'Dropped > 0',
    ]);
    expect(outcome.value).toBe('');

    expect(within(panel).getByLabelText('Search sprints')).toBeTruthy();

    const initial = new URL(
      requested.find((url) => url.includes('sort='))!,
      'http://lobby',
    );
    expect(initial.searchParams.get('status')).toBeNull();
    expect(initial.searchParams.get('outcome')).toBeNull();
    expect(initial.searchParams.get('search')).toBeNull();
  });

  it('filters by status, outcome and search across pages and combines them with the sort', async () => {
    const { requested } = stubFetch(ROWS);
    const panel = await openPanel();

    // Status filter requests the server and narrows the list.
    fireEvent.change(within(panel).getByLabelText('Filter sprints by status'), {
      target: { value: 'completed' },
    });
    await waitFor(() => expect(listUrl(requested).searchParams.get('status')).toBe('completed'));
    await waitFor(() => expect(within(panel).queryByText(/Epsilon/)).toBeNull());
    expect(within(panel).getByText(/Alpha report/)).toBeTruthy();
    expect(within(panel).getByText(/Beta report/)).toBeTruthy();
    expect(within(panel).getByText(/Delta/)).toBeTruthy();
    expect(within(panel).getByText(/Zeta/)).toBeTruthy();
    expect(within(panel).queryByText(/Gamma alpha/)).toBeNull();

    // Outcome combines with the status filter.
    fireEvent.change(within(panel).getByLabelText('Filter sprints by outcome'), {
      target: { value: 'carried' },
    });
    await waitFor(() => {
      const params = listUrl(requested).searchParams;
      expect(params.get('status')).toBe('completed');
      expect(params.get('outcome')).toBe('carried');
    });
    await waitFor(() => expect(within(panel).queryByText(/Beta report/)).toBeNull());
    expect(within(panel).getByText(/Alpha report/)).toBeTruthy();
    expect(within(panel).getByText(/Delta/)).toBeTruthy();
    expect(within(panel).queryByText(/Zeta/)).toBeNull();

    // Search is case-insensitive over the name and the goal.
    fireEvent.change(within(panel).getByLabelText('Filter sprints by outcome'), {
      target: { value: '' },
    });
    fireEvent.change(within(panel).getByLabelText('Search sprints'), {
      target: { value: 'ALPHA' },
    });
    await waitFor(() => {
      const params = listUrl(requested).searchParams;
      expect(params.get('status')).toBe('completed');
      expect(params.get('outcome')).toBeNull();
      expect(params.get('search')).toBe('ALPHA');
    });
    await waitFor(() => expect(within(panel).getByText(/Beta report/)).toBeTruthy());
    expect(within(panel).getByText(/Alpha report/)).toBeTruthy();
    expect(within(panel).getByText(/Delta/)).toBeTruthy();

    // Dropping status keeps the search and widens to every matching status.
    fireEvent.change(within(panel).getByLabelText('Filter sprints by status'), {
      target: { value: '' },
    });
    await waitFor(() => {
      const params = listUrl(requested).searchParams;
      expect(params.get('status')).toBeNull();
      expect(params.get('search')).toBe('ALPHA');
    });
    await waitFor(() => expect(within(panel).getByText(/Gamma alpha/)).toBeTruthy());
    expect(within(panel).getByText(/Beta report/, { selector: 'span' })).toBeTruthy();
    expect(within(panel).queryByText(/Epsilon/)).toBeNull();
    expect(within(panel).queryByText(/Eta/)).toBeNull();

    // Sort combines with the active search.
    fireEvent.change(within(panel).getByLabelText('Sort sprints'), {
      target: { value: 'oldest' },
    });
    await waitFor(() => {
      const params = listUrl(requested).searchParams;
      expect(params.get('search')).toBe('ALPHA');
      expect(params.get('sort')).toBe('oldest');
    });
    const history = within(panel).getByRole('region', { name: 'Sprint history' });
    await waitFor(() =>
      expect(within(history).getAllByRole('listitem')[0]?.textContent).toContain('Alpha report'),
    );

    // Outcome clean and dropped work on their own too.
    fireEvent.change(within(panel).getByLabelText('Search sprints'), { target: { value: '' } });
    fireEvent.change(within(panel).getByLabelText('Sort sprints'), {
      target: { value: 'newest' },
    });
    fireEvent.change(within(panel).getByLabelText('Filter sprints by outcome'), {
      target: { value: 'clean' },
    });
    await waitFor(() => expect(listUrl(requested).searchParams.get('outcome')).toBe('clean'));
    await waitFor(() => expect(within(panel).getByText(/Zeta/)).toBeTruthy());
    expect(within(panel).getByText(/Eta/)).toBeTruthy();
    // Clean is 0 carried, so a sprint with dropped items still counts as clean.
    expect(within(panel).getByText(/Gamma alpha/)).toBeTruthy();
    expect(within(panel).queryByText(/Alpha report/)).toBeNull();
    expect(within(panel).queryByText(/Delta/)).toBeNull();

    fireEvent.change(within(panel).getByLabelText('Filter sprints by outcome'), {
      target: { value: 'dropped' },
    });
    await waitFor(() => expect(listUrl(requested).searchParams.get('outcome')).toBe('dropped'));
    await waitFor(() => expect(within(panel).getByText(/Gamma alpha/)).toBeTruthy());
    expect(within(panel).queryByText(/Zeta/)).toBeNull();
  });

  it('returns to page 1 when any filter or the sort changes', async () => {
    const rows = Array.from({ length: 25 }, (_, index) =>
      sprint({ id: index + 1, name: `Sprint ${index + 1}`, status: 'planned' }),
    );
    const { requested } = stubFetch(rows);
    const panel = await openPanel();
    const list = within(panel).getByRole('list', { name: 'Sprints list' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(20));

    const goToPageTwo = async () => {
      fireEvent.click(within(panel).getByRole('button', { name: 'Next sprint page' }));
      await waitFor(() => expect(within(panel).getByText('Page 2')).toBeTruthy());
      expect(listUrl(requested).searchParams.get('after_id')).not.toBeNull();
    };

    await goToPageTwo();
    fireEvent.change(within(panel).getByLabelText('Filter sprints by status'), {
      target: { value: 'planned' },
    });
    await waitFor(() => {
      expect(within(panel).getByText('Page 1')).toBeTruthy();
      const params = listUrl(requested).searchParams;
      expect(params.get('status')).toBe('planned');
      expect(params.get('after_id')).toBeNull();
      expect(params.get('after_created_at')).toBeNull();
    });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(20));

    await goToPageTwo();
    fireEvent.change(within(panel).getByLabelText('Filter sprints by outcome'), {
      target: { value: 'clean' },
    });
    await waitFor(() => {
      expect(within(panel).getByText('Page 1')).toBeTruthy();
      const params = listUrl(requested).searchParams;
      expect(params.get('status')).toBe('planned');
      expect(params.get('outcome')).toBe('clean');
      expect(params.get('after_id')).toBeNull();
    });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(20));

    await goToPageTwo();
    fireEvent.change(within(panel).getByLabelText('Search sprints'), {
      target: { value: 'Sprint' },
    });
    await waitFor(() => {
      expect(within(panel).getByText('Page 1')).toBeTruthy();
      const params = listUrl(requested).searchParams;
      expect(params.get('status')).toBe('planned');
      expect(params.get('outcome')).toBe('clean');
      expect(params.get('search')).toBe('Sprint');
      expect(params.get('after_id')).toBeNull();
    });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(20));

    await goToPageTwo();
    fireEvent.change(within(panel).getByLabelText('Sort sprints'), {
      target: { value: 'oldest' },
    });
    await waitFor(() => {
      expect(within(panel).getByText('Page 1')).toBeTruthy();
      const params = listUrl(requested).searchParams;
      expect(params.get('status')).toBe('planned');
      expect(params.get('outcome')).toBe('clean');
      expect(params.get('search')).toBe('Sprint');
      expect(params.get('sort')).toBe('oldest');
      expect(params.get('after_id')).toBeNull();
    });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(20));
  });

  it('shows the total sprint count on the Sprints tab with a title stating it', async () => {
    const rows = ROWS.slice(0, 3);
    const { requested } = stubFetch(rows);
    const panel = await openPanel();

    const tab = await screen.findByRole('button', { name: 'Sprints' });
    await waitFor(() => expect(tab.textContent).toMatch(/3/));
    expect(within(tab).getByTitle('3 sprints')).toBeTruthy();
    // The count agrees with the unfiltered list total and is read without
    // filters or paging.
    const countRead = requested.find((url) => url === '/api/sprints?project=TaskFlow');
    expect(countRead).toBeDefined();
    expect(within(panel).getAllByRole('listitem').filter((item) => item.textContent?.includes('#')))
      .toHaveLength(3);

    // Filtering the list does not change the tab's unfiltered total.
    fireEvent.change(within(panel).getByLabelText('Filter sprints by status'), {
      target: { value: 'completed' },
    });
    await waitFor(() => expect(within(panel).queryByText(/Gamma alpha/)).toBeNull());
    expect(tab.textContent).toMatch(/3/);
    expect(within(tab).getByTitle('3 sprints')).toBeTruthy();
  });
});
