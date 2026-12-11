// @vitest-environment jsdom
// Board linkage: a task card shows its backlog item (project number/title and
// the open sprint context), and a caller with `update` can link or unlink it.
// The Backlog panel surfaces how many linked tasks are Done.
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

const TASK = {
  id: 1,
  project: 'TaskFlow',
  phase: 0,
  title: 'Task A',
  description: null,
  assignee: null,
  status: 'To do',
  tag: null,
  created_at: '2026-12-10T00:00:00.000Z',
  updated_at: '2026-12-10T00:00:00.000Z',
  blocked_by: [],
  revision: 1,
  implementation_ref: null,
  implementation_ref_norm: '',
  approval: { revision: 1, implementation_ref_norm: '', decision: null, bypass_kind: null },
  backlog_item_id: 4,
  backlog_item: {
    id: 4,
    number: 4,
    title: 'Backlog Item',
    sprint: { id: 1, number: 1, name: 'Sprint One', status: 'active' },
  },
};

const UNLINKED_TASK = {
  ...TASK,
  backlog_item_id: null,
  backlog_item: null,
};

const BACKLOG = [
  {
    id: 4,
    project: 'TaskFlow',
    number: 4,
    position: 1,
    title: 'Backlog Item',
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
    linked_tasks: 2,
    linked_tasks_done: 1,
    sprint: { id: 1, number: 1, name: 'Sprint One', status: 'active' },
  },
  {
    id: 5,
    project: 'TaskFlow',
    number: 5,
    position: 2,
    title: 'Other Item',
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
    linked_tasks: 0,
    linked_tasks_done: 0,
    sprint: null,
  },
];

function stubFetch(overrides: (url: string, init?: RequestInit) => Response | null = () => null) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const handled = overrides(url, init);
    if (handled !== null) return handled;
    if (url === '/api/tasks?project=TaskFlow&phase=0') return jsonResponse(200, [TASK]);
    if (url === '/api/backlog?project=TaskFlow') return jsonResponse(200, BACKLOG);
    if (url === '/api/planning/meta') {
      return jsonResponse(200, {
        types: ['feature', 'bug', 'chore', 'research'],
        statuses: ['open', 'ready', 'done', 'dropped'],
        capabilities: [],
        caller_kind: 'human',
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
      statuses={['To do', 'Done']}
      counts={{ phases: [1, 0], statuses: { 'To do': 1, Done: 0 } }}
      agents={[]}
      lastActivity={{}}
      capabilities={capabilities}
    />,
  );

describe('board backlog linkage', () => {
  it('shows the item number/title and sprint context, and links/unlinks through PATCH', async () => {
    const fetchMock = stubFetch((url, init) => {
      if (url === '/api/tasks/1' && init?.method === 'PATCH') return jsonResponse(200, TASK);
      return null;
    });
    renderDetail(['read', 'update']);

    await waitFor(() => expect(screen.getByText('Task A')).toBeTruthy());
    expect(screen.getByText(/Backlog #4 Backlog Item/)).toBeTruthy();
    expect(screen.getByText(/Sprint #1 Sprint One/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Link backlog Task A' }));
    fireEvent.change(screen.getByLabelText('Backlog item for Task A'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save backlog link Task A' }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/tasks/1' && init?.method === 'PATCH',
      );
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({ backlog_item_id: 5 });
    });

    // Unlink: the empty option sends null.
    fireEvent.click(screen.getByRole('button', { name: 'Link backlog Task A' }));
    fireEvent.change(screen.getByLabelText('Backlog item for Task A'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save backlog link Task A' }));
    await waitFor(() => {
      const calls = fetchMock.mock.calls.filter(
        ([url, init]) => String(url) === '/api/tasks/1' && init?.method === 'PATCH',
      );
      expect(JSON.parse(String(calls.at(-1)?.[1]?.body))).toEqual({ backlog_item_id: null });
    });
  });

  it('renders an unlinked task and hides the control without update', async () => {
    stubFetch((url) =>
      url === '/api/tasks?project=TaskFlow&phase=0' ? jsonResponse(200, [UNLINKED_TASK]) : null,
    );
    render(
      <ProjectDetail
        project="TaskFlow"
        phaseIndex={0}
        phases={['Planning']}
        statuses={['To do']}
        agents={[]}
        lastActivity={{}}
        capabilities={['read']}
      />,
    );
    await waitFor(() => expect(screen.getByText('Task A')).toBeTruthy());
    expect(screen.getByText('No backlog link')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Link backlog Task A' })).toBeNull();
  });

  it('shows the Done count on a backlog item', async () => {
    stubFetch();
    renderDetail(['read', 'plan']);
    fireEvent.click(screen.getByRole('button', { name: 'Backlog' }));
    const panel = await screen.findByRole('region', { name: 'Backlog' });
    await waitFor(() => expect(within(panel).getByText(/#4 Backlog Item/)).toBeTruthy());
    expect(within(panel).getByText(/1\/2 tasks Done/)).toBeTruthy();
  });
});
