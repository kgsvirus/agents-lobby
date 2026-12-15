// @vitest-environment jsdom
// Backlog filters: Open (default, status active = open + ready) / Done / All,
// a meta-driven type filter, combine with sort and paging (reset to page 1),
// and tab counts/titles that match the default Open view and the board cards.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ProjectDetail } from '../src/components/ProjectDetail';
import type { TaskListItem } from '../src/lib/tasks';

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

let seq = 0;
const item = (over: Partial<Item>): Item => {
  seq += 1;
  const id = over.id ?? seq;
  return {
    id,
    project: 'TaskFlow',
    number: id,
    position: id,
    title: `Item ${id}`,
    description: null,
    acceptance_criteria: 'green',
    type: 'feature',
    estimate: null,
    status: 'open',
    done_override_actor: null,
    done_override_reason: null,
    done_override_at: null,
    created_by: 'human',
    created_at: new Date(Date.UTC(2026, 11, 10, 0, 0, 0) - id * 60_000).toISOString(),
    updated_at: '2026-12-10T00:00:00.000Z',
    dropped_at: null,
    linked_tasks: 0,
    linked_tasks_done: 0,
    sprint: null,
    ...over,
  };
};

const ITEMS: Item[] = [
  item({ id: 1, title: 'Open feature', status: 'open', type: 'feature' }),
  item({ id: 2, title: 'Open bug', status: 'open', type: 'bug' }),
  item({ id: 3, title: 'Ready feature', status: 'ready', type: 'feature' }),
  item({ id: 4, title: 'Done feature', status: 'done', type: 'feature' }),
  item({ id: 5, title: 'Done bug', status: 'done', type: 'bug' }),
  item({ id: 6, title: 'Dropped chore', status: 'dropped', type: 'chore' }),
  item({ id: 7, title: 'Open spike', status: 'open', type: 'spike' }),
  item({ id: 8, title: 'Open chore', status: 'open', type: 'chore' }),
];

const task = (over: Partial<TaskListItem> = {}): TaskListItem => ({
  id: 1,
  project: 'TaskFlow',
  phase: 0,
  title: 'Task',
  description: null,
  assignee: null,
  status: 'To do',
  tag: null,
  backlog_item_id: null,
  backlog_item: null,
  revision: 1,
  implementation_ref: null,
  implementation_ref_norm: '',
  board_scope: 'active',
  approval: { revision: 1, implementation_ref_norm: '', decision: null, bypass_kind: null },
  created_at: '2026-12-10T00:00:00.000Z',
  updated_at: '2026-12-10T00:00:00.000Z',
  blocked_by: [],
  ...over,
});

function filterItems(items: Item[], url: string): { rows: Item[]; query: URLSearchParams } {
  const parsed = new URL(url, 'http://lobby');
  const query = parsed.searchParams;
  let rows = [...items];
  const status = query.get('status');
  if (status === 'active') {
    rows = rows.filter((row) => row.status === 'open' || row.status === 'ready');
  } else if (status !== null) {
    rows = rows.filter((row) => row.status === status);
  }
  const type = query.get('type');
  if (type !== null) rows = rows.filter((row) => row.type === type);
  const sort = query.get('sort') ?? 'newest';
  rows.sort((a, b) => {
    const at = a.created_at.localeCompare(b.created_at);
    if (at !== 0) return sort === 'oldest' ? at : -at;
    return sort === 'oldest' ? a.id - b.id : b.id - a.id;
  });
  const afterId = query.get('after_id');
  if (afterId !== null) {
    const index = rows.findIndex((row) => row.id === Number(afterId));
    rows = rows.slice(index + 1);
  }
  const limit = Number(query.get('limit') ?? '20');
  return { rows: rows.slice(0, limit), query };
}

function stubBacklog(items: Item[], metaTypes = ['feature', 'bug', 'spike'], tasks: TaskListItem[] = []) {
  const requested: string[] = [];
  const fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/tasks?project=TaskFlow') return jsonResponse(200, tasks);
    if (url === '/api/planning/meta') {
      return jsonResponse(200, {
        types: metaTypes,
        statuses: ['open', 'ready', 'done', 'dropped'],
        capabilities: ['read', 'plan'],
        caller_kind: 'human',
      });
    }
    if (url.startsWith('/api/backlog?project=TaskFlow')) {
      requested.push(url);
      return jsonResponse(200, filterItems(items, url).rows);
    }
    return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, requested };
}

const renderBacklog = (capabilities = ['read', 'plan']) =>
  render(
    <ProjectDetail
      project="TaskFlow"
      view="backlog"
      phases={['Planning']}
      statuses={['To do']}
      agents={[]}
      lastActivity={{}}
      capabilities={capabilities}
    />,
  );

const titles = (panel: HTMLElement): string[] =>
  within(panel)
    .getAllByRole('listitem')
    .map((row) => row.textContent ?? '');

describe('Backlog status and type filters', () => {
  it('opens on Open only and switches to Done and All', async () => {
    const { requested } = stubBacklog(ITEMS);
    renderBacklog();
    const panel = await screen.findByRole('region', { name: 'Backlog' });
    const list = await within(panel).findByRole('region', { name: 'Backlog items' });

    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(5));
    expect(titles(panel).join('|')).toContain('Open feature');
    expect(titles(panel).join('|')).toContain('Open bug');
    expect(titles(panel).join('|')).toContain('Ready feature');
    expect(titles(panel).join('|')).toContain('Open spike');
    expect(titles(panel).join('|')).toContain('Open chore');
    expect(titles(panel).join('|')).not.toContain('Done feature');
    expect(titles(panel).join('|')).not.toContain('Dropped chore');
    const defaultQuery = new URL(requested[0]!, 'http://lobby').searchParams;
    expect(defaultQuery.get('status')).toBe('active');
    expect(defaultQuery.get('type')).toBeNull();
    expect((within(panel).getByLabelText('Filter backlog by status') as HTMLSelectElement).value).toBe(
      'open',
    );

    fireEvent.change(within(panel).getByLabelText('Filter backlog by status'), {
      target: { value: 'done' },
    });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(2));
    expect(titles(panel).join('|')).toContain('Done feature');
    expect(titles(panel).join('|')).toContain('Done bug');
    expect(new URL(requested.at(-1)!, 'http://lobby').searchParams.get('status')).toBe('done');

    fireEvent.change(within(panel).getByLabelText('Filter backlog by status'), {
      target: { value: 'all' },
    });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(8));
    const allQuery = new URL(requested.at(-1)!, 'http://lobby').searchParams;
    expect(allQuery.get('status')).toBeNull();
  });

  it('takes the type filter options from /api/planning/meta and combines status, type and sort', async () => {
    const { requested } = stubBacklog(ITEMS);
    renderBacklog();
    const panel = await screen.findByRole('region', { name: 'Backlog' });
    const list = await within(panel).findByRole('region', { name: 'Backlog items' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(5));

    const typeSelect = (await within(panel).findByLabelText(
      'Filter backlog by type',
    )) as HTMLSelectElement;
    const options = Array.from(typeSelect.options).map((option) => option.value);
    expect(options).toEqual(['all', 'feature', 'bug', 'spike']);

    fireEvent.change(typeSelect, { target: { value: 'bug' } });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(1));
    expect(titles(panel).join('|')).toContain('Open bug');
    let query = new URL(requested.at(-1)!, 'http://lobby').searchParams;
    expect(query.get('status')).toBe('active');
    expect(query.get('type')).toBe('bug');

    fireEvent.change(within(panel).getByLabelText('Sort backlog items'), {
      target: { value: 'oldest' },
    });
    await waitFor(() => {
      const latest = new URL(requested.at(-1)!, 'http://lobby').searchParams;
      expect(latest.get('sort')).toBe('oldest');
      expect(latest.get('status')).toBe('active');
      expect(latest.get('type')).toBe('bug');
    });
    expect(titles(panel).join('|')).toContain('Open bug');

    fireEvent.change(within(panel).getByLabelText('Filter backlog by status'), {
      target: { value: 'done' },
    });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(1));
    expect(titles(panel).join('|')).toContain('Done bug');
    query = new URL(requested.at(-1)!, 'http://lobby').searchParams;
    expect(query.get('status')).toBe('done');
    expect(query.get('type')).toBe('bug');
    expect(query.get('sort')).toBe('oldest');
  });

  it('resets to page 1 when a filter changes and combines filters with paging', async () => {
    const many = Array.from({ length: 25 }, (_, index) =>
      item({
        id: index + 1,
        title: `Open ${index + 1}`,
        status: 'open',
        type: index % 2 === 0 ? 'feature' : 'bug',
        created_at: new Date(Date.UTC(2026, 11, 10, 0, 0, 0) - index * 60_000).toISOString(),
      }),
    );
    const { requested } = stubBacklog(many);
    renderBacklog();
    const panel = await screen.findByRole('region', { name: 'Backlog' });
    const list = await within(panel).findByRole('region', { name: 'Backlog items' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(20));
    expect(within(panel).getByText('Page 1')).toBeTruthy();

    fireEvent.click(within(panel).getByRole('button', { name: 'Next backlog page' }));
    await waitFor(() => expect(within(panel).getByText('Page 2')).toBeTruthy());
    expect(within(list).getAllByRole('listitem')).toHaveLength(5);

    fireEvent.change(within(panel).getByLabelText('Filter backlog by type'), {
      target: { value: 'feature' },
    });
    await waitFor(() => expect(within(panel).getByText('Page 1')).toBeTruthy());
    const query = new URL(requested.at(-1)!, 'http://lobby').searchParams;
    expect(query.get('status')).toBe('active');
    expect(query.get('type')).toBe('feature');
    expect(query.get('after_id')).toBeNull();
    expect(query.get('after_created_at')).toBeNull();
    expect(within(list).getAllByRole('listitem')).toHaveLength(13);
  });
});

describe('Backlog and Flowboard tab counts', () => {
  it('shows the default Open view total on the Backlog tab and the board card count on Flowboard, each with a title', async () => {
    const openItems = ITEMS.filter((row) => row.status === 'open' || row.status === 'ready');
    const tasks = [
      task({ id: 1, title: 'Active card', status: 'On-going', board_scope: 'active' }),
      task({ id: 2, title: 'Carried card', status: 'Testing', board_scope: 'carried' }),
      task({ id: 3, title: 'Unscheduled row', status: 'To do', board_scope: null }),
      task({ id: 4, title: 'Done card', status: 'Done', board_scope: 'active' }),
    ];
    stubBacklog(ITEMS, ['feature', 'bug', 'spike'], tasks);
    render(
      <ProjectDetail
        project="TaskFlow"
        view="flowboard"
        phases={['Planning']}
        statuses={['To do', 'On-going', 'Ready for testing', 'Testing', 'For approval', 'Done']}
        agents={[]}
        lastActivity={{}}
        capabilities={['read', 'plan']}
      />,
    );
    expect(await screen.findByText('Active card')).toBeTruthy();

    const flowboardTab = screen.getByRole('button', { name: 'Flowboard' });
    const backlogTab = screen.getByRole('button', { name: 'Backlog' });
    await waitFor(() => expect(backlogTab.textContent).toMatch(new RegExp(String(openItems.length))));
    expect(flowboardTab.textContent).toMatch(/3/);
    expect(
      within(flowboardTab).getByTitle('Cards on the board: active sprint + carried'),
    ).toBeTruthy();
    expect(within(backlogTab).getByTitle('Open backlog items: default Open view')).toBeTruthy();

    fireEvent.click(backlogTab);
    const panel = await screen.findByRole('region', { name: 'Backlog' });
    const list = await within(panel).findByRole('region', { name: 'Backlog items' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(openItems.length));
    expect(openItems).toHaveLength(5);
    expect(titles(panel).join('|')).toContain('Ready feature');
    expect(titles(panel).join('|')).not.toContain('Done feature');
    expect(titles(panel).join('|')).not.toContain('Dropped chore');
  });
});
