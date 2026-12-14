// @vitest-environment jsdom
// Projects list: project rows carry the chevron, phases hang under them; the
// board renders the task API, never a seed.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../src/App';
import { ProjectsNav } from '../src/components/ProjectsSidebar';
import { ProjectDetail } from '../src/components/ProjectDetail';
import type { Agent } from '../src/lib/api';
import type { CoordinationAgent } from '../src/lib/coordination';
import type { TaskListItem } from '../src/lib/tasks';
import { FakeEventSource } from './fake-event-source';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const AGENTS: Agent[] = [
  { name: 'greg', project: 'TaskFlow' },
  { name: 'ruben', project: 'TaskFlow' },
];

const COORD_AGENTS: CoordinationAgent[] = [
  {
    name: 'greg',
    project: 'TaskFlow',
    role: 'developer',
    capabilities: ['read'],
    presence: { state: 'working', lastActivityAt: '2026-12-15T02:14:00.000Z', detail: null },
    workload: { openTasks: 1, activeTasks: 1 },
    lastSeenAt: '2026-12-15T02:14:00.000Z',
  },
  {
    name: 'ruben',
    project: 'TaskFlow',
    role: 'qa-reviewer',
    capabilities: ['read'],
    presence: { state: 'idle', lastActivityAt: null, detail: null },
    workload: { openTasks: 0, activeTasks: 0 },
    lastSeenAt: null,
  },
];

const PHASES = [
  'Planning',
  'Requirements',
  'System Design',
  'Implementation plan',
  'Implementation',
  'Testing',
  'Deployment',
  'Maintenance',
];

const STATUSES = ['To do', 'On-going', 'Ready for testing', 'Testing', 'For approval', 'Done'];

const COUNTS = {
  phases: [2, 0, 0, 0, 0, 0, 0, 1],
  statuses: { 'To do': 2, Done: 1 },
};

const jsonResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

// App-wide reads answered with empty successes so only the route under test
// can fail.
const appRoutes = (url: string): Response | null => {
  if (url.startsWith('/api/messages')) return jsonResponse(200, { messages: [], hasMore: false });
  if (url === '/api/agents') return jsonResponse(200, []);
  if (url === '/api/last-activity') return jsonResponse(200, {});
  if (url === '/api/tasks/meta')
    return jsonResponse(200, { phases: [], statuses: [], tags: [], capabilities: [] });
  if (url === '/api/tasks/counts') return jsonResponse(200, {});
  if (url === '/api/coordination/agents')
    return jsonResponse(200, { agents: [], sessionWindow: { truncated: false, limit: 300 } });
  return null;
};

const task = (over: Partial<TaskListItem> = {}): TaskListItem => ({
  id: 1,
  project: 'TaskFlow',
  phase: 0,
  title: 'Spec the board',
  description: null,
  assignee: 'greg',
  status: 'To do',
  tag: { id: 1, name: 'spec' },
  backlog_item_id: null,
  backlog_item: null,
  revision: 1,
  implementation_ref: null,
  implementation_ref_norm: '',
  approval: { revision: 1, implementation_ref_norm: '', decision: null, bypass_kind: null },
  created_at: '2026-12-07T10:00:00.000Z',
  updated_at: '2026-12-07T10:00:00.000Z',
  blocked_by: [],
  ...over,
});

const stubTasks = (items: TaskListItem[], project = 'TaskFlow') =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url === `/api/tasks?project=${project}`
        ? jsonResponse(200, items)
        : jsonResponse(404, { error: { code: 'not_found', message: 'unexpected url' } }),
    ),
  );

const detail = (props: Partial<React.ComponentProps<typeof ProjectDetail>> = {}) => (
  <ProjectDetail
    project="TaskFlow"
    phases={PHASES}
    statuses={STATUSES}
    counts={COUNTS}
    agents={AGENTS}
    lastActivity={{}}
    {...props}
  />
);

const renderDetail = (props: Partial<React.ComponentProps<typeof ProjectDetail>> = {}) =>
  render(detail(props));

const renderNav = (props: Partial<React.ComponentProps<typeof ProjectsNav>> = {}) =>
  render(
    <ProjectsNav
      projects={['TaskFlow', 'ImmigApp']}
      agents={COORD_AGENTS}
      selected={null}
      expanded={new Set<string>()}
      onToggleExpand={() => {}}
      onSelectProject={() => {}}
      onAddProject={() => {}}
      {...props}
    />,
  );

describe('ProjectsNav', () => {
  it('lists every project and hides the agents until expanded', () => {
    renderNav();
    expect(screen.getByText('TaskFlow')).toBeTruthy();
    expect(screen.getByText('ImmigApp')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'TaskFlow agents' })).toBeNull();
    expect(screen.getByLabelText('Expand TaskFlow')).toBeTruthy();
  });

  it('shows the project agents under an expanded project and no view buttons', () => {
    renderNav({ selected: 'TaskFlow', expanded: new Set(['TaskFlow']) });
    const list = screen.getByRole('list', { name: 'TaskFlow agents' });
    expect(within(list).getByText('greg')).toBeTruthy();
    expect(within(list).getByText('developer')).toBeTruthy();
    expect(within(list).getByText('working')).toBeTruthy();
    expect(within(list).getByText('ruben')).toBeTruthy();
    expect(within(list).getByText('qa-reviewer')).toBeTruthy();
    expect(within(list).getByText('idle')).toBeTruthy();
    for (const label of ['Flowboard', 'Coordination', 'Backlog', 'Sprints', 'Reports']) {
      expect(screen.queryByRole('button', { name: label })).toBeNull();
    }
  });

  it('selects a project for the flowboard', () => {
    const onSelectProject = vi.fn();
    renderNav({ expanded: new Set(['TaskFlow']), onSelectProject });
    fireEvent.click(screen.getByText('TaskFlow'));
    expect(onSelectProject).toHaveBeenCalledWith('TaskFlow');
  });

  it('filters project names only, not phases', () => {
    renderNav({ expanded: new Set(['TaskFlow', 'ImmigApp']) });
    const search = screen.getByPlaceholderText('Search projects...');
    fireEvent.change(search, { target: { value: 'immig' } });
    expect(screen.getByText('ImmigApp')).toBeTruthy();
    expect(screen.queryByText('TaskFlow')).toBeNull();
    // A phase name is no longer a match.
    fireEvent.change(search, { target: { value: 'planning' } });
    expect(screen.getByText('No matches.')).toBeTruthy();
  });

  it('reports the chevron state through aria-expanded', () => {
    renderNav({ expanded: new Set(['TaskFlow']) });
    expect(screen.getByLabelText('Collapse TaskFlow').getAttribute('aria-expanded')).toBe('true');
  });

  it('says "No matches" when a search finds nothing', () => {
    renderNav();
    fireEvent.change(screen.getByPlaceholderText('Search projects...'), {
      target: { value: 'zzzz' },
    });
    expect(screen.getByText('No matches.')).toBeTruthy();
  });

  it('says the projects could not be loaded when the read failed', () => {
    renderNav({ projects: [], agents: [], error: true });
    expect(screen.getByText(/load projects/i)).toBeTruthy();
    expect(screen.queryByText('No projects found.')).toBeNull();
  });
});
describe('App projects sidebar', () => {
  it('renders registered projects from the API, not folder names', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/projects') {
        return jsonResponse(200, [{ id: 1, name: 'Registry Only', path: 'C:/x/Registry Only' }]);
      }
      if (url === '/api/local-projects') {
        return jsonResponse(200, ['TaskFlow', 'TaskFlow-main-integration']);
      }
      return jsonResponse(404, { error: { code: 'not_found', message: 'unexpected url' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));

    render(<App />);
    fireEvent.click(screen.getByLabelText('Projects'));

    expect(await screen.findByText('Registry Only')).toBeTruthy();
    expect(screen.queryByText('TaskFlow-main-integration')).toBeNull();
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain('/api/local-projects');
  });

  it('offers Manage projects from the sidebar header with no project selected', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const handled = appRoutes(url);
        if (handled !== null) return handled;
        if (url === '/api/projects') return jsonResponse(200, []);
        if (url === '/api/projects/available')
          return jsonResponse(200, [{ name: 'ImmigApp', path: 'C:/x/ImmigApp' }]);
        return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
      }),
    );
    vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));

    render(<App />);
    fireEvent.click(screen.getByLabelText('Projects'));

    // Zero projects and nothing selected: the detail header is not rendered,
    // so this control comes from the sidebar header.
    expect(await screen.findByText('No projects found.')).toBeTruthy();

    // The registry count belongs to the ALL row, not the sidebar header.
    const allRow = screen.getByText('Every project on this machine').closest('button') as HTMLElement;
    expect(within(allRow).getByText('0')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Manage projects' }));

    const available = await screen.findByRole('region', { name: 'Available' });
    expect(within(available).getByText('ImmigApp')).toBeTruthy();
  });

  it('clears the projects failure banner after a successful add', async () => {
    let reads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const handled = appRoutes(url);
        if (handled !== null) return handled;
        if (url === '/api/projects') {
          if (init?.method === 'POST')
            return jsonResponse(201, { id: 2, name: 'ImmigApp', path: 'C:/x/ImmigApp' });
          reads += 1;
          // The first read fails; the dialog's own read and the refresh after
          // the add succeed.
          return reads === 1
            ? jsonResponse(500, { error: { code: 'down', message: 'down' } })
            : jsonResponse(200, reads === 2 ? [] : [{ id: 2, name: 'ImmigApp', path: 'C:/x/ImmigApp' }]);
        }
        if (url === '/api/projects/available')
          return jsonResponse(200, [{ name: 'ImmigApp', path: 'C:/x/ImmigApp' }]);
        return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
      }),
    );
    vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));

    render(<App />);
    fireEvent.click(screen.getByLabelText('Projects'));

    expect(await screen.findByText(/Can't reach the lobby API/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Manage projects' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add ImmigApp' }));

    // refreshProjects succeeded, so the projects flag is cleared.
    await waitFor(() => expect(screen.queryByText(/Can't reach the lobby API/)).toBeNull());
    expect(reads).toBe(3);
  });

  it('drops a selection that left the registry', async () => {
    let projects = [{ id: 1, name: 'TaskFlow', path: 'C:/x/TaskFlow' }];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const handled = appRoutes(url);
        if (handled !== null) return handled;
        if (url === '/api/projects') return jsonResponse(200, projects);
        if (url === '/api/projects/available') return jsonResponse(200, []);
        if (url === '/api/projects/1' && init?.method === 'DELETE') {
          projects = [];
          return jsonResponse(204, undefined);
        }
        if (url.startsWith('/api/tasks?')) return jsonResponse(200, []);
        return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
      }),
    );
    vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));

    render(<App />);
    fireEvent.click(screen.getByLabelText('Projects'));
    fireEvent.click(await screen.findByText('TaskFlow'));
    expect(screen.queryByText('Select a project')).toBeNull();

    // Adding a project is global: the sidebar header control opens the dialog.
    fireEvent.click(screen.getByRole('button', { name: 'Manage projects' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove TaskFlow' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    // The refreshed registry dropped the project: the board returns to the
    // placeholder instead of rendering a project that left the sidebar.
    expect(await screen.findByText('Select a project')).toBeTruthy();
  });

  it('switches the main view from the main-view tabs, without the project header or metrics', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/projects')
          return jsonResponse(200, [{ id: 1, name: 'TaskFlow', path: 'C:/x/TaskFlow' }]);
        if (url === '/api/agents') return jsonResponse(200, AGENTS);
        if (url === '/api/last-activity') return jsonResponse(200, {});
        if (url === '/api/tasks/meta')
          return jsonResponse(200, {
            phases: PHASES,
            statuses: STATUSES,
            tags: [],
            capabilities: ['read', 'plan'],
          });
        if (url === '/api/tasks/counts')
          return jsonResponse(200, { TaskFlow: COUNTS });
        if (url === '/api/tasks?project=TaskFlow')
          return jsonResponse(200, [task({ id: 1, title: 'Board card' })]);
        if (url.startsWith('/api/backlog?')) return jsonResponse(200, []);
        if (url.startsWith('/api/sprints?')) return jsonResponse(200, []);
        if (url === '/api/coordination/agents')
          return jsonResponse(200, {
            agents: COORD_AGENTS,
            sessionWindow: { truncated: false, limit: 300 },
          });
        return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
      }),
    );
    vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));

    render(<App />);
    fireEvent.click(screen.getByLabelText('Projects'));
    fireEvent.click(await screen.findByText('TaskFlow'));

    // Selecting the project opens its flowboard; the main-view tabs carry the
    // navigation and the old title/metrics are gone.
    expect(await screen.findByText('Board card')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Flowboard' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(screen.queryByRole('heading', { name: 'TaskFlow' })).toBeNull();
    for (const label of ['Agents', 'Phases', 'Work items', 'Last activity']) {
      expect(screen.queryByText(label)).toBeNull();
    }

    fireEvent.click(screen.getByRole('button', { name: 'Backlog' }));
    expect(await screen.findByRole('region', { name: 'Backlog' })).toBeTruthy();
    expect(screen.queryByText('Board card')).toBeNull();
    expect(screen.getByRole('button', { name: 'Backlog' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(screen.queryByRole('heading', { name: 'TaskFlow' })).toBeNull();
    expect(screen.queryByText('Work items')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Flowboard' }));
    expect(await screen.findByText('Board card')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Backlog' })).toBeNull();
  });

  it('shows the phase crumb only when the board phase is not All', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/projects')
          return jsonResponse(200, [{ id: 1, name: 'TaskFlow', path: 'C:/x/TaskFlow' }]);
        if (url === '/api/agents') return jsonResponse(200, AGENTS);
        if (url === '/api/last-activity') return jsonResponse(200, {});
        if (url === '/api/tasks/meta')
          return jsonResponse(200, {
            phases: PHASES,
            statuses: STATUSES,
            tags: [],
            capabilities: ['read'],
          });
        if (url === '/api/tasks/counts') return jsonResponse(200, { TaskFlow: COUNTS });
        if (url === '/api/tasks?project=TaskFlow')
          return jsonResponse(200, [task({ id: 1, title: 'Planning card', phase: 0 })]);
        return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
      }),
    );
    vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));

    render(<App />);
    fireEvent.click(screen.getByLabelText('Projects'));
    fireEvent.click(await screen.findByText('TaskFlow'));

    expect(await screen.findByText('Planning card')).toBeTruthy();
    // Phase All: no phase segment in the breadcrumb.
    expect(screen.queryByText('Phase 1')).toBeNull();

    fireEvent.change(screen.getByLabelText('Phase filter'), { target: { value: '1' } });
    expect(await screen.findByText('Phase 2')).toBeTruthy();
    expect(screen.queryByText('Planning card')).toBeNull();
  });
});

describe('ProjectDetail', () => {
  it('removes the project header and metrics and offers the five main-view tabs', () => {
    stubTasks([]);
    renderDetail();

    // Adding a project is global, not scoped to the selected project, so the
    // only entry point is the sidebar header.
    expect(screen.queryByRole('button', { name: 'Manage projects' })).toBeNull();
    expect(screen.queryByText('Add agent')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open folder' })).toBeNull();
    // The old project title, count line and four metric cards are gone.
    expect(screen.queryByRole('heading', { name: 'TaskFlow' })).toBeNull();
    expect(screen.queryByText(/2 agents - last activity/)).toBeNull();
    for (const label of ['Agents', 'Phases', 'Work items', 'Last activity']) {
      expect(screen.queryByText(label)).toBeNull();
    }
    // The five tabs live above the main view content.
    for (const label of ['Flowboard', 'Coordination', 'Backlog', 'Sprints', 'Reports']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }
    expect(screen.getByRole('button', { name: 'Flowboard' }).getAttribute('aria-current')).toBe(
      'page',
    );
  });

  it('shows exactly the selected view from the tabs and only that view', async () => {
    for (const [view, region] of [
      ['backlog', 'Backlog'],
      ['sprints', 'Sprints'],
      ['reports', 'Reports'],
      ['coordination', 'Coordination'],
    ] as const) {
      cleanup();
      const fetchMock = vi.fn(async (url: string) => {
        if (url === '/api/tasks?project=TaskFlow') return jsonResponse(200, []);
        if (url === '/api/coordination/agents')
          return jsonResponse(200, {
            agents: [],
            sessionWindow: { truncated: false, limit: 300 },
          });
        if (url.startsWith('/api/backlog?')) return jsonResponse(200, []);
        if (url.startsWith('/api/sprints?')) return jsonResponse(200, []);
        if (url.startsWith('/api/coordination/')) return jsonResponse(200, []);
        if (url.startsWith('/api/reporting/')) return jsonResponse(200, {});
        return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
      });
      vi.stubGlobal('fetch', fetchMock);
      renderDetail({ view });
      expect(await screen.findByRole('region', { name: region })).toBeTruthy();
      // No project header or metric cards on any view.
      expect(screen.queryByRole('heading', { name: 'TaskFlow' })).toBeNull();
      for (const label of ['Agents', 'Phases', 'Work items', 'Last activity']) {
        expect(screen.queryByText(label)).toBeNull();
      }
      // And only that view is mounted.
      if (view !== 'backlog') expect(screen.queryByRole('region', { name: 'Backlog' })).toBeNull();
    }
    cleanup();
    stubTasks([task({ id: 1, title: 'Board card' })]);
    renderDetail();
    expect(await screen.findByText('Board card')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Backlog' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Sprints' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Reports' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Coordination' })).toBeNull();
  });

  it('renders the board from the API, not the seed', async () => {
    stubTasks([
      task({ id: 1, title: 'Define the agent registry contract' }),
      task({ id: 2, title: 'Session re-bind runbook', status: 'Done', assignee: null }),
    ]);
    renderDetail();

    expect(await screen.findByText('Define the agent registry contract')).toBeTruthy();
    expect(screen.getByText('Session re-bind runbook')).toBeTruthy();
    expect(screen.getByText('2 items')).toBeTruthy();
    // The seeded sample badge and titles are gone.
    expect(screen.queryByText('sample')).toBeNull();
    expect(screen.queryByText('Markdown rendering in bubbles')).toBeNull();
    // The old Work items metric is gone with the metric strip.
    expect(screen.queryByText('Work items')).toBeNull();
  });

  it('shows Blocked by 2 on a card with two unsatisfied dependencies', async () => {
    stubTasks([
      task({
        id: 9,
        title: 'Wire the gate',
        blocked_by: [
          { id: 1, status: 'To do', gate_status: 'Done' },
          { id: 2, status: 'Testing', gate_status: 'Done' },
        ],
      }),
    ]);
    renderDetail();

    expect(await screen.findByText('Blocked by 2')).toBeTruthy();
  });

  it('shows the offline banner when the task list read fails, and recovers on Retry', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(jsonResponse(200, [task({ id: 5, title: 'Back after retry' })]));
    vi.stubGlobal('fetch', fetchMock);
    renderDetail();

    expect(await screen.findByText(/Can't reach the lobby API/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Back after retry')).toBeTruthy();
  });

  it('refetches on a version bump without blanking the board', async () => {
    let resolveSecond: (value: Response) => void = () => {};
    const second = new Promise<Response>((resolve) => {
      resolveSecond = resolve;
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, [task({ id: 1, title: 'Before the event' })]))
      .mockReturnValueOnce(second);
    vi.stubGlobal('fetch', fetchMock);
    const { rerender } = renderDetail({ version: 0 });

    expect(await screen.findByText('Before the event')).toBeTruthy();

    rerender(detail({ version: 1 }));

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe('/api/tasks?project=TaskFlow');
    // The old cards stay on screen until the fresh list lands.
    expect(screen.getByText('Before the event')).toBeTruthy();

    await act(async () => {
      resolveSecond(jsonResponse(200, [task({ id: 2, title: 'After the event' })]));
    });

    expect(await screen.findByText('After the event')).toBeTruthy();
    expect(screen.queryByText('Before the event')).toBeNull();
  });

  it('keeps the last cards and shows the banner when a live refetch fails', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, [task({ id: 1, title: 'Survives the failure' })]))
      .mockRejectedValueOnce(new Error('offline'));
    vi.stubGlobal('fetch', fetchMock);
    const { rerender } = renderDetail({ version: 0 });

    expect(await screen.findByText('Survives the failure')).toBeTruthy();

    rerender(detail({ version: 1 }));

    expect(await screen.findByText(/Can't reach the lobby API/)).toBeTruthy();
    expect(screen.getByText('Survives the failure')).toBeTruthy();
  });

  it('shows one banner for a total outage, and its Retry refetches the list', async () => {
    // The project list read succeeds so the board is reachable; every other
    // read (agents, meta, counts, the task list) fails with it.
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/projects')
        return jsonResponse(200, [{ id: 1, name: 'TaskFlow', path: 'C:/x/TaskFlow' }]);
      return jsonResponse(500, { error: { code: 'down', message: 'down' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));
    const listUrl = '/api/tasks?project=TaskFlow';
    const listCalls = () => fetchMock.mock.calls.filter(([u]) => u === listUrl).length;

    render(<App />);
    fireEvent.click(screen.getByLabelText('Projects'));
    fireEvent.click(await screen.findByText('TaskFlow'));

    expect(await screen.findByText(/Can't reach the lobby API/)).toBeTruthy();
    // The app-wide banner is the only one: the detail-level failure line is
    // suppressed while it is showing.
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);

    await waitFor(() => expect(listCalls()).toBe(1));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    // One click covers the meta/counts reads and the visible board list.
    await waitFor(() => expect(listCalls()).toBe(2));
  });
});
