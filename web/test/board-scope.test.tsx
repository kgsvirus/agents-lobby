// @vitest-environment jsdom
// Board scope (Workflow 1:1 T5): active sprint cards plus carried cards until
// the next sprint starts, nothing from an unstarted sprint, each card once.
// The Coordination view carries the status-derived review and testing queues.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { FlowBoard } from '../src/components/FlowBoard';
import { CoordinationPanel } from '../src/components/CoordinationPanel';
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

const STATUSES = ['To do', 'On-going', 'Ready for testing', 'Testing', 'For approval', 'Done'];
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

const item = (over: Partial<TaskListItem> = {}): TaskListItem => ({
  id: 1,
  project: 'TaskFlow',
  phase: 4,
  title: 'Work item',
  description: null,
  assignee: 'dev',
  assignee_role: 'developer',
  status: 'To do',
  tag: null,
  backlog_item_id: null,
  backlog_item: null,
  revision: 1,
  implementation_ref: null,
  implementation_ref_norm: '',
  handoff_note: null,
  approval: { revision: 1, implementation_ref_norm: '', decision: null, bypass_kind: null },
  created_at: '2026-12-10T00:00:00.000Z',
  updated_at: '2026-12-10T00:00:00.000Z',
  blocked_by: [],
  ...over,
});

const sprintLink = (id: number, status: string) => ({
  id: 10 + id,
  number: id,
  title: `Backlog ${id}`,
  sprint: { id: 10 + id, number: id, name: `Sprint ${id}`, status },
});

describe('board scope', () => {
  it('lists active and carried items once and hides unstarted and stale items', () => {
    render(
      <FlowBoard
        phases={PHASES}
        phaseFilter={null}
        onPhaseFilter={() => {}}
        statuses={STATUSES}
        project="TaskFlow"
        items={[
          item({
            id: 1,
            title: 'Active work',
            board_scope: 'active',
            backlog_item_id: 1,
            backlog_item: sprintLink(1, 'active'),
          }),
          item({
            id: 2,
            title: 'Carried work',
            board_scope: 'carried',
            backlog_item_id: 2,
            backlog_item: sprintLink(2, 'planned'),
          }),
          item({
            id: 3,
            title: 'Unstarted work',
            board_scope: null,
            backlog_item_id: 3,
            backlog_item: sprintLink(3, 'planned'),
          }),
          item({
            id: 4,
            title: 'Finished work',
            board_scope: null,
            backlog_item_id: 4,
            backlog_item: sprintLink(4, 'completed'),
          }),
        ]}
      />,
    );

    expect(screen.getByText('Active work')).toBeTruthy();
    expect(screen.getByText('Carried work')).toBeTruthy();
    expect(screen.getAllByText('Carried work')).toHaveLength(1);
    expect(screen.queryByText('Unstarted work')).toBeNull();
    expect(screen.queryByText('Finished work')).toBeNull();
    expect(screen.getByText('2 items')).toBeTruthy();
  });

  it('shows the For approval review queue from status and the QA testing queue', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/coordination/agents')
        return jsonResponse(200, { agents: [], sessionWindow: { truncated: false, limit: 300 } });
      if (url === '/api/coordination/blockers?project=TaskFlow&status=open')
        return jsonResponse(200, []);
      if (url === '/api/coordination/history?project=TaskFlow&limit=20')
        return jsonResponse(200, []);
      return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <CoordinationPanel
        project="TaskFlow"
        capabilities={['read', 'assign']}
        tasks={[
          { id: 1, title: 'Awaiting signature', assignee: null, status: 'For approval' },
          {
            id: 2,
            title: 'Assigned but still awaiting',
            assignee: 'someone',
            assignee_role: 'developer',
            status: 'For approval',
          },
          {
            id: 3,
            title: 'Ready for QA',
            assignee: 'qa',
            assignee_role: 'qa-reviewer',
            status: 'Ready for testing',
          },
          { id: 4, title: 'Developer work', assignee: 'dev', status: 'On-going' },
        ]}
      />,
    );

    const review = screen.getByRole('region', { name: 'Review queue' });
    expect(within(review).getByText(/Awaiting signature/)).toBeTruthy();
    expect(within(review).getByText(/Assigned but still awaiting/)).toBeTruthy();
    expect(within(review).queryByText(/Ready for QA/)).toBeNull();

    const testing = screen.getByRole('region', { name: 'Testing queue' });
    expect(within(testing).getByText(/Ready for QA/)).toBeTruthy();
    expect(within(testing).getByText(/qa-reviewer/)).toBeTruthy();
    expect(within(testing).queryByText(/Developer work/)).toBeNull();
  });
});
