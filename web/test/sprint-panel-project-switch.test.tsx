// @vitest-environment jsdom
// Regression: the sprint detail belongs to the project it was opened in. The
// panel component is re-used across a project switch, so a detail (and its
// controls) must not stay on screen under another project.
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

const SPRINT = {
  id: 1,
  project: 'TaskFlow',
  number: 1,
  name: 'Sprint One',
  goal: 'g',
  start_date: null,
  end_date: null,
  status: 'completed',
  started_at: '2026-12-10T00:00:00.000Z',
  ended_at: '2026-12-11T00:00:00.000Z',
  carryover_to_sprint_id: null,
  created_by: 'human',
  created_at: '2026-12-10T00:00:00.000Z',
  updated_at: '2026-12-11T00:00:00.000Z',
  item_count: 1,
  outcomes: { completed: 1, carried: 0, dropped: 0 },
};

const DETAIL = {
  ...SPRINT,
  items: [
    {
      id: 1,
      backlog_item_id: 4,
      number: 4,
      title: 'Scheduled item',
      status: 'done',
      outcome: 'completed',
      added_at: '2026-12-10T00:00:00.000Z',
      added_by: 'human',
      removed_at: '2026-12-11T00:00:00.000Z',
      removed_by: 'human',
      removed_reason: 'sprint_ended',
      outcome_at: '2026-12-11T00:00:00.000Z',
      linked_tasks: 1,
      linked_tasks_done: 1,
    },
  ],
};

function stub(): void {
  const fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/tasks?project=TaskFlow&phase=0') return jsonResponse(200, []);
    if (url === '/api/tasks?project=Other&phase=0') return jsonResponse(200, []);
    if (url === '/api/sprints?project=TaskFlow') return jsonResponse(200, [SPRINT]);
    if (url === '/api/sprints?project=Other') return jsonResponse(200, []);
    if (url === '/api/backlog?project=TaskFlow') return jsonResponse(200, []);
    if (url === '/api/backlog?project=Other') return jsonResponse(200, []);
    if (url === '/api/sprints/1') return jsonResponse(200, DETAIL);
    return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
  });
  vi.stubGlobal('fetch', fetchMock);
}

const detailProps = (project: string) => ({
  project,
  phaseIndex: 0,
  phases: ['Planning'],
  statuses: ['To do'],
  counts: { phases: [0], statuses: { 'To do': 0 } },
  agents: [],
  lastActivity: {},
  capabilities: ['read', 'plan'],
});

describe('Sprint panel project switch', () => {
  it('drops the open sprint detail when the project changes', async () => {
    stub();
    const { rerender } = render(<ProjectDetail {...detailProps('TaskFlow')} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sprints' }));
    const panel = await screen.findByRole('region', { name: 'Sprints' });

    fireEvent.click(await within(panel).findByRole('button', { name: 'Open sprint Sprint One' }));
    await within(panel).findByRole('list', { name: 'Sprint items' });

    rerender(<ProjectDetail {...detailProps('Other')} />);

    await waitFor(() =>
      expect(within(panel).queryByRole('list', { name: 'Sprint items' })).toBeNull(),
    );
    expect(within(panel).queryByText(/Scheduled item/)).toBeNull();
    expect(within(panel).getByText('No open sprints yet.')).toBeTruthy();
  });
});
