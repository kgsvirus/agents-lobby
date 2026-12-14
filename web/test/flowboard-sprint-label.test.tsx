// @vitest-environment jsdom
// Flow board header names the sprint the board is showing, derived from the
// item payload (no extra fetch): active sprint, carried-only, or empty.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { FlowBoard } from '../src/components/FlowBoard';
import type { TaskListItem } from '../src/lib/tasks';

afterEach(cleanup);

const PHASES = ['Planning', 'Requirements', 'System Design', 'Implementation plan', 'Implementation', 'Testing', 'Deployment', 'Maintenance'];
const STATUSES = ['To do', 'On-going', 'Ready for testing', 'Testing', 'For approval', 'Done'];

const item = (over: Partial<TaskListItem> = {}): TaskListItem => ({
  id: 1,
  project: 'TaskFlow',
  phase: 0,
  title: 'Card',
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
  created_at: '2026-12-10T00:00:00.000Z',
  updated_at: '2026-12-10T00:00:00.000Z',
  blocked_by: [],
  ...over,
});

const sprintLink = (
  id: number,
  status: string,
  number = id,
  name = `Sprint ${id} name`,
): TaskListItem['backlog_item'] => ({
  id,
  number: id,
  title: `Item ${id}`,
  sprint: { id: 100 + id, number, name, status },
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
    />,
  );

describe('FlowBoard sprint label', () => {
  it('names the active sprint from the item payload', () => {
    renderBoard([
      item({
        id: 1,
        title: 'Sprint card',
        board_scope: 'active',
        backlog_item_id: 1,
        backlog_item: sprintLink(1, 'active', 20, 'Portfolio and filters'),
      }),
    ]);
    const label = screen.getByText('Sprint 20 - Portfolio and filters');
    expect(label).toBeTruthy();
    expect(label.className).toContain('truncate');
    expect(label.className).toContain('whitespace-nowrap');
    expect(label.getAttribute('title')).toBe('Sprint 20 - Portfolio and filters');
    // The label follows Flow board in the same header line.
    const header = screen.getByText('Flow board').parentElement as HTMLElement;
    expect(header.textContent).toContain('Flow board');
    expect(header.textContent).toContain('Sprint 20 - Portfolio and filters');
  });

  it('shows a stored name that already leads with the sprint number unchanged', () => {
    renderBoard([
      item({
        id: 1,
        board_scope: 'active',
        backlog_item_id: 1,
        backlog_item: sprintLink(1, 'active', 21, 'Sprint 21 - Portfolio and filters'),
      }),
    ]);
    const label = screen.getByText('Sprint 21 - Portfolio and filters');
    expect(label).toBeTruthy();
    expect(label.getAttribute('title')).toBe('Sprint 21 - Portfolio and filters');
  });

  it('does not treat a longer sprint number as a match', () => {
    renderBoard([
      item({
        id: 1,
        board_scope: 'active',
        backlog_item_id: 1,
        backlog_item: sprintLink(1, 'active', 2, 'Sprint 20 - Portfolio and filters'),
      }),
    ]);
    expect(screen.getByText('Sprint 2 - Sprint 20 - Portfolio and filters')).toBeTruthy();
  });

  it('shows the carried-only label when only carried items are shown', () => {
    renderBoard([
      item({
        id: 2,
        title: 'Carried card',
        board_scope: 'carried',
        backlog_item_id: 2,
        backlog_item: sprintLink(2, 'completed', 19, 'Last sprint'),
      }),
    ]);
    expect(screen.getByText('No active sprint - carried from the last sprint')).toBeTruthy();
  });

  it('shows No active sprint when the board is empty', () => {
    renderBoard([]);
    expect(screen.getByText('No active sprint')).toBeTruthy();
    expect(screen.queryByText(/carried from the last sprint/)).toBeNull();
  });

  it('prefers the active sprint when both active and carried items are shown', () => {
    renderBoard([
      item({
        id: 1,
        board_scope: 'active',
        backlog_item_id: 1,
        backlog_item: sprintLink(1, 'active', 20, 'Current sprint'),
      }),
      item({
        id: 2,
        board_scope: 'carried',
        backlog_item_id: 2,
        backlog_item: sprintLink(2, 'completed', 19, 'Previous sprint'),
      }),
    ]);
    expect(screen.getByText('Sprint 20 - Current sprint')).toBeTruthy();
    expect(screen.queryByText(/carried from the last sprint/)).toBeNull();
  });
});
