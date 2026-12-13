// @vitest-environment jsdom
// Flow board: presentational columns from meta statuses, cards from task items.
// The Phase control filters client-side; every column scrolls its own cards.
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { FlowBoard } from '../src/components/FlowBoard';
import type { TaskListItem } from '../src/lib/tasks';

afterEach(cleanup);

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

// The phase filter is owned by the page (so the breadcrumb can name it); the
// test wrapper is that owner.
function Board({ items, initial = null }: { items: TaskListItem[]; initial?: number | null }) {
  const [phase, setPhase] = useState<number | null>(initial);
  return (
    <FlowBoard
      phases={PHASES}
      phaseFilter={phase}
      onPhaseFilter={setPhase}
      statuses={STATUSES}
      items={items}
      project="TaskFlow"
    />
  );
}

const renderBoard = (items: TaskListItem[], initial: number | null = null) =>
  render(<Board items={items} initial={initial} />);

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

  it("renders title, assignee, tag and the card's own phase; no sample badge", () => {    renderBoard([
      item({
        id: 1,
        title: 'Wire the gate',
        assignee: null,
        tag: { id: 2, name: 'api' },
        phase: 1,
      }),
    ]);
    expect(screen.getByText('Wire the gate')).toBeTruthy();
    expect(screen.getByText('Unassigned')).toBeTruthy();
    expect(screen.getByText('api')).toBeTruthy();
    expect(screen.queryByText('sample')).toBeNull();
    // The header no longer names one phase; the card does.
    expect(screen.getByText('Phase 2 - Requirements')).toBeTruthy();
  });

  it('defaults the Phase control to All with per-phase counts and filters the board', () => {
    const items = [
      item({ id: 1, title: 'Planning work', phase: 0 }),
      item({ id: 2, title: 'Planning too', phase: 0 }),
      item({ id: 3, title: 'Testing work', phase: 5 }),
    ];
    renderBoard(items);
    const control = screen.getByLabelText('Phase filter') as HTMLSelectElement;
    expect(control.value).toBe('');
    expect(within(control).getByText('All (3)')).toBeTruthy();
    expect(within(control).getByText('Phase 1 - Planning (2)')).toBeTruthy();
    expect(within(control).getByText('Phase 6 - Testing (1)')).toBeTruthy();
    expect(screen.getByText('3 items')).toBeTruthy();

    fireEvent.change(control, { target: { value: '5' } });
    expect(screen.getByText('Testing work')).toBeTruthy();
    expect(screen.queryByText('Planning work')).toBeNull();
    expect(screen.getByText('1 item')).toBeTruthy();
  });

  it('combines the phase filter with the search and the status filter', () => {
    renderBoard([
      item({ id: 1, title: 'Alpha card', phase: 4, status: 'To do' }),
      item({ id: 2, title: 'Beta card', phase: 4, status: 'Done' }),
      item({ id: 3, title: 'Gamma card', phase: 0, status: 'To do' }),
    ]);
    fireEvent.change(screen.getByLabelText('Phase filter'), { target: { value: '4' } });
    expect(screen.getByText('2 items')).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('Filter work items...'), {
      target: { value: 'alpha' },
    });
    expect(screen.getByText('1 item')).toBeTruthy();
    expect(screen.queryByText('Beta card')).toBeNull();

    // The checkbox filter still applies on top: restore the search, drop Done.
    fireEvent.change(screen.getByPlaceholderText('Filter work items...'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /Filter:/ }));
    fireEvent.click(screen.getByLabelText('Done'));
    expect(screen.getByText('1 item')).toBeTruthy();
    expect(screen.queryByText('Beta card')).toBeNull();
    // The phase filter still excludes phase 1.
    expect(screen.queryByText('Gamma card')).toBeNull();
  });

  it('sorts each column newest first by created_at and switches to oldest', () => {
    renderBoard([
      item({ id: 1, title: 'Card A', created_at: '2026-12-01T10:00:00.000Z' }),
      item({ id: 2, title: 'Card B', created_at: '2026-12-03T10:00:00.000Z' }),
      item({ id: 3, title: 'Card C', created_at: '2026-12-02T10:00:00.000Z' }),
    ]);
    const column = () =>
      screen.getByText('To do', { selector: 'h3' }).closest('section') as HTMLElement;
    const titles = () =>
      within(column())
        .getAllByText(/^Card [ABC]$/)
        .map((element) => element.textContent);

    const sort = screen.getByLabelText('Sort cards') as HTMLSelectElement;
    expect(sort.value).toBe('newest');
    expect(within(sort).getByText('Newest first')).toBeTruthy();
    expect(within(sort).getByText('Oldest first')).toBeTruthy();
    expect(titles()).toEqual(['Card B', 'Card C', 'Card A']);

    fireEvent.change(sort, { target: { value: 'oldest' } });
    expect(titles()).toEqual(['Card A', 'Card C', 'Card B']);
  });

  it('breaks created_at ties on id in both directions', () => {
    const same = '2026-12-02T10:00:00.000Z';
    renderBoard([
      item({ id: 5, title: 'Tie five', created_at: same }),
      item({ id: 9, title: 'Tie nine', created_at: same }),
    ]);
    const column = () =>
      screen.getByText('To do', { selector: 'h3' }).closest('section') as HTMLElement;
    const titles = () =>
      within(column())
        .getAllByText(/^Tie (five|nine)$/)
        .map((element) => element.textContent);

    expect(titles()).toEqual(['Tie nine', 'Tie five']);
    fireEvent.change(screen.getByLabelText('Sort cards'), { target: { value: 'oldest' } });
    expect(titles()).toEqual(['Tie five', 'Tie nine']);
  });

  it('keeps the sort when the phase filter and the search change, and combines', () => {
    renderBoard([
      item({ id: 1, title: 'Alpha older', phase: 4, created_at: '2026-12-01T10:00:00.000Z' }),
      item({ id: 2, title: 'Beta newer', phase: 4, created_at: '2026-12-03T10:00:00.000Z' }),
      item({ id: 3, title: 'Alpine old', phase: 0, created_at: '2026-11-30T10:00:00.000Z' }),
    ]);
    fireEvent.change(screen.getByLabelText('Sort cards'), { target: { value: 'oldest' } });

    // A phase change must not silently reset the sort.
    fireEvent.change(screen.getByLabelText('Phase filter'), { target: { value: '4' } });
    expect((screen.getByLabelText('Sort cards') as HTMLSelectElement).value).toBe('oldest');
    const column = () =>
      screen.getByText('To do', { selector: 'h3' }).closest('section') as HTMLElement;
    const titles = () =>
      within(column())
        .getAllByText(/^(Alpha older|Beta newer|Alpine old)$/)
        .map((element) => element.textContent);
    expect(titles()).toEqual(['Alpha older', 'Beta newer']);

    // The search combines with the phase and the sort; the sort survives it too.
    fireEvent.change(screen.getByPlaceholderText('Filter work items...'), {
      target: { value: 'alp' },
    });
    expect((screen.getByLabelText('Sort cards') as HTMLSelectElement).value).toBe('oldest');
    expect(titles()).toEqual(['Alpha older']);
  });

  it('gives every column its own scroll container and keeps six Done cards reachable', () => {
    renderBoard(
      Array.from({ length: 6 }, (_, index) =>
        item({ id: index + 1, title: `Done card ${index + 1}`, status: 'Done' }),
      ),
    );
    const column = screen.getByText('Done', { selector: 'h3' }).closest('section') as HTMLElement;
    // Every card is rendered (the column scrolls, nothing is clipped away).
    for (let index = 1; index <= 6; index += 1) {
      expect(within(column).getByText(`Done card ${index}`)).toBeTruthy();
    }
    // The column owns an overflow container, and the grid is bounded so the
    // board cannot grow the page.
    expect(column.querySelector('.overflow-y-auto')).not.toBeNull();
    const grid = column.parentElement as HTMLElement;
    expect(grid.className).toContain('min-h-0');
    expect(grid.className).toContain('grid-rows-[minmax(0,1fr)]');
    expect(column.className).toContain('overflow-hidden');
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
    render(
      <FlowBoard
        phases={[]}
        phaseFilter={null}
        onPhaseFilter={() => {}}
        statuses={[]}
        items={[]}
        project="TaskFlow"
      />,
    );
    expect(screen.getByText('Task vocabulary unavailable.')).toBeTruthy();
    expect(screen.queryByText('Every status is filtered out.')).toBeNull();
  });
});
