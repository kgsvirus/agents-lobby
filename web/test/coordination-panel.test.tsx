// @vitest-environment jsdom
// Coordination view inside the Projects workspace: agent presence/workload,
// open blockers with resolve/escalate controls, task delivery, and recent
// history. Reads need `read`; controls need `assign` or `plan`.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ProjectDetail } from '../src/components/ProjectDetail';
import { CoordinationPanel } from '../src/components/CoordinationPanel';
import { hh } from '../src/lib/api';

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

const AGENTS = [
  {
    name: 'dev',
    project: 'TaskFlow',
    role: 'developer',
    capabilities: ['read', 'move'],
    presence: { state: 'idle', lastActivityAt: '2026-12-13T10:42:00.000Z', detail: null },
    workload: { openTasks: 3, activeTasks: 1, blocked: 2 },
    lastSeenAt: '2026-12-13T10:42:00.000Z',
  },
  {
    name: 'qa',
    project: 'TaskFlow',
    role: null,
    capabilities: ['read'],
    presence: { state: 'offline', lastActivityAt: null, detail: 'no heartbeat' },
    workload: { openTasks: 0, activeTasks: 0, blocked: 0 },
    lastSeenAt: null,
  },
  {
    name: 'ops',
    project: 'TaskFlow',
    role: '',
    capabilities: ['read'],
    presence: { state: 'unknown', lastActivityAt: null, detail: null },
    workload: { openTasks: 5, activeTasks: 0, blocked: 0 },
    lastSeenAt: null,
  },
];

const BLOCKERS = [
  {
    id: 4,
    taskId: 7,
    project: 'TaskFlow',
    reason: 'Needs credentials',
    severity: 'high',
    responsible: 'human',
    status: 'open',
    resolution: null,
    createdAt: '2026-12-13T08:00:00.000Z',
    resolvedAt: null,
    ageHours: 3,
    escalatedTo: null,
    escalatedAt: null,
  },
];

// Deliberately oldest-first: the panel must render newest first.
const HISTORY = [
  {
    type: 'blocker.opened',
    at: '2026-12-13T08:00:00.000Z',
    actor: 'dev',
    taskId: 7,
    summary: 'Needs credentials',
  },
  {
    type: 'delivery.accepted',
    at: '2026-12-13T09:00:00.000Z',
    actor: 'boss',
    taskId: 7,
    summary: 'Delivered to dev',
  },
];

const TASKS = [
  { id: 7, title: 'Ship it', assignee: 'dev' },
  { id: 8, title: 'Unassigned work', assignee: null },
];

function stubFetch(overrides: (url: string, init?: RequestInit) => Response | null = () => null) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const handled = overrides(url, init);
    if (handled !== null) return handled;
    if (url === '/api/tasks?project=TaskFlow') return jsonResponse(200, TASKS);
    if (url === '/api/coordination/agents') return jsonResponse(200, { agents: AGENTS, sessionWindow: { truncated: false, limit: 300 } });
    if (url === '/api/coordination/blockers?project=TaskFlow&status=open')
      return jsonResponse(200, BLOCKERS);
    if (url === '/api/coordination/history?project=TaskFlow&limit=20')
      return jsonResponse(200, HISTORY);
    return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const renderDetail = (capabilities: string[]) =>
  render(
    <ProjectDetail
      project="TaskFlow"
      view="coordination"
      phases={['Planning']}
      statuses={['To do']}
      agents={[]}
      lastActivity={{}}
      capabilities={capabilities}
    />,
  );

async function openPanel(capabilities: string[]): Promise<HTMLElement> {
  renderDetail(capabilities);
  return screen.findByRole('region', { name: 'Coordination' });
}

describe('Coordination panel', () => {
  it('renders every agent with role, presence badge, workload and last activity', async () => {
    stubFetch();
    const panel = await openPanel(['read', 'assign']);
    const agents = await within(panel).findByRole('region', { name: 'Coordination agents' });
    await waitFor(() => expect(within(agents).getByText('dev')).toBeTruthy());

    const live = within(agents).getByRole('row', { name: /dev/ });
    expect(within(live).getByText('developer')).toBeTruthy();
    expect(within(live).getByText('idle')).toBeTruthy();
    expect(within(live).getByText('3')).toBeTruthy();
    expect(within(live).getByText(hh('2026-12-13T10:42:00.000Z'))).toBeTruthy();

    const unavailable = within(agents).getByRole('row', { name: /qa/ });
    expect(within(unavailable).getByText('offline')).toBeTruthy();
    // Role and last activity are both absent for this agent.
    expect(within(unavailable).getAllByText('-').length).toBe(2);
    expect(within(unavailable).getByText('0')).toBeTruthy();

    const unknown = within(agents).getByRole('row', { name: /ops/ });
    expect(within(unknown).getByText('unknown')).toBeTruthy();
    expect(within(unknown).getByText('5')).toBeTruthy();
  });

  it('renders the six composed presence states distinctly and states the tracker limits', async () => {
    const states = ['thinking', 'typing', 'working', 'idle', 'offline', 'unknown'] as const;
    const agents = states.map((state, index) => ({
      name: `agent${index}`,
      project: 'TaskFlow',
      role: null,
      capabilities: ['read'],
      presence: { state, lastActivityAt: null, detail: null },
      workload: { openTasks: 0, activeTasks: 0 },
      lastSeenAt: null,
    }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/tasks?project=TaskFlow') return jsonResponse(200, []);
        if (url === '/api/coordination/agents')
          return jsonResponse(200, { agents, sessionWindow: { truncated: false, limit: 300 } });
        if (url.startsWith('/api/coordination/blockers')) return jsonResponse(200, []);
        if (url.startsWith('/api/coordination/history')) return jsonResponse(200, []);
        return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
      }),
    );

    const panel = await openPanel(['read']);
    const table = await within(panel).findByRole('region', { name: 'Coordination agents' });
    await waitFor(() => expect(within(table).getByText('agent0')).toBeTruthy());

    // Every state has its own badge text and its own class.
    const classNames = states.map((state, index) => {
      const row = within(table).getByRole('row', { name: new RegExp(`agent${index}`) });
      return within(row).getByText(state).className;
    });
    expect(classNames).toHaveLength(6);
    expect(new Set(classNames).size).toBe(6);

    // Both limits are stated, not implied.
    expect(within(panel).getByText(/swept at 15 minutes/)).toBeTruthy();
    expect(within(panel).getByText(/events reach the listener/)).toBeTruthy();
  });

  it('renders open blockers with severity, age and responsible party', async () => {
    stubFetch();
    const panel = await openPanel(['read', 'assign']);
    const blockers = await within(panel).findByRole('region', { name: 'Blockers' });
    await waitFor(() => expect(within(blockers).getByText(/#4 task #7/)).toBeTruthy());
    expect(
      within(blockers).getByText(/#4 task #7 - high - 3h old - responsible human/),
    ).toBeTruthy();
    expect(within(blockers).getByText('Needs credentials')).toBeTruthy();
  });

  it('resolves a blocker with the typed resolution', async () => {
    const fetchMock = stubFetch((url, init) => {
      if (url === '/api/coordination/blockers/4/resolve' && init?.method === 'POST')
        return jsonResponse(200, { ...BLOCKERS[0], status: 'resolved', resolution: 'Rotated the token' });
      return null;
    });
    const panel = await openPanel(['read', 'assign']);

    const input = await within(panel).findByLabelText('Resolution for blocker 4');
    fireEvent.change(input, { target: { value: 'Rotated the token' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Resolve blocker 4' }));

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === '/api/coordination/blockers/4/resolve' && init?.method === 'POST',
      );
      expect(post).toBeTruthy();
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({ resolution: 'Rotated the token' });
      expect((post?.[1]?.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    });
    expect(await within(panel).findByText('Blocker #4 resolved.')).toBeTruthy();
  });

  it('escalates a blocker to the project head and to the boss', async () => {
    const fetchMock = stubFetch((url, init) => {
      if (url === '/api/coordination/blockers/4/escalate' && init?.method === 'POST')
        return jsonResponse(200, { blocker: { ...BLOCKERS[0], escalatedTo: 'boss' }, escalation: {} });
      return null;
    });
    const panel = await openPanel(['read', 'plan']);

    fireEvent.click(
      await within(panel).findByRole('button', { name: 'Escalate blocker 4 to project head' }),
    );
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === '/api/coordination/blockers/4/escalate' && init?.method === 'POST',
      );
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({ to: 'project-head' });
    });

    fireEvent.click(within(panel).getByRole('button', { name: 'Escalate blocker 4 to boss' }));
    await waitFor(() => {
      const posts = fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url) === '/api/coordination/blockers/4/escalate' && init?.method === 'POST',
      );
      expect(posts.length).toBe(2);
      expect(JSON.parse(String(posts[1]?.[1]?.body))).toEqual({ to: 'boss' });
    });
  });

  it('delivers the selected assigned task and shows the accepted state and latency', async () => {
    const fetchMock = stubFetch((url, init) => {
      if (url === '/api/tasks/7/deliver' && init?.method === 'POST')
        return jsonResponse(200, {
          id: 1,
          taskId: 7,
          toAgent: 'dev',
          state: 'accepted',
          effectiveState: 'accepted',
          error: null,
          latencyMs: 42,
          createdAt: '2026-12-13T10:00:00.000Z',
        });
      return null;
    });
    const panel = await openPanel(['read', 'assign']);
    const delivery = within(panel).getByRole('region', { name: 'Delivery' });

    const tasks = await within(delivery).findByLabelText('Assigned task to deliver');
    expect(within(delivery).queryByText(/Unassigned work/)).toBeNull();
    fireEvent.change(tasks, { target: { value: '7' } });
    fireEvent.click(within(delivery).getByRole('button', { name: 'Deliver' }));

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/tasks/7/deliver' && init?.method === 'POST',
      );
      expect(post).toBeTruthy();
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({});
    });
    expect(await within(delivery).findByText('Delivery accepted in 42 ms to dev')).toBeTruthy();
  });

  it('shows the error, not a success, when the delivery fails', async () => {
    stubFetch((url, init) => {
      if (url === '/api/tasks/7/deliver' && init?.method === 'POST')
        return jsonResponse(200, {
          id: 2,
          taskId: 7,
          toAgent: 'dev',
          state: 'failed',
          effectiveState: 'failed',
          error: 'Agent is offline',
          latencyMs: 12,
          createdAt: '2026-12-13T10:00:00.000Z',
        });
      return null;
    });
    const panel = await openPanel(['read', 'assign']);
    const delivery = within(panel).getByRole('region', { name: 'Delivery' });

    fireEvent.change(await within(delivery).findByLabelText('Assigned task to deliver'), {
      target: { value: '7' },
    });
    fireEvent.click(within(delivery).getByRole('button', { name: 'Deliver' }));

    expect(await within(delivery).findByText('Agent is offline')).toBeTruthy();
    expect(within(delivery).queryByText(/delivered|accepted/i)).toBeNull();
  });

  it('shows the API error message when the delivery is refused', async () => {
    stubFetch((url, init) => {
      if (url === '/api/tasks/7/deliver' && init?.method === 'POST')
        return jsonResponse(409, {
          error: { code: 'deliver_target_invalid', message: 'Deliver target is not an agent' },
        });
      return null;
    });
    const panel = await openPanel(['read', 'assign']);
    const delivery = within(panel).getByRole('region', { name: 'Delivery' });

    fireEvent.change(await within(delivery).findByLabelText('Assigned task to deliver'), {
      target: { value: '7' },
    });
    fireEvent.click(within(delivery).getByRole('button', { name: 'Deliver' }));

    expect(await within(delivery).findByText('Deliver target is not an agent')).toBeTruthy();
  });

  it('does not offer Done tasks in the delivery picker', async () => {
    stubFetch();
    render(
      <CoordinationPanel
        project="TaskFlow"
        capabilities={['read', 'assign']}
        tasks={[
          { id: 7, title: 'Ship it', assignee: 'dev', status: 'On-going' },
          { id: 9, title: 'Finished work', assignee: 'dev', status: 'Done' },
        ]}
      />,
    );
    const delivery = screen.getByRole('region', { name: 'Delivery' });
    const select = await within(delivery).findByLabelText('Assigned task to deliver');
    await waitFor(() => expect(within(delivery).getByText('#7 Ship it - dev')).toBeTruthy());
    expect(within(delivery).queryByText(/#9 Finished work/)).toBeNull();
  });

  it('shows the terminal refusal when a selected task became Done', async () => {
    stubFetch((url, init) =>
      url === '/api/tasks/7/deliver' && init?.method === 'POST'
        ? jsonResponse(409, {
            error: { code: 'task_terminal', message: 'task 7 is Done and cannot be delivered' },
          })
        : null,
    );
    render(
      <CoordinationPanel
        project="TaskFlow"
        capabilities={['read', 'assign']}
        tasks={[{ id: 7, title: 'Ship it', assignee: 'dev', status: 'On-going' }]}
      />,
    );
    const delivery = screen.getByRole('region', { name: 'Delivery' });
    const select = await within(delivery).findByLabelText('Assigned task to deliver');
    fireEvent.change(select, { target: { value: '7' } });
    fireEvent.click(within(delivery).getByRole('button', { name: 'Deliver' }));
    expect(
      await within(delivery).findByText('task 7 is Done and cannot be delivered'),
    ).toBeTruthy();
    expect(within(delivery).queryByText(/Delivery accepted/)).toBeNull();
  });

  it('shows only the agents of the project, not the whole registry', async () => {
    const outsider = {
      name: 'outsider',
      project: 'Other',
      role: 'developer',
      capabilities: ['read'],
      presence: { state: 'idle', lastActivityAt: null, detail: null },
      workload: { openTasks: 0, activeTasks: 0 },
      lastSeenAt: null,
    };
    stubFetch((url) =>
      url === '/api/coordination/agents' ? jsonResponse(200, { agents: [...AGENTS, outsider], sessionWindow: { truncated: false, limit: 300 } }) : null,
    );
    const panel = await openPanel(['read']);
    const agents = await within(panel).findByRole('region', { name: 'Coordination agents' });
    await waitFor(() => expect(within(agents).getByText('dev')).toBeTruthy());
    expect(within(agents).queryByText('outsider')).toBeNull();
  });

  it('renders history newest first', async () => {
    stubFetch();
    const panel = await openPanel(['read']);
    const history = await within(panel).findByRole('region', { name: 'Coordination history' });
    await waitFor(() =>
      expect(
        within(history).getByText(
          new RegExp(
            `delivery\\.accepted - ${hh('2026-12-13T09:00:00.000Z')} - boss - Delivered to dev`,
          ),
        ),
      ).toBeTruthy(),
    );
    const items = within(history).getAllByRole('listitem');
    expect(items.length).toBe(2);
    expect(items[0]?.textContent).toMatch(/delivery\.accepted/);
    expect(items[0]?.textContent).toContain(hh('2026-12-13T09:00:00.000Z'));
    expect(items[1]?.textContent).toMatch(/blocker\.opened/);
  });

  it('pages newest-first at 20/50/100 and returns to page 1 on a size change', async () => {
    const rows = Array.from({ length: 30 }, (_, index) => ({
      type: 'task_event',
      at: new Date(Date.UTC(2026, 11, 14, 12, 0, 0) - index * 60_000).toISOString(),
      actor: 'human',
      taskId: 1,
      summary: `row ${index + 1}`,
    }));
    const requested: string[] = [];
    stubFetch((url) => {
      if (!url.startsWith('/api/coordination/history')) return null;
      requested.push(url);
      const parsed = new URL(url, 'http://lobby');
      const limit = Number(parsed.searchParams.get('limit'));
      const offset = Number(parsed.searchParams.get('offset') ?? '0');
      return jsonResponse(200, rows.slice(offset, offset + limit));
    });

    const panel = await openPanel(['read']);
    const history = await within(panel).findByRole('region', { name: 'Coordination history' });
    await waitFor(() => expect(within(history).getAllByRole('listitem')).toHaveLength(20));

    // Page 1 is the newest 20; no offset is sent on the first page.
    expect(requested[0]).toBe('/api/coordination/history?project=TaskFlow&limit=20');
    expect(within(history).getAllByRole('listitem')[0]?.textContent).toContain('row 1');
    expect(within(history).getByText('Page 1')).toBeTruthy();
    expect(
      (within(history).getByRole('button', { name: 'Previous history page' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    fireEvent.click(within(history).getByRole('button', { name: 'Next history page' }));
    await waitFor(() => expect(within(history).getAllByRole('listitem')).toHaveLength(10));
    expect(requested.at(-1)).toBe('/api/coordination/history?project=TaskFlow&limit=20&offset=20');
    expect(within(history).getByText('Page 2')).toBeTruthy();
    // A short page means there is nothing after it.
    expect(
      (within(history).getByRole('button', { name: 'Next history page' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    // A page-size change goes back to page 1 and asks for the bigger window.
    fireEvent.change(within(history).getByLabelText('History page size'), {
      target: { value: '50' },
    });
    await waitFor(() => expect(within(history).getAllByRole('listitem')).toHaveLength(30));
    expect(requested.at(-1)).toBe('/api/coordination/history?project=TaskFlow&limit=50');
    expect(within(history).getByText('Page 1')).toBeTruthy();
    expect(within(history).getAllByRole('listitem')[0]?.textContent).toContain('row 1');
  });

  it('All walks 200-row pages through the contract until a short page', async () => {
    const rows = Array.from({ length: 205 }, (_, index) => ({
      type: 'task_event',
      at: new Date(Date.UTC(2026, 11, 14, 12, 0, 0) - index * 60_000).toISOString(),
      actor: 'human',
      taskId: 1,
      summary: `row ${index + 1}`,
    }));
    const requested: string[] = [];
    stubFetch((url) => {
      if (!url.startsWith('/api/coordination/history')) return null;
      requested.push(url);
      const parsed = new URL(url, 'http://lobby');
      const limit = Number(parsed.searchParams.get('limit'));
      const offset = Number(parsed.searchParams.get('offset') ?? '0');
      return jsonResponse(200, rows.slice(offset, offset + limit));
    });

    const panel = await openPanel(['read']);
    const history = await within(panel).findByRole('region', { name: 'Coordination history' });
    fireEvent.change(await within(history).findByLabelText('History page size'), {
      target: { value: 'all' },
    });

    await waitFor(() => expect(within(history).getAllByRole('listitem')).toHaveLength(205));
    // Two bounded requests, never one unbounded one.
    expect(requested).toEqual([
      '/api/coordination/history?project=TaskFlow&limit=20',
      '/api/coordination/history?project=TaskFlow&limit=200',
      '/api/coordination/history?project=TaskFlow&limit=200&offset=200',
    ]);
    // Every row is reachable: the newest and the row past the first page.
    const rendered = within(history).getAllByRole('listitem');
    expect(rendered[0]?.textContent).toContain('row 1');
    expect(rendered[204]?.textContent).toContain('row 205');
    expect(within(history).queryByText(/^Page /)).toBeNull();
  });

  it('shows each empty state', async () => {
    stubFetch((url) => {
      if (url === '/api/tasks?project=TaskFlow') return jsonResponse(200, []);
      if (url === '/api/coordination/agents') return jsonResponse(200, { agents: [], sessionWindow: { truncated: false, limit: 300 } });
      if (url === '/api/coordination/blockers?project=TaskFlow&status=open') return jsonResponse(200, []);
      if (url === '/api/coordination/history?project=TaskFlow&limit=20') return jsonResponse(200, []);
      return null;
    });
    const panel = await openPanel(['read', 'assign']);

    expect(await within(panel).findByText('No agents visible.')).toBeTruthy();
    expect(await within(panel).findByText('No open blockers.')).toBeTruthy();
    expect(await within(panel).findByText('No assigned tasks.')).toBeTruthy();
    expect(await within(panel).findByText('No coordination activity yet.')).toBeTruthy();
  });

  it('shows the no-access state without read and fetches no coordination data', async () => {
    const fetchMock = stubFetch();
    const panel = await openPanel([]);
    expect(within(panel).getByText('No coordination access for this caller.')).toBeTruthy();
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).startsWith('/api/coordination/')),
    ).toBe(false);
  });

  it('hides resolve, escalate and deliver controls without assign or plan', async () => {
    stubFetch();
    const panel = await openPanel(['read']);
    await waitFor(() => expect(within(panel).getByText('dev')).toBeTruthy());

    expect(within(panel).queryByLabelText('Resolution for blocker 4')).toBeNull();
    expect(within(panel).queryByRole('button', { name: /Escalate blocker/ })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Deliver' })).toBeNull();
    // The read-only rows still render.
    expect(within(panel).getByText('Needs credentials')).toBeTruthy();
  });

  it('renders an API error message in the failing section', async () => {
    stubFetch((url) => {
      if (url === '/api/coordination/blockers?project=TaskFlow&status=open')
        return jsonResponse(503, {
          error: { code: 'store_unavailable', message: 'Coordination store unavailable' },
        });
      return null;
    });
    const panel = await openPanel(['read']);
    expect(await within(panel).findByText('Coordination store unavailable')).toBeTruthy();
    // Other sections still load.
    expect(await within(panel).findByText('dev')).toBeTruthy();
  });
});
