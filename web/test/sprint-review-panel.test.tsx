// @vitest-environment jsdom
// Sprint review/retrospective UI: terminal records display, one-time creation,
// action status changes and the create-backlog-item control.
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

const sprint = (over: Record<string, unknown> = {}) => ({
  id: 2,
  project: 'TaskFlow',
  number: 2,
  name: 'Sprint Zero',
  goal: 'g',
  start_date: null,
  end_date: null,
  status: 'completed',
  started_at: '2026-12-01T00:00:00.000Z',
  ended_at: '2026-12-05T00:00:00.000Z',
  carryover_to_sprint_id: null,
  created_by: 'human',
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-05T00:00:00.000Z',
  item_count: 1,
  outcomes: { completed: 1, carried: 0, dropped: 0 },
  ...over,
});

const DETAIL = {
  ...sprint(),
  items: [
    {
      id: 1,
      sprint_id: 2,
      backlog_item_id: 1,
      number: 1,
      title: 'Item',
      status: 'done',
      outcome: 'completed',
      added_at: 't',
      added_by: 'human',
      removed_at: 't',
      removed_by: 'human',
      removed_reason: 'sprint_ended',
      outcome_at: 't',
      linked_tasks: 1,
      linked_tasks_done: 1,
    },
  ],
};

const REVIEW = {
  id: 5,
  sprint_id: 2,
  outcome: 'shipped',
  completed_summary: 'all',
  incomplete_summary: 'none',
  stakeholder_feedback: 'good',
  review_date: '2026-12-05',
  participants: ['human', 'qa'],
  author: 'human',
  created_at: 't',
};

const RETRO = { id: 6, sprint_id: 2, went_well: 'focus', did_not_go_well: 'latency', author: 'human', created_at: 't' };
const ACTION = {
  id: 7,
  sprint_id: 2,
  text: 'Improve tests',
  owner: 'qa',
  status: 'open',
  backlog_item_id: null,
  created_by: 'human',
  created_at: 't',
  updated_at: 't',
};

function stubFetch(overrides: (url: string, init?: RequestInit) => Response | null = () => null) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const handled = overrides(url, init);
    if (handled !== null) return handled;
    if (url === '/api/tasks?project=TaskFlow&phase=0') return jsonResponse(200, []);
    if (url === '/api/sprints?project=TaskFlow') return jsonResponse(200, [sprint()]);
    if (url === '/api/backlog?project=TaskFlow') return jsonResponse(200, []);
    if (url === '/api/sprints/2') return jsonResponse(200, DETAIL);
    if (url === '/api/sprints/2/review') return jsonResponse(200, REVIEW);
    if (url === '/api/sprints/2/retro') return jsonResponse(200, { retro: RETRO, actions: [ACTION] });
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

async function openTerminalSprint(capabilities: string[]): Promise<HTMLElement> {
  renderDetail(capabilities);
  fireEvent.click(screen.getByRole('button', { name: 'Sprints' }));
  const panel = await screen.findByRole('region', { name: 'Sprints' });
  await waitFor(() => expect(within(panel).getByText(/#2 Sprint Zero/)).toBeTruthy());
  fireEvent.click(within(panel).getByRole('button', { name: 'Open sprint Sprint Zero' }));
  return screen.findByRole('region', { name: 'Sprint review' });
}

describe('sprint review panel', () => {
  it('shows immutable review/retro records and the action list', async () => {
    stubFetch();
    const review = await openTerminalSprint(['read', 'plan']);
    await waitFor(() => expect(within(review).getByText('Outcome: shipped')).toBeTruthy());
    expect(within(review).getByText('Participants: human, qa')).toBeTruthy();
    expect(within(review).getByText('Went well: focus')).toBeTruthy();
    expect(within(review).getByText(/Improve tests/)).toBeTruthy();
    expect(within(review).queryByLabelText('Review outcome')).toBeNull();
  });

  it('creates the review and retrospective once', async () => {
    // The first GETs return null so the create forms render.
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/sprints/2/review') {
        return init?.method === 'POST' ? jsonResponse(200, REVIEW) : jsonResponse(200, null);
      }
      if (url === '/api/sprints/2/retro') {
        return init?.method === 'POST'
          ? jsonResponse(200, RETRO)
          : jsonResponse(200, { retro: null, actions: [] });
      }
      if (url === '/api/tasks?project=TaskFlow&phase=0') return jsonResponse(200, []);
      if (url === '/api/sprints?project=TaskFlow') return jsonResponse(200, [sprint()]);
      if (url === '/api/backlog?project=TaskFlow') return jsonResponse(200, []);
      if (url === '/api/sprints/2') return jsonResponse(200, DETAIL);
      return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
    });
    vi.stubGlobal('fetch', fetchMock);

    const review = await openTerminalSprint(['read', 'plan']);
    fireEvent.change(within(review).getByLabelText('Review outcome'), { target: { value: 'shipped' } });
    fireEvent.change(within(review).getByLabelText('Completed summary'), { target: { value: 'all' } });
    fireEvent.change(within(review).getByLabelText('Incomplete summary'), { target: { value: 'none' } });
    fireEvent.change(within(review).getByLabelText('Review date'), { target: { value: '2026-12-05' } });
    fireEvent.change(within(review).getByLabelText('Participants (comma separated)'), {
      target: { value: 'human, qa' },
    });
    fireEvent.click(within(review).getByRole('button', { name: 'Create review' }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/sprints/2/review' && init?.method === 'POST',
      );
      expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({
        outcome: 'shipped',
        completed_summary: 'all',
        incomplete_summary: 'none',
        review_date: '2026-12-05',
        participants: ['human', 'qa'],
      });
    });

    fireEvent.change(within(review).getByLabelText('Went well'), { target: { value: 'focus' } });
    fireEvent.change(within(review).getByLabelText('Did not go well'), { target: { value: 'latency' } });
    fireEvent.click(within(review).getByRole('button', { name: 'Create retrospective' }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/sprints/2/retro' && init?.method === 'POST',
      );
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({ went_well: 'focus', did_not_go_well: 'latency' });
    });
  });

  it('changes an action status and creates a backlog item from it', async () => {
    const fetchMock = stubFetch((url, init) => {
      if (url === '/api/sprints/2/retro/actions/7' && init?.method === 'PATCH') {
        return jsonResponse(200, { ...ACTION, status: 'done' });
      }
      if (url === '/api/sprints/2/retro/actions/7/backlog' && init?.method === 'POST') {
        return jsonResponse(200, { action: { ...ACTION, backlog_item_id: 3 }, item: { id: 3, number: 3, title: 'Improve tests' } });
      }
      return null;
    });
    const review = await openTerminalSprint(['read', 'plan']);
    await waitFor(() =>
      expect(within(review).getByLabelText('Action status Improve tests')).toBeTruthy(),
    );

    fireEvent.change(within(review).getByLabelText('Action status Improve tests'), {
      target: { value: 'done' },
    });
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/sprints/2/retro/actions/7' && init?.method === 'PATCH',
      );
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({ status: 'done' });
    });

    const linkButton = await within(review).findByRole('button', {
      name: 'Create backlog item from Improve tests',
    });
    fireEvent.click(linkButton);
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url) === '/api/sprints/2/retro/actions/7/backlog' && init?.method === 'POST',
        ),
      ).toBe(true);
    });
  });

  it('hides create controls without plan but still shows the records', async () => {
    stubFetch();
    const review = await openTerminalSprint(['read']);
    await waitFor(() => expect(within(review).getByText('Outcome: shipped')).toBeTruthy());
    expect(within(review).queryByLabelText('Review outcome')).toBeNull();
    expect(within(review).queryByLabelText('Action text')).toBeNull();
  });
});
