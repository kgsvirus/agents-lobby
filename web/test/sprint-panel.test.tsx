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
    if (url === '/api/tasks?project=TaskFlow&phase=0') return jsonResponse(200, []);
    if (url === '/api/sprints?project=TaskFlow') return jsonResponse(200, SPRINTS);
    if (url === '/api/sprints/1') return jsonResponse(200, DETAIL);
    if (url === '/api/backlog?project=TaskFlow') return jsonResponse(200, BACKLOG);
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
  fireEvent.click(screen.getByRole('button', { name: 'Sprints' }));
  const panel = await screen.findByRole('region', { name: 'Sprints' });
  await waitFor(() => expect(within(panel).getByText('#1 Sprint One')).toBeTruthy());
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
      if (url === '/api/sprints?project=TaskFlow') return jsonResponse(200, [active, successor]);
      if (url === '/api/sprints/1') return jsonResponse(200, { ...active, items: [ITEM] });
      if (url === '/api/sprints/1/complete' && init?.method === 'POST') return jsonResponse(200, DETAIL);
      return null;
    });
    renderDetail(['read', 'plan']);
    fireEvent.click(screen.getByRole('button', { name: 'Sprints' }));
    const panel = await screen.findByRole('region', { name: 'Sprints' });
    await waitFor(() => expect(within(panel).getByText('#1 Sprint One')).toBeTruthy());

    fireEvent.change(within(panel).getByLabelText('Carryover target'), { target: { value: '2' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Complete sprint Sprint One' }));

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([url, init]) => String(url) === '/api/sprints/1/complete' && init?.method === 'POST');
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({ carryover_to_sprint_id: 2 });
    });
  });
});
