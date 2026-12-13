// @vitest-environment jsdom
// Reports view inside the Projects workspace: overview, active sprint, history,
// review/retro, approval audit, activity (with "not recorded") and gaps.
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

const REPORT = {
  project: 'TaskFlow',
  backlog: {
    total: 6,
    open: 2,
    ready: 2,
    done: 1,
    dropped: 1,
    linked_to_tasks: 2,
    with_incomplete_linked_tasks: 1,
    scheduled_now: 1,
    carried_ever: 1,
  },
  active_sprint: {
    id: 3,
    number: 3,
    name: 'Sprint Three',
    goal: 'g',
    start_date: null,
    end_date: null,
    started_at: 't',
    open_items: 1,
    linked_tasks: 1,
    linked_tasks_done: 0,
  },
  sprints: [
    {
      id: 3,
      number: 3,
      name: 'Sprint Three',
      goal: 'g',
      status: 'active',
      start_date: null,
      end_date: null,
      started_at: 't',
      ended_at: null,
      planned_dates: { start_date: null, end_date: null },
      actual_timestamps: { started_at: 't', ended_at: null },
      outcomes: { completed: 0, carried: 0, dropped: 0 },
      open_memberships: 1,
      carryover_to: null,
      review: null,
      retrospective: null,
    },
    {
      id: 1,
      number: 1,
      name: 'Sprint One',
      goal: 'g',
      status: 'completed',
      start_date: null,
      end_date: null,
      started_at: 't',
      ended_at: 't',
      planned_dates: { start_date: null, end_date: null },
      actual_timestamps: { started_at: 't', ended_at: 't' },
      outcomes: { completed: 1, carried: 1, dropped: 0 },
      open_memberships: 0,
      carryover_to: { id: 2, number: 2 },
      review: { present: true, review_date: '2026-12-05', participants: ['human', 'qa'] },
      retrospective: { present: true },
    },
  ],
  review_history: [
    {
      sprint_id: 1,
      number: 1,
      name: 'Sprint One',
      review: {
        id: 1,
        outcome: 'shipped',
        completed_summary: 'all',
        incomplete_summary: 'none',
        stakeholder_feedback: 'good',
        review_date: '2026-12-05',
        participants: ['human', 'qa'],
        author: 'human',
        created_at: 't',
      },
      retrospective: {
        id: 1,
        went_well: 'focus',
        did_not_go_well: 'latency',
        author: 'human',
        created_at: 't',
      },
      actions: [
        {
          id: 1,
          text: 'Improve tests',
          owner: 'qa',
          status: 'done',
          backlog_item_id: 6,
          backlog_item: { number: 6, title: 'Improve tests' },
          created_by: 'human',
          created_at: 't',
          updated_at: 't',
        },
      ],
    },
  ],
  approvals: [
    {
      id: 2,
      task_id: 1,
      task_title: 'Task A',
      revision: 2,
      decision: 'approved',
      bypass_kind: null,
      actor: 'qa',
      actor_kind: 'agent',
      ts: 't',
      bypass_authorization_id: null,
      human_authorizer: null,
      boss_actor: null,
      settled: true,
      superseded_by: null,
    },
  ],
  authorizations: [
    {
      id: 1,
      task_id: 1,
      revision: 1,
      authorized_by: 'human',
      authorized_boss: 'boss',
      reason: 'emergency',
      authorized_at: 't',
      expires_at: 't2',
      terminal_kind: 'consumed',
      terminal_at: 't',
      consumed_approval_id: 2,
      expired_now: false,
    },
  ],
  activity: [
    {
      ts: '2026-12-05T10:00:00.000Z',
      kind: 'task_created',
      actor: 'human',
      actor_kind: 'human',
      target: { type: 'task', id: 1, label: '#1 Task A' },
      project: 'TaskFlow',
    },
    {
      ts: '2026-12-05T09:00:00.000Z',
      kind: 'sprint_started',
      actor: null,
      actor_kind: null,
      target: { type: 'sprint', id: 1, label: '#1 Sprint One' },
      project: 'TaskFlow',
    },
  ],
  operations: {
    tasks: { total: 2, by_status: { 'To do': 1, 'For approval': 1 }, unassigned: 1 },
    blocked: [
      {
        id: 9,
        title: 'Blocked task',
        status: 'To do',
        assignee: null,
        blocked_by: [{ id: 8, status: 'To do', gate_status: 'Done' }],
      },
    ],
    review_queue: [
      {
        id: 1,
        title: 'Task A',
        assignee: 'dev',
        revision: 2,
        implementation_ref: 'abc',
        updated_at: 't',
      },
    ],
    stale: [
      {
        id: 7,
        title: 'Old task',
        status: 'On-going',
        assignee: 'dev',
        updated_at: 't',
        age_days: 9,
      },
    ],
    stale_after_days: 7,
  },
  metrics: {
    min_sample: 3,
    cycle_time: { sample: 4, sufficient: true, median_ms: 612000, mean_ms: 620000, min_ms: 600000, max_ms: 660000 },
    lead_time: { sample: 1, sufficient: false, median_ms: 900000, mean_ms: 900000, min_ms: 900000, max_ms: 900000 },
    review_turnaround: { sample: 0, sufficient: false, median_ms: null, mean_ms: null, min_ms: null, max_ms: null },
    blocker_duration: { sample: 0, sufficient: false, median_ms: null, mean_ms: null, min_ms: null, max_ms: null },
    delivery_to_ack: { sample: 0, sufficient: false, median_ms: null, mean_ms: null, min_ms: null, max_ms: null },
    delivery_to_processed: { sample: 1, sufficient: false, median_ms: 93700, mean_ms: 93700, min_ms: 93700, max_ms: 93700 },
    handoff_turnaround: { sample: 0, sufficient: false, median_ms: null, mean_ms: null, min_ms: null, max_ms: null },
    commitment: { sprints: 1, sufficient: false, committed: 2, completed: 1, carried: 1, dropped: 0, completion_rate: 0.5 },
    definitions: { cycle_time: 'On-going to Done.' },
    exclusions: ['Incomplete records contribute nothing.'],
  },
  gaps: ['Backlog ready transitions store no actor.'],
};

function stubFetch(overrides: (url: string, init?: RequestInit) => Response | null = () => null) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const handled = overrides(url, init);
    if (handled !== null) return handled;
    if (url === '/api/tasks?project=TaskFlow&phase=0') return jsonResponse(200, []);
    if (url === '/api/reporting/portfolio')
      return jsonResponse(200, {
        generated_at: 't',
        projects: [
          {
            project: 'TaskFlow',
            backlog: REPORT.backlog,
            active_sprint: { number: 3, name: 'Sprint Three' },
            tasks: { total: 2, by_status: { 'To do': 1 }, unassigned: 1 },
            blocked: 1,
            review_queue: 1,
            approvals: 1,
            last_activity: '2026-12-05T10:00:00.000Z',
          },
        ],
        gaps: [],
      });
    if (url === '/api/reporting/scrums?project=TaskFlow') return jsonResponse(200, REPORT);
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
      agents={[]}
      lastActivity={{}}
      capabilities={capabilities}
    />,
  );

async function openReports(capabilities: string[]): Promise<HTMLElement> {
  renderDetail(capabilities);
  fireEvent.click(screen.getByRole('button', { name: 'Reports' }));
  const panel = await screen.findByRole('region', { name: 'Reports' });
  await waitFor(() => expect(within(panel).getByRole('region', { name: 'Overview' })).toBeTruthy());
  return panel;
}

describe('Reports panel', () => {
  it('renders overview, active sprint, history, audit and activity', async () => {
    stubFetch();
    const panel = await openReports(['read', 'plan']);
    const overview = within(panel).getByRole('region', { name: 'Overview' });
    expect(within(overview).getByText(/6 items · 2 open · 2 ready · 1 done · 1 dropped/)).toBeTruthy();
    expect(within(overview).getByText(/1 carried ever/)).toBeTruthy();

    expect(within(panel).getByText(/Active sprint/)).toBeTruthy();
    expect(within(panel).getByText(/#3 Sprint Three · 1 open items · 0\/1 linked tasks Done/)).toBeTruthy();
    expect(within(panel).getByText(/#1 Sprint One · completed · 1 completed · 1 carried · 0 dropped/)).toBeTruthy();
    expect(within(panel).getByText(/carried over to #2/)).toBeTruthy();

    expect(within(panel).getByText(/Review: shipped · all \/ none · participants human, qa/)).toBeTruthy();
    expect(within(panel).getByText(/Retro: focus \/ latency/)).toBeTruthy();
    expect(within(panel).getByText(/Improve tests · qa · done · backlog #6 Improve tests/)).toBeTruthy();

    expect(within(panel).getByText(/#1 Task A · r2 · approved/)).toBeTruthy();
    expect(within(panel).getByText(/#1 task #1 · r1 · human authorized boss/)).toBeTruthy();

    const activity = within(panel).getByRole('region', { name: 'Activity' });
    expect(within(activity).getByText(/task_created · human · #1 Task A/)).toBeTruthy();
    expect(within(activity).getByText(/sprint_started · actor not recorded · #1 Sprint One/)).toBeTruthy();

    expect(within(panel).getByText('Backlog ready transitions store no actor.')).toBeTruthy();
  });

  it('shows historical metrics with the sample instead of an average when data is thin', async () => {
    stubFetch();
    const panel = await openReports(['read']);

    const metrics = within(panel).getByRole('region', { name: 'Metrics' });
    expect(within(metrics).getByText(/median 10m 12s/)).toBeTruthy();
    expect(within(metrics).getByText(/n=4/)).toBeTruthy();
    expect(within(metrics).getAllByText(/insufficient data: n=1, needs 3/).length).toBeGreaterThan(0);
    expect(within(metrics).getAllByText(/no recorded intervals/).length).toBeGreaterThan(0);
    expect(
      within(metrics).getByText(
        /1 of 2 items completed across 1 sprint\(s\) - insufficient data: 1 of 3 sprints/,
      ),
    ).toBeTruthy();

    const portfolio = within(panel).getByRole('region', { name: 'Portfolio' });
    expect(within(portfolio).queryByText(/no reliable presence signal/)).toBeNull();
    expect(within(portfolio).getByText(/each project Coordination panel shows presence/)).toBeTruthy();
  });

  it('shows the distinct empty states', async () => {
    const empty = {
      ...REPORT,
      backlog: {
        total: 0,
        open: 0,
        ready: 0,
        done: 0,
        dropped: 0,
        linked_to_tasks: 0,
        with_incomplete_linked_tasks: 0,
        scheduled_now: 0,
        carried_ever: 0,
      },
      active_sprint: null,
      sprints: [],
      review_history: [],
      approvals: [],
      authorizations: [],
      activity: [],
    };
    stubFetch((url) =>
      url === '/api/reporting/scrums?project=TaskFlow' ? jsonResponse(200, empty) : null,
    );
    const panel = await openReports(['read']);
    expect(within(panel).getByText('No active sprint.')).toBeTruthy();
    expect(within(panel).getByText('No sprints yet.')).toBeTruthy();
    expect(within(panel).getByText('No history.')).toBeTruthy();
    expect(within(panel).getByText('No approval or bypass records.')).toBeTruthy();
    expect(within(panel).getByText('No recorded activity.')).toBeTruthy();
  });

  it('shows the no-access state without read and fetches nothing', async () => {
    const fetchMock = stubFetch();
    renderDetail([]);
    fireEvent.click(screen.getByRole('button', { name: 'Reports' }));
    const panel = await screen.findByRole('region', { name: 'Reports' });
    expect(within(panel).getByText('No report access for this caller.')).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('/api/reporting/'))).toBe(false);
  });
});

describe('Reports panel - operations and portfolio', () => {
  it('shows task operations and the portfolio summary', async () => {
    stubFetch();
    const panel = await openReports(['read', 'plan']);
    const operations = within(panel).getByRole('region', { name: 'Operations' });
    expect(within(operations).getByText(/Blocked #9 Blocked task/)).toBeTruthy();
    expect(within(operations).getByText(/Review #1 Task A/)).toBeTruthy();
    expect(within(operations).getByText(/Stale #7 Old task/)).toBeTruthy();
    expect(within(operations).getByText(/1 unassigned/)).toBeTruthy();

    const portfolio = within(panel).getByRole('region', { name: 'Portfolio' });
    expect(within(portfolio).getByText(/TaskFlow/)).toBeTruthy();
    expect(within(portfolio).getByText(/each project Coordination panel shows presence/)).toBeTruthy();
  });
});
