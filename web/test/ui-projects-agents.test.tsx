// @vitest-environment jsdom
// Projects UI/UX 2: the sidebar lists each project's agents, the five view
// tabs move into the main view, and presence is event-driven from the one
// app-level /api/events stream with one /api/coordination/agents fetch on
// project selection and on reconnect (no polling interval).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../src/App';
import { ProjectsNav } from '../src/components/ProjectsSidebar';
import { ProjectDetail } from '../src/components/ProjectDetail';
import { hh } from '../src/lib/api';
import type { CoordinationAgent } from '../src/lib/coordination';
import type { TaskListItem } from '../src/lib/tasks';
import { FakeEventSource } from './fake-event-source';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const AGENTS: CoordinationAgent[] = [
  {
    name: 'Mani',
    project: 'TaskFlow',
    role: 'developer',
    capabilities: ['read'],
    presence: { state: 'working', lastActivityAt: '2026-12-15T02:14:00.000Z', detail: null },
    workload: { openTasks: 2, activeTasks: 1 },
    lastSeenAt: '2026-12-15T02:14:00.000Z',
  },
  {
    name: 'Nia',
    project: 'TaskFlow',
    role: 'qa-reviewer',
    capabilities: ['read'],
    presence: { state: 'idle', lastActivityAt: '2026-12-15T01:58:00.000Z', detail: null },
    workload: { openTasks: 0, activeTasks: 0 },
    lastSeenAt: '2026-12-15T01:58:00.000Z',
  },
  {
    name: 'Other',
    project: 'ImmigApp',
    role: 'developer',
    capabilities: ['read'],
    presence: { state: 'offline', lastActivityAt: null, detail: null },
    workload: { openTasks: 0, activeTasks: 0 },
    lastSeenAt: null,
  },
];

const PHASES = ['Planning', 'Requirements', 'System Design', 'Implementation plan', 'Implementation', 'Testing', 'Deployment', 'Maintenance'];
const STATUSES = ['To do', 'On-going', 'Ready for testing', 'Testing', 'For approval', 'Done'];

const jsonResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

const task = (over: Partial<TaskListItem> = {}): TaskListItem => ({
  id: 1,
  project: 'TaskFlow',
  phase: 0,
  title: 'Spec the board',
  description: null,
  assignee: 'Mani',
  status: 'To do',
  tag: null,
  backlog_item_id: 1,
  backlog_item: null,
  revision: 1,
  implementation_ref: null,
  implementation_ref_norm: '',
  board_scope: 'active',
  approval: { revision: 1, implementation_ref_norm: '', decision: null, bypass_kind: null },
  created_at: '2026-12-07T10:00:00.000Z',
  updated_at: '2026-12-07T10:00:00.000Z',
  blocked_by: [],
  ...over,
});

function appFetch(agentsPayload: CoordinationAgent[] = AGENTS) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/projects')
      return jsonResponse(200, [{ id: 1, name: 'TaskFlow', path: 'C:/x/TaskFlow' }]);
    if (url === '/api/agents') return jsonResponse(200, [{ name: 'Mani', project: 'TaskFlow' }]);
    if (url === '/api/last-activity') return jsonResponse(200, {});
    if (url === '/api/messages' || url.startsWith('/api/messages?'))
      return jsonResponse(200, { messages: [], hasMore: false });
    if (url === '/api/tasks/meta')
      return jsonResponse(200, {
        phases: PHASES,
        statuses: STATUSES,
        tags: [],
        capabilities: ['read', 'plan'],
      });
    if (url === '/api/tasks/counts') return jsonResponse(200, {});
    if (url === '/api/coordination/agents')
      return jsonResponse(200, { agents: agentsPayload, sessionWindow: { truncated: false, limit: 300 } });
    if (url.startsWith('/api/coordination/blockers')) return jsonResponse(200, []);
    if (url.startsWith('/api/coordination/history')) return jsonResponse(200, []);
    if (url === '/api/tasks?project=TaskFlow')
      return jsonResponse(200, [
        task({ id: 1, title: 'Active board card', status: 'On-going', board_scope: 'active' }),
        task({ id: 2, title: 'Unscheduled backlog row', status: 'To do', board_scope: null }),
        task({ id: 3, title: 'Done card', status: 'Done', board_scope: 'active' }),
      ]);
    if (url.startsWith('/api/backlog?'))
      return jsonResponse(200, [
        { id: 1, created_at: '2026-12-10T00:00:00.000Z' },
        { id: 2, created_at: '2026-12-10T00:00:00.000Z' },
        { id: 3, created_at: '2026-12-10T00:00:00.000Z' },
      ]);
    if (url.startsWith('/api/sprints?')) return jsonResponse(200, []);
    if (url === '/api/projects/available') return jsonResponse(200, []);
    return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url} ${init?.method ?? ''}` } });
  });
}

const agentsCalls = (fetchMock: ReturnType<typeof vi.fn>): number =>
  fetchMock.mock.calls.filter(([url]) => String(url) === '/api/coordination/agents').length;

describe('ProjectsNav agent list', () => {
  it('shows the project count line and the project agents under an expanded project, with no view buttons', () => {
    render(
      <ProjectsNav
        projects={['TaskFlow', 'ImmigApp']}
        agents={AGENTS}
        selected="TaskFlow"
        expanded={new Set(['TaskFlow'])}
        onToggleExpand={() => {}}
        onSelectProject={() => {}}
        onAddProject={() => {}}
      />,
    );

    expect(screen.getByText(/2 agents - last activity/)).toBeTruthy();
    const list = screen.getByRole('list', { name: 'TaskFlow agents' });
    expect(within(list).getByText('Mani')).toBeTruthy();
    expect(within(list).getByText('developer')).toBeTruthy();
    expect(within(list).getByText('working')).toBeTruthy();
    expect(within(list).getByText(hh('2026-12-15T02:14:00.000Z'))).toBeTruthy();
    expect(within(list).getByText('Nia')).toBeTruthy();
    expect(within(list).getByText('qa-reviewer')).toBeTruthy();
    expect(within(list).getByText('idle')).toBeTruthy();
    // Scoped to the project.
    expect(within(list).queryByText('Other')).toBeNull();

    // The five old sidebar view buttons are gone; views live in the main view.
    for (const label of ['Flowboard', 'Backlog', 'Sprints', 'Coordination', 'Reports']) {
      expect(screen.queryByRole('button', { name: label })).toBeNull();
    }
  });

  it('hides the agent list until the project is expanded', () => {
    render(
      <ProjectsNav
        projects={['TaskFlow']}
        agents={AGENTS}
        selected={null}
        expanded={new Set()}
        onToggleExpand={() => {}}
        onSelectProject={() => {}}
        onAddProject={() => {}}
      />,
    );
    expect(screen.queryByRole('list', { name: 'TaskFlow agents' })).toBeNull();
    expect(screen.queryByText('Mani')).toBeNull();
    expect(screen.getByLabelText('Expand TaskFlow')).toBeTruthy();
  });
});

describe('ProjectDetail main-view tabs', () => {
  const renderDetail = (props: Partial<React.ComponentProps<typeof ProjectDetail>> = {}) =>
    render(
      <ProjectDetail
        project="TaskFlow"
        phases={PHASES}
        statuses={STATUSES}
        agents={[]}
        lastActivity={{}}
        capabilities={['read', 'plan']}
        {...props}
      />,
    );

  it('removes the project title and four metric cards, and carries the five tabs in order', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/tasks?project=TaskFlow') {
          return jsonResponse(200, [
            task({ id: 1, title: 'Active card', status: 'On-going', board_scope: 'active' }),
            task({ id: 2, title: 'Open backlog row', status: 'To do', board_scope: null }),
            task({ id: 3, title: 'Done item', status: 'Done', board_scope: 'carried' }),
            task({ id: 4, title: 'Another open row', status: 'Testing', board_scope: null }),
          ]);
        }
        if (url.startsWith('/api/backlog?')) {
          return jsonResponse(
            200,
            Array.from({ length: 3 }, (_, index) => ({
              id: index + 1,
              created_at: `2026-12-1${index}T00:00:00.000Z`,
            })),
          );
        }
        if (url === '/api/sprints?project=TaskFlow') {
          return jsonResponse(200, [{ id: 1 }, { id: 2 }]);
        }
        return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
      }),
    );
    const onViewChange = vi.fn();
    renderDetail({ view: 'flowboard', onViewChange });

    expect(await screen.findByText('Active card')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'TaskFlow' })).toBeNull();
    for (const label of ['Agents', 'Phases', 'Work items', 'Last activity']) {
      expect(screen.queryByText(label)).toBeNull();
    }
    expect(screen.queryByText(/2 agents - last activity/)).toBeNull();

    const tabs = ['Flowboard', 'Backlog', 'Sprints', 'Coordination', 'Reports'];
    const group = screen.getByRole('group', { name: 'Project views' });
    const rendered = within(group)
      .getAllByRole('button')
      .map((button) => button.textContent?.replace(/\d+/g, '').trim());
    expect(rendered).toEqual(tabs);
    expect(screen.getByRole('button', { name: 'Flowboard' }).getAttribute('aria-current')).toBe('page');
    for (const label of ['Backlog', 'Sprints', 'Coordination', 'Reports']) {
      expect(screen.getByRole('button', { name: label }).getAttribute('aria-current')).toBeNull();
    }
    // Counts: Flowboard = cards currently shown (active + carried = 2),
    // Backlog = default Open backlog total (3); Sprints = total sprints (2).
    expect(screen.getByRole('button', { name: 'Flowboard' }).textContent).toMatch(/2/);
    expect(screen.getByRole('button', { name: 'Backlog' }).textContent).toMatch(/3/);
    expect(screen.getByRole('button', { name: 'Sprints' }).textContent).toMatch(/2/);
    expect(
      within(screen.getByRole('button', { name: 'Sprints' })).getByTitle('2 sprints'),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Backlog' }));
    expect(onViewChange).toHaveBeenCalledWith('backlog');
  });

  it('switches the visible view when a tab is clicked (uncontrolled fallback)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/tasks?project=TaskFlow') return jsonResponse(200, [task({ id: 1, title: 'Board card' })]);
        if (url.startsWith('/api/backlog?')) return jsonResponse(200, []);
        return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
      }),
    );
    renderDetail({ view: 'flowboard' });
    expect(await screen.findByText('Board card')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Backlog' }));
    expect(await screen.findByRole('region', { name: 'Backlog' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Backlog' }).getAttribute('aria-current')).toBe('page');
    expect(screen.queryByText('Board card')).toBeNull();
  });
});

describe('App event-driven presence', () => {
  beforeEach(() => {
    FakeEventSource.instances.length = 0;
    vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));
  });

  it('uses one stream, fetches agents on selection and reconnect, and updates sidebar and panel from typing frames', async () => {
    let payload = AGENTS;
    const fetchMock = appFetch(payload);
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/coordination/agents')
        return jsonResponse(200, { agents: payload, sessionWindow: { truncated: false, limit: 300 } });
      return appFetch(AGENTS)(url, init);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    fireEvent.click(screen.getByLabelText('Projects'));
    fireEvent.click(await screen.findByText('TaskFlow'));

    const list = await screen.findByRole('list', { name: 'TaskFlow agents' });
    expect(within(list).getByText('Mani')).toBeTruthy();
    expect(within(list).getByText('developer')).toBeTruthy();
    expect(within(list).getByText('working')).toBeTruthy();
    expect(within(list).getByText('Nia')).toBeTruthy();
    expect(within(list).getByText('qa-reviewer')).toBeTruthy();
    expect(within(list).getByText('idle')).toBeTruthy();
    expect(await screen.findByText('Active board card')).toBeTruthy();

    // One app-level /api/events subscription plus the Projects floating-chat
    // overlay stream and the closed Metrics stream (D54 default landing), and
    // one roster fetch on selection. The app stream is the last one created.
    expect(FakeEventSource.instances).toHaveLength(3);
    const eventSource = FakeEventSource.instances[2]!;
    expect(agentsCalls(fetchMock)).toBe(1);
    expect(screen.getByRole('button', { name: 'Flowboard' }).getAttribute('aria-current')).toBe('page');

    // The main-view tabs share the same state; the Coordination panel uses the
    // same roster (no second agents fetch).
    fireEvent.click(screen.getByRole('button', { name: 'Coordination' }));
    expect(await screen.findByRole('region', { name: 'Coordination' })).toBeTruthy();
    expect(agentsCalls(fetchMock)).toBe(1);

    const maniRow = () => within(list).getByText('Mani').closest('li')!;
    expect(maniRow().getAttribute('data-presence')).toBe('working');
    act(() => {
      eventSource.emit('typing', JSON.stringify({ name: 'Mani', phase: 'typing' }));
    });
    await waitFor(() => expect(maniRow().getAttribute('data-presence')).toBe('typing'));
    expect(within(list).getByText('typing')).toBeTruthy();

    act(() => {
      eventSource.emit('typing', JSON.stringify({ name: 'Mani', phase: null }));
    });
    await waitFor(() => expect(maniRow().getAttribute('data-presence')).toBe('idle'));

    // A reconnect reopens the stream and refetches the roster exactly once.
    payload = AGENTS.map((agent) =>
      agent.name === 'Nia' ? { ...agent, presence: { ...agent.presence, state: 'working' as const } } : agent,
    );
    act(() => eventSource.open());
    await waitFor(() => expect(agentsCalls(fetchMock)).toBe(2));
    await waitFor(() =>
      expect(within(list).getByText('Nia').closest('li')!.getAttribute('data-presence')).toBe('working'),
    );
    expect(FakeEventSource.instances).toHaveLength(3);
  });

  it('keeps task.* frames on the app stream and refreshes the board', async () => {
    const fetchMock = appFetch();
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    fireEvent.click(screen.getByLabelText('Projects'));
    fireEvent.click(await screen.findByText('TaskFlow'));
    expect(await screen.findByText('Active board card')).toBeTruthy();
    expect(FakeEventSource.instances).toHaveLength(3);
    const taskCalls = () =>
      fetchMock.mock.calls.filter(([url]) => String(url) === '/api/tasks?project=TaskFlow').length;
    const before = taskCalls();
    act(() => FakeEventSource.instances[2]!.emit('task.moved', '{}'));
    await waitFor(() => expect(taskCalls()).toBe(before + 1));
    expect(FakeEventSource.instances).toHaveLength(3);
  });
});
