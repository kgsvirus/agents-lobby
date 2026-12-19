// @vitest-environment jsdom
// ALL portfolio view: cross-project summary, clickable project cards, a
// needs-attention list sorted oldest first, no project-scoped tabs, and the
// #77 event-driven presence reused (one SSE stream, one roster fetch).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../src/App';
import type { CoordinationAgent } from '../src/lib/coordination';
import type { TaskListItem } from '../src/lib/tasks';
import { FakeEventSource } from './fake-event-source';

beforeEach(() => {
  FakeEventSource.instances.length = 0;
  vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));
});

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

const PHASES = ['Planning', 'Requirements', 'System Design', 'Implementation plan', 'Implementation', 'Testing', 'Deployment', 'Maintenance'];
const STATUSES = ['To do', 'On-going', 'Ready for testing', 'Testing', 'For approval', 'Done'];

const AGENTS: CoordinationAgent[] = [
  {
    name: 'Mani',
    project: 'Alpha',
    role: 'developer',
    capabilities: ['read'],
    presence: { state: 'working', lastActivityAt: '2026-12-15T02:10:00.000Z', detail: null },
    workload: { openTasks: 2, activeTasks: 1 },
    lastSeenAt: '2026-12-15T02:10:00.000Z',
  },
  {
    name: 'Nia',
    project: 'Alpha',
    role: 'qa-reviewer',
    capabilities: ['read'],
    presence: { state: 'idle', lastActivityAt: '2026-12-15T01:00:00.000Z', detail: null },
    workload: { openTasks: 0, activeTasks: 0 },
    lastSeenAt: '2026-12-15T01:00:00.000Z',
  },
  {
    name: 'Quill',
    project: 'Beta',
    role: 'developer',
    capabilities: ['read'],
    presence: { state: 'offline', lastActivityAt: null, detail: null },
    workload: { openTasks: 0, activeTasks: 0 },
    lastSeenAt: null,
  },
  {
    name: 'Rhea',
    project: 'Beta',
    role: 'qa-reviewer',
    capabilities: ['read'],
    presence: { state: 'idle', lastActivityAt: null, detail: null },
    workload: { openTasks: 0, activeTasks: 0 },
    lastSeenAt: null,
  },
];

const task = (over: Partial<TaskListItem> = {}): TaskListItem => ({
  id: 1,
  project: 'Alpha',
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
  approval: { revision: 1, implementation_ref_norm: '', decision: null, bypass_kind: null },
  created_at: '2026-12-14T00:00:00.000Z',
  updated_at: '2026-12-14T00:00:00.000Z',
  blocked_by: [],
  ...over,
});

const ALPHA_TASKS: TaskListItem[] = [
  task({
    id: 1,
    project: 'Alpha',
    title: 'Old unclaimed Alpha',
    status: 'To do',
    assignee: null,
    created_at: '2026-12-13T00:00:00.000Z',
  }),
  task({
    id: 2,
    project: 'Alpha',
    title: 'Sprint work',
    status: 'On-going',
    assignee: 'Mani',
    backlog_item: {
      id: 2,
      number: 2,
      title: 'Sprint work',
      sprint: { id: 20, number: 20, name: 'Sprint 20', status: 'active' },
    },
    backlog_item_id: 2,
  }),
  task({
    id: 3,
    project: 'Alpha',
    title: 'Sprint done',
    status: 'Done',
    assignee: 'Mani',
    backlog_item: {
      id: 3,
      number: 3,
      title: 'Sprint done',
      sprint: { id: 20, number: 20, name: 'Sprint 20', status: 'active' },
    },
    backlog_item_id: 3,
  }),
  task({ id: 4, project: 'Alpha', title: 'Ready queue', status: 'Ready for testing', assignee: 'Nia' }),
  task({ id: 5, project: 'Alpha', title: 'Approval queue', status: 'For approval', assignee: null }),
];

const BETA_TASKS: TaskListItem[] = [
  task({
    id: 10,
    project: 'Beta',
    title: 'Unclaimed Beta',
    status: 'To do',
    assignee: null,
    created_at: '2026-12-15T08:00:00.000Z',
  }),
  task({ id: 11, project: 'Beta', title: 'Beta done', status: 'Done', assignee: 'Quill' }),
];

const REPORT = {
  generated_at: '2026-12-15T10:00:00.000Z',
  projects: [
    {
      project: 'Alpha',
      backlog: {
        total: 5,
        open: 2,
        ready: 1,
        done: 1,
        dropped: 0,
        linked_to_tasks: 5,
        with_incomplete_linked_tasks: 4,
        scheduled_now: 2,
        carried_ever: 0,
      },
      active_sprint: { number: 20, name: 'Sprint 20' },
      tasks: {
        total: 5,
        by_status: {
          'To do': 1,
          'On-going': 1,
          'Ready for testing': 1,
          Testing: 0,
          'For approval': 1,
          Done: 1,
        },
        unassigned: 2,
      },
      blocked: 0,
      review_queue: 1,
      approvals: 1,
      last_activity: '2026-12-15T02:10:00.000Z',
    },
    {
      project: 'Beta',
      backlog: {
        total: 2,
        open: 1,
        ready: 0,
        done: 1,
        dropped: 0,
        linked_to_tasks: 2,
        with_incomplete_linked_tasks: 1,
        scheduled_now: 0,
        carried_ever: 0,
      },
      active_sprint: null,
      tasks: {
        total: 2,
        by_status: {
          'To do': 1,
          'On-going': 0,
          'Ready for testing': 0,
          Testing: 0,
          'For approval': 0,
          Done: 1,
        },
        unassigned: 1,
      },
      blocked: 0,
      review_queue: 0,
      approvals: 0,
      last_activity: '2026-12-14T22:00:00.000Z',
    },
  ],
  gaps: [],
};

const BLOCKER_OLDER = {
  id: 7,
  taskId: 2,
  project: 'Alpha',
  reason: 'Older blocker Alpha',
  severity: 'high',
  responsible: 'Mani',
  raisedBy: 'Mani',
  raisedByKind: 'agent',
  status: 'open',
  resolution: null,
  createdAt: '2026-12-14T09:00:00.000Z',
  resolvedAt: null,
  escalatedTo: 'boss',
  escalatedAt: '2026-12-14T10:00:00.000Z',
  ageHours: 25,
};

const BLOCKER_NEWER = {
  id: 8,
  taskId: 10,
  project: 'Beta',
  reason: 'Newer blocker Beta',
  severity: 'low',
  responsible: 'Quill',
  raisedBy: 'Quill',
  raisedByKind: 'agent',
  status: 'open',
  resolution: null,
  createdAt: '2026-12-15T09:00:00.000Z',
  resolvedAt: null,
  escalatedTo: null,
  escalatedAt: null,
  ageHours: 1,
};

const COORDINATION_PORTFOLIO = {
  projects: [
    { name: 'Alpha', tasks: { open: 4, active: 2, blocked: 1 }, agents: [] },
    { name: 'Beta', tasks: { open: 1, active: 0, blocked: 1 }, agents: [] },
  ],
  openBlockers: [BLOCKER_OLDER, BLOCKER_NEWER],
  pendingHandoffs: [],
  deliveries: { accepted: 0, failed: 0, acked: 0, processed: 0 },
  conflicts: [],
};

function stubPortfolioFetch() {
  const fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/projects')
      return jsonResponse(200, [
        { id: 1, name: 'Alpha', path: 'C:/x/Alpha' },
        { id: 2, name: 'Beta', path: 'C:/x/Beta' },
      ]);
    if (url === '/api/agents') return jsonResponse(200, []);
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
      return jsonResponse(200, {
        agents: AGENTS,
        sessionWindow: { truncated: false, limit: 300 },
      });
    if (url === '/api/reporting/portfolio') return jsonResponse(200, REPORT);
    if (url === '/api/coordination/portfolio') return jsonResponse(200, COORDINATION_PORTFOLIO);
    if (url === '/api/tasks?project=Alpha') return jsonResponse(200, ALPHA_TASKS);
    if (url === '/api/tasks?project=Beta') return jsonResponse(200, BETA_TASKS);
    if (url.startsWith('/api/coordination/blockers')) return jsonResponse(200, []);
    if (url.startsWith('/api/coordination/history')) return jsonResponse(200, []);
    if (url.startsWith('/api/backlog?')) return jsonResponse(200, []);
    if (url.startsWith('/api/sprints?')) return jsonResponse(200, []);
    return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('ALL portfolio view', () => {
  it('shows the cross-project summary, project cards, and the oldest-first attention list without project tabs', async () => {
    const fetchMock = stubPortfolioFetch();
    render(<App />);
    fireEvent.click(screen.getByLabelText('Projects'));

    const portfolio = await screen.findByRole('region', { name: 'Portfolio' });
    const alphaCard = await within(portfolio).findByRole('button', { name: 'Open Alpha' });
    const betaCard = within(portfolio).getByRole('button', { name: 'Open Beta' });
    expect(alphaCard).toBeTruthy();
    expect(betaCard).toBeTruthy();

    // Summary line: projects, agent presence counts, open items, oldest unclaimed.
    expect(within(portfolio).getByText(/2 projects/i)).toBeTruthy();
    expect(within(portfolio).getByText(/1 working/i)).toBeTruthy();
    expect(within(portfolio).getByText(/2 idle/i)).toBeTruthy();
    expect(within(portfolio).getByText(/1 offline/i)).toBeTruthy();
    expect(within(portfolio).getByText(/5 open items/i)).toBeTruthy();
    const oldest = within(portfolio).getByText(/oldest unclaimed/i);
    expect(oldest.textContent).toContain('Old unclaimed Alpha');

    // Cards: clickable, with last activity, presence dots, active sprint
    // done/total, open items and the two queues, blockers/escalations.
    const alpha = within(portfolio).getByRole('button', { name: 'Open Alpha' });
    expect(within(alpha).getByText('Alpha')).toBeTruthy();
    expect(within(alpha).getByText(/Sprint 20/)).toBeTruthy();
    expect(within(alpha).getByText('1/2')).toBeTruthy();
    expect(within(alpha).getByText(/4 open items/i)).toBeTruthy();
    expect(within(alpha).getByText(/1 For approval/i)).toBeTruthy();
    expect(within(alpha).getByText(/1 Ready for testing/i)).toBeTruthy();
    expect(within(alpha).getByText(/1 blocker/i)).toBeTruthy();
    expect(within(alpha).getByText(/1 escalation/i)).toBeTruthy();
    expect(within(alpha).getByLabelText('Mani: working')).toBeTruthy();
    expect(within(alpha).getByLabelText('Nia: idle')).toBeTruthy();

    const beta = within(portfolio).getByRole('button', { name: 'Open Beta' });
    expect(within(beta).getByText(/No active sprint/i)).toBeTruthy();
    expect(within(beta).getByText(/1 open items/i)).toBeTruthy();
    expect(within(beta).getByText(/0 For approval/i)).toBeTruthy();
    expect(within(beta).getByText(/0 Ready for testing/i)).toBeTruthy();
    expect(within(beta).getByText(/1 blocker/i)).toBeTruthy();
    expect(within(beta).getByText(/0 escalations/i)).toBeTruthy();
    expect(within(beta).getByLabelText('Quill: offline')).toBeTruthy();

    // Needs-attention list sorted oldest first across projects.
    const attention = within(portfolio).getByRole('list', { name: 'Needs attention' });
    const rows = within(attention).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Older blocker Alpha');
    expect(rows[0]!.textContent).toContain('Alpha');
    expect(rows[1]!.textContent).toContain('Newer blocker Beta');
    expect(rows[1]!.textContent).toContain('Beta');

    // No five project-scoped view tabs exist for ALL.
    for (const label of ['Flowboard', 'Backlog', 'Sprints', 'Coordination', 'Reports']) {
      expect(screen.queryByRole('button', { name: label })).toBeNull();
    }

    // One app-level SSE stream plus the Projects floating-chat overlay stream
    // and the closed Metrics stream (D54 default landing), and one roster fetch
    // on entering Projects.
    expect(FakeEventSource.instances).toHaveLength(3);
    const rosterCalls = () =>
      fetchMock.mock.calls.filter(([url]) => String(url) === '/api/coordination/agents').length;
    expect(rosterCalls()).toBe(1);

    // Presence stays event-driven from the shared typing frames (the app-level
    // stream is the last one created).
    act(() => {
      FakeEventSource.instances[2]!.emit(
        'typing',
        JSON.stringify({ name: 'Quill', phase: 'typing' }),
      );
    });
    await waitFor(() => expect(within(beta).getByLabelText('Quill: typing')).toBeTruthy());
    expect(within(portfolio).getByText(/2 working/i)).toBeTruthy();
    expect(within(portfolio).getByText(/0 offline/i)).toBeTruthy();
    expect(FakeEventSource.instances).toHaveLength(3);
    expect(rosterCalls()).toBe(1);

    // Clicking a card opens that project (tabs are project-scoped).
    fireEvent.click(alpha);
    expect(await screen.findByRole('button', { name: 'Flowboard' })).toBeTruthy();
    expect(await screen.findByText('Old unclaimed Alpha')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Portfolio' })).toBeNull();
  });
});
