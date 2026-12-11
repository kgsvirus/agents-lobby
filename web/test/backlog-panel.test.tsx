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
    if (url === '/api/tasks?project=TaskFlow&phase=0') return jsonResponse(200, []);
    if (url === '/api/backlog?project=TaskFlow') return jsonResponse(200, ITEMS);
    if (url === '/api/planning/meta') {
      return jsonResponse(200, {
        types: ['feature', 'bug', 'chore', 'research'],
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
      phaseIndex={0}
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
  fireEvent.click(screen.getByRole('button', { name: 'Backlog' }));
  const panel = await screen.findByRole('region', { name: 'Backlog' });
  await waitFor(() => expect(within(panel).getByText('#1 First')).toBeTruthy());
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
});
