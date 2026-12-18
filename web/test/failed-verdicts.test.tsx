// @vitest-environment jsdom
// Read-only failed-verdict count on a work item card: visible only when > 0,
// without changing any existing approval control.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { FlowBoard } from '../src/components/FlowBoard';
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

const PHASES = ['Planning', 'Requirements', 'System Design', 'Implementation plan', 'Implementation', 'Testing', 'Deployment', 'Maintenance'];
const STATUSES = ['To do', 'On-going', 'Ready for testing', 'Testing', 'For approval', 'Done'];

const item = (over: Partial<TaskListItem> = {}): TaskListItem => ({
  id: 1,
  project: 'TaskFlow',
  phase: 4,
  title: 'Card',
  description: null,
  assignee: null,
  status: 'On-going',
  tag: null,
  backlog_item_id: null,
  backlog_item: null,
  revision: 1,
  implementation_ref: null,
  implementation_ref_norm: '',
  approval: { revision: 1, implementation_ref_norm: '', decision: null, bypass_kind: null },
  created_at: '2026-12-10T00:00:00.000Z',
  updated_at: '2026-12-10T00:00:00.000Z',
  blocked_by: [],
  ...over,
});

const renderBoard = (items: TaskListItem[]) =>
  render(
    <FlowBoard
      phases={PHASES}
      phaseFilter={null}
      onPhaseFilter={() => {}}
      statuses={STATUSES}
      items={items}
      project="TaskFlow"
      capabilities={['read', 'approve']}
    />,
  );

describe('FlowBoard failed-verdict count', () => {
  it('shows the derived count only when greater than zero and keeps controls unchanged', () => {
    const { rerender } = renderBoard([
      item({ id: 1, title: 'Clean card', failed_verdicts: 0 }),
      item({ id: 2, title: 'Rework card', failed_verdicts: 2 }),
    ]);

    const clean = screen.getByText('Clean card').parentElement as HTMLElement;
    const rework = screen.getByText('Rework card').parentElement as HTMLElement;
    expect(within(clean).queryByText(/Failed verdicts/i)).toBeNull();
    expect(within(clean).getByText('Approval: none - revision 1')).toBeTruthy();
    expect(within(rework).getByText('Failed verdicts: 2')).toBeTruthy();
    expect(within(rework).getByText('Approval: none - revision 1')).toBeTruthy();
    expect(within(rework).getByRole('button', { name: 'Review approvals Rework card' })).toBeTruthy();

    // Older payloads without the optional field render unchanged.
    rerender(
      <FlowBoard
        phases={PHASES}
        phaseFilter={null}
        onPhaseFilter={() => {}}
        statuses={STATUSES}
        items={[item({ id: 3, title: 'Legacy card' })]}
        project="TaskFlow"
        capabilities={['read', 'approve']}
      />,
    );
    const legacy = screen.getByText('Legacy card').parentElement as HTMLElement;
    expect(within(legacy).queryByText(/Failed verdicts/i)).toBeNull();
  });

  it('shows the count inside the approval panel without duplicating it on the card', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/tasks/2/approvals') {
          return jsonResponse(200, {
            task_id: 2,
            revision: 1,
            implementation_ref: null,
            implementation_ref_norm: '',
            caller_kind: 'human',
            latest_for_pair: null,
            latest_overall: null,
            approvals: [],
            authorizations: [],
          });
        }
        return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
      }),
    );
    renderBoard([item({ id: 2, title: 'Rework card', failed_verdicts: 2 })]);
    expect(screen.getAllByText('Failed verdicts: 2')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Review approvals Rework card' }));
    const panel = await screen.findByRole('region', { name: 'Approvals for Rework card' });
    expect(within(panel).getByText('Failed verdicts: 2')).toBeTruthy();
    expect(screen.getAllByText('Failed verdicts: 2')).toHaveLength(1);
  });
});
