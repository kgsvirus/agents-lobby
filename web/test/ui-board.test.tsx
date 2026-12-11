// @vitest-environment jsdom
// Flow board: presentational columns from meta statuses, cards from task items.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { FlowBoard } from '../src/components/FlowBoard';
import type { TaskListItem } from '../src/lib/tasks';

afterEach(cleanup);

const STATUSES = ['To do', 'On-going', 'Ready for testing', 'Testing', 'For approval', 'Done'];

const item = (over: Partial<TaskListItem> = {}): TaskListItem => ({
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

const renderBoard = (items: TaskListItem[], phaseIndex = 0, phaseLabel = 'Planning') =>
  render(
    <FlowBoard
      phaseIndex={phaseIndex}
      phaseLabel={phaseLabel}
      statuses={STATUSES}
      items={items}
      project="TaskFlow"
    />,
  );

describe('FlowBoard', () => {
  it('renders the real count and every status column', () => {
    renderBoard([
      item({ id: 1, status: 'To do' }),
      item({ id: 2, status: 'Done', title: 'Shipped' }),
    ]);
    expect(screen.getByText('2 items')).toBeTruthy();
    for (const status of STATUSES) {
      expect(screen.getByText(status, { selector: 'h3' })).toBeTruthy();
    }
  });

  it('renders title, assignee, tag and the phase label; no sample badge', () => {
    renderBoard([item({ id: 1, title: 'Wire the gate', assignee: null, tag: { id: 2, name: 'api' } })], 1, 'Requirements');
    expect(screen.getByText('Wire the gate')).toBeTruthy();
    expect(screen.getByText('Unassigned')).toBeTruthy();
    expect(screen.getByText('api')).toBeTruthy();
    expect(screen.queryByText('sample')).toBeNull();
    expect(screen.getByText(/Flow board/).parentElement?.textContent).toContain('Phase 2');
  });

  it('renders a Blocked by N badge only when dependencies are unsatisfied', () => {
    renderBoard([
      item({
        id: 1,
        title: 'Blocked card',
        blocked_by: [
          { id: 2, status: 'To do', gate_status: 'Done' },
          { id: 3, status: 'Testing', gate_status: 'For approval' },
        ],
      }),
      item({ id: 4, title: 'Free card' }),
    ]);
    expect(screen.getByText('Blocked by 2')).toBeTruthy();
    expect(screen.queryByText(/Blocked by 1/)).toBeNull();
  });

  it('marks an empty column instead of drawing a card', () => {
    renderBoard([item({ id: 1 })]);
    const column = screen.getByText('Done', { selector: 'h3' }).closest('section') as HTMLElement;
    expect(within(column).getByText('No items')).toBeTruthy();
    expect(within(column).getByText('0')).toBeTruthy();
  });

  it('filters by status and Clear restores every column', () => {
    renderBoard([
      item({ id: 1, status: 'To do' }),
      item({ id: 2, status: 'To do' }),
      item({ id: 3, status: 'Done', title: 'Shipped' }),
    ]);
    fireEvent.click(screen.getByRole('button', { name: /Filter:/ }));
    fireEvent.click(screen.getByLabelText('Done'));

    expect(screen.queryByText('Done', { selector: 'h3' })).toBeNull();
    expect(screen.getByText('2 items')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Filter: 1/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByRole('button', { name: /Filter: all/ })).toBeTruthy();
    expect(screen.getByText('3 items')).toBeTruthy();
    expect(screen.getByText('Done', { selector: 'h3' })).toBeTruthy();
  });

  it('filters by assignee and tag, including the Unassigned and No tag facets', () => {
    renderBoard([
      item({ id: 1, assignee: 'greg', tag: { id: 1, name: 'spec' } }),
      item({ id: 2, assignee: 'ruben', tag: { id: 2, name: 'api' }, title: 'Second' }),
      item({ id: 3, assignee: null, tag: null, title: 'Third' }),
    ]);
    fireEvent.click(screen.getByRole('button', { name: /Filter:/ }));
    expect(screen.getByLabelText('Unassigned')).toBeTruthy();
    expect(screen.getByLabelText('No tag')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('ruben'));
    expect(screen.getByText('2 items')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('spec'));
    expect(screen.getByText('1 item')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Filter: 2/ })).toBeTruthy();
  });

  it('says the vocabulary is unavailable when meta has no statuses', () => {
    render(<FlowBoard phaseIndex={0} phaseLabel="" statuses={[]} items={[]} project="TaskFlow" />);
    expect(screen.getByText('Task vocabulary unavailable.')).toBeTruthy();
    expect(screen.queryByText('Every status is filtered out.')).toBeNull();
  });
});
