// @vitest-environment jsdom
// Metrics T12 (spec 7.4 item 3): the Flowboard, project view tabs and ALL
// portfolio work at 390/768/1366. jsdom cannot lay out CSS, so the tests
// assert the changed classes/behaviour that the browser audit (recorded on
// the task) proved necessary: the board toolbar's controls row must wrap
// instead of overflowing at mobile/tablet, and the filter popover must place
// itself inside the viewport on mobile instead of anchoring off-screen.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ProjectDetail } from '../src/components/ProjectDetail';
import { AllPortfolioView } from '../src/components/AllPortfolioView';
import { ProjectsNav } from '../src/components/ProjectsSidebar';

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

const TASK = {
  id: 1,
  project: 'TaskFlow',
  phase: 0,
  title: 'Task A',
  description: null,
  assignee: null,
  status: 'To do',
  tag: null,
  created_at: '2026-12-10T00:00:00.000Z',
  updated_at: '2026-12-10T00:00:00.000Z',
  blocked_by: [],
  revision: 1,
  implementation_ref: null,
  implementation_ref_norm: '',
  approval: { revision: 1, implementation_ref_norm: '', decision: null, bypass_kind: null },
  backlog_item_id: null,
  backlog_item: null,
};

function stubFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/tasks?project=TaskFlow') return jsonResponse(200, [TASK]);
      if (url.startsWith('/api/backlog?project=TaskFlow')) return jsonResponse(200, []);
      if (url === '/api/reporting/portfolio') {
        return jsonResponse(200, {
          generated_at: '2026-12-19T00:00:00Z',
          projects: [
            {
              project: 'TaskFlow',
              backlog: { total: 0, open: 0, ready: 0, done: 0, dropped: 0 },
              active_sprint: null,
              tasks: { total: 0, by_status: {}, unassigned: 0 },
              blocked: 0,
              review_queue: 0,
              approvals: 0,
              last_activity: null,
            },
          ],
          gaps: [],
        });
      }
      if (url === '/api/coordination/portfolio') {
        return jsonResponse(200, { openBlockers: [], pendingHandoffs: [] });
      }
      return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
    }),
  );
}

const renderDetail = () =>
  render(
    <ProjectDetail
      project="TaskFlow"
      view="flowboard"
      phases={['Planning']}
      statuses={['To do', 'Done']}
      counts={{ phases: [1, 0], statuses: { 'To do': 1, Done: 0 } }}
      agents={[]}
      lastActivity={{}}
      capabilities={['read']}
    />,
  );

describe('responsive Flowboard toolbar', () => {
  it('wraps the search/filter controls row instead of overflowing at mobile and tablet widths', async () => {
    stubFetch();
    renderDetail();
    await waitFor(() => expect(screen.getByPlaceholderText('Filter work items...')).toBeTruthy());
    // The controls row that holds Phase/Sort/search/Filter/Clear: it sits on
    // one line at desktop and wraps its items on narrower viewports. The
    // wrap classes are the fix for the audited clip (Sort at x 360..455 and
    // Clear at 801..844 in a 390px viewport).
    const search = screen.getByPlaceholderText('Filter work items...');
    const row = (search.parentElement as HTMLElement).parentElement as HTMLElement;
    expect(row.className).toContain('flex-wrap');
    expect(row.className).toContain('min-w-0');
    // The Phase and Sort selects share the same wrapping row.
    expect(row.textContent).toContain('Phase');
    expect(row.textContent).toContain('Sort');
  });

  it('places the filter popover inside the viewport on mobile (fixed, edge-anchored)', async () => {
    stubFetch();
    renderDetail();
    await waitFor(() => expect(screen.getByPlaceholderText('Filter work items...')).toBeTruthy());
    fireEvent.click(screen.getByText(/^Filter:/));
    const popover = screen.getByRole('group', { name: 'Work item filters' });
    // The audited defect: absolute right-0 anchoring put the popover fully
    // off-screen (504..744) in a 390px viewport. On mobile it becomes a
    // viewport-fixed bottom panel; from md up it stays anchored to the button.
    expect(popover.className).toContain('max-md:fixed');
    expect(popover.className).toContain('max-md:inset-x-3');
    expect(popover.className).toContain('md:absolute');
    expect(popover.className).toContain('md:right-0');
  });
});

describe('responsive view tabs and ALL portfolio', () => {
  it('the project view tab row wraps so every tab is reachable on mobile', async () => {
    stubFetch();
    renderDetail();
    await waitFor(() => expect(screen.getByText('Flowboard')).toBeTruthy());
    const tabs = screen.getByRole('group', { name: 'Project views' });
    expect(tabs.className).toContain('flex-wrap');
    for (const label of ['Flowboard', 'Backlog', 'Sprints', 'Coordination', 'Reports']) {
      expect(tabs.textContent).toContain(label);
    }
  });

  it('portfolio cards collapse: one column on mobile, 2 from md, 3 from xl', async () => {
    stubFetch();
    const { container } = render(
      <AllPortfolioView presenceAgents={[]} onOpenProject={() => {}} />,
    );
    await waitFor(() => expect(screen.getByText('Portfolio')).toBeTruthy());
    const grid = container.querySelector('.grid');
    expect(grid?.className).toContain('md:grid-cols-2');
    expect(grid?.className).toContain('xl:grid-cols-3');
  });

  it('the projects sidebar search is full-width and project titles truncate', () => {
    const { container } = render(
      <ProjectsNav
        projects={['Agents-Lobby']}
        agents={[]}
        selected={null}
        expanded={new Set()}
        onToggleExpand={() => {}}
        onSelectProject={() => {}}
        onAddProject={() => {}}
      />,
    );
    const search = container.querySelector('input[placeholder="Search projects..."]') as HTMLElement;
    expect(search.className).toContain('w-full');
    const title = [...container.querySelectorAll('span')].find(
      (el) => el.textContent === 'Agents-Lobby' && el.className.includes('truncate'),
    );
    expect(title).toBeDefined();
  });
});
