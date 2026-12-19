// @vitest-environment jsdom
// Projects panels responsive pins (spec 7.2 rules 2 and 4 for the audited
// surface 7.4 item 3). The three-viewport browser audit found two defects:
// the delivery select's longest option sets its min-content width, so the
// select overflowed a 390px panel (877px in a 251px container), and the
// agents table had no internal horizontal scroll, letting its header cells
// overlap at 390px. Class assertions only; no layout maths in jsdom.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CoordinationPanel } from '../src/components/CoordinationPanel';
import { SprintPanel } from '../src/components/SprintPanel';
import type { CoordinationAgent } from '../src/lib/coordination';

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

const AGENTS: CoordinationAgent[] = [
  {
    name: 'dev',
    project: 'TaskFlow',
    role: 'developer',
    capabilities: ['read', 'move'],
    presence: { state: 'idle', lastActivityAt: '2026-12-13T10:42:00.000Z', detail: null },
    workload: { openTasks: 3, activeTasks: 1 },
    lastSeenAt: '2026-12-13T10:42:00.000Z',
  },
];

const BLOCKERS: unknown[] = [];
const HISTORY: unknown[] = [];

function stubCoordinationFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.startsWith('/api/coordination/blockers?project=TaskFlow')) return jsonResponse(200, BLOCKERS);
      if (url.startsWith('/api/coordination/history?project=TaskFlow')) return jsonResponse(200, HISTORY);
      return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
    }),
  );
}

describe('Coordination panel responsive pins', () => {
  it('caps the delivery select at its container width (audit: 877px select in a 251px container)', async () => {
    stubCoordinationFetch();
    render(
      <CoordinationPanel
        project="TaskFlow"
        capabilities={['read', 'assign']}
        tasks={[{ id: 7, title: 'Ship it', assignee: 'dev' }]}
        agents={AGENTS}
      />,
    );
    const panel = await screen.findByRole('region', { name: 'Coordination' });
    const select = await within(panel).findByLabelText('Assigned task to deliver');
    expect(select.className).toContain('max-w-full');
  });

  it('scrolls the agents table inside its panel with a legible min width (audit: header cells overlapped at 390px)', async () => {
    stubCoordinationFetch();
    render(<CoordinationPanel project="TaskFlow" capabilities={['read']} agents={AGENTS} />);
    const panel = await screen.findByRole('region', { name: 'Coordination' });
    const agents = await within(panel).findByRole('region', { name: 'Coordination agents' });
    await waitFor(() => expect(within(agents).getByText('dev')).toBeTruthy());
    const table = agents.querySelector('table');
    expect(table).not.toBeNull();
    const wrapper = table!.parentElement;
    expect(wrapper!.className).toContain('overflow-x-auto');
    // The table keeps a min width so the five columns stay legible and scroll
    // sideways inside the panel instead of colliding (spec 7.3 table rule).
    expect(table!.className).toMatch(/min-w-\[/);
  });
});

const SPRINT = {
  id: 1,
  project: 'TaskFlow',
  number: 32,
  name: 'Sprint 32',
  goal: 'Metrics',
  start_date: '2026-12-15',
  end_date: null,
  status: 'active',
  started_at: '2026-12-15T00:00:00.000Z',
  ended_at: null,
  carryover_to_sprint_id: null,
  created_by: 'human',
  created_at: '2026-12-15T00:00:00.000Z',
  updated_at: '2026-12-15T00:00:00.000Z',
  item_count: 1,
  outcomes: { completed: 0, carried: 0, dropped: 0 },
};

const SPRINT_DETAIL = { ...SPRINT, items: [] };

const BACKLOG_READY = [
  {
    id: 4,
    project: 'TaskFlow',
    number: 4,
    position: 1,
    title: 'Scheduled item',
    description: null,
    acceptance_criteria: 'green',
    type: 'feature',
    estimate: null,
    status: 'ready',
    done_override_actor: null,
    done_override_reason: null,
    done_override_at: null,
    created_by: 'human',
    created_at: '2026-12-10T00:00:00.000Z',
    updated_at: '2026-12-10T00:00:00.000Z',
    dropped_at: null,
  },
];

function stubSprintFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.startsWith('/api/sprints?project=TaskFlow')) return jsonResponse(200, [SPRINT]);
      if (url === '/api/sprints/1') return jsonResponse(200, SPRINT_DETAIL);
      if (url.startsWith('/api/backlog?project=TaskFlow')) return jsonResponse(200, BACKLOG_READY);
      return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
    }),
  );
}

describe('Sprint panel responsive pins', () => {
  it('caps the carryover and schedule selects at their container width (same overflow mechanism as delivery)', async () => {
    stubSprintFetch();
    render(<SprintPanel project="TaskFlow" capabilities={['read', 'plan']} />);
    const panel = await screen.findByRole('region', { name: 'Sprints' });
    const carryover = await within(panel).findByLabelText('Carryover target');
    expect(carryover.className).toContain('max-w-full');
    fireEvent.click(within(panel).getByLabelText('Open sprint Sprint 32'));
    const schedule = await within(panel).findByLabelText('Backlog item to schedule');
    expect(schedule.className).toContain('max-w-full');
  });
});
