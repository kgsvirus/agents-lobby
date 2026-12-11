// @vitest-environment jsdom
// Board approval panel: current-pair state, capability-gated approve/reject,
// human bypass authorisation/revoke, boss consume, and inline refusals.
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
  backlog_item_id: null,
  backlog_item: null,
  revision: 1,
  implementation_ref: null,
  implementation_ref_norm: '',
  approval: { revision: 1, implementation_ref_norm: '', decision: null, bypass_kind: null },
};

const authorization = (over: Record<string, unknown> = {}) => ({
  id: 9,
  task_id: 1,
  revision: 1,
  implementation_ref: null,
  implementation_ref_norm: '',
  authorized_boss: 'boss',
  reason: 'emergency',
  authorized_by: 'human',
  authorized_at: '2026-12-10T00:00:00.000Z',
  expires_at: '2026-12-10T01:00:00.000Z',
  terminal_kind: null,
  terminal_at: null,
  consumed_approval_id: null,
  revoked_by: null,
  state: 'live',
  ...over,
});

const approvalView = (callerKind: string, authorizations: unknown[] = []) => ({
  task_id: 1,
  revision: 1,
  implementation_ref: null,
  implementation_ref_norm: '',
  caller_kind: callerKind,
  latest_for_pair: null,
  latest_overall: null,
  approvals: [],
  authorizations,
});

function stubFetch(
  callerKind: string,
  overrides: (url: string, init?: RequestInit) => Response | null = () => null,
  authorizations: unknown[] = [],
) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const handled = overrides(url, init);
    if (handled !== null) return handled;
    if (url === '/api/tasks?project=TaskFlow&phase=0') return jsonResponse(200, [TASK]);
    if (url === '/api/tasks/1/approvals') return jsonResponse(200, approvalView(callerKind, authorizations));
    if (url === '/api/backlog?project=TaskFlow') return jsonResponse(200, []);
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
      counts={{ phases: [1], statuses: { 'To do': 1 } }}
      agents={[]}
      lastActivity={{}}
      capabilities={capabilities}
    />,
  );

async function openApprovals(): Promise<HTMLElement> {
  renderDetail(['read', 'approve']);
  await waitFor(() => expect(screen.getByText('Task A')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'Review approvals Task A' }));
  return screen.findByRole('region', { name: 'Approvals for Task A' });
}

describe('board approval panel', () => {
  it('shows the current pair and records approved/rejected decisions', async () => {
    const fetchMock = stubFetch('agent', (url, init) => {
      if (url === '/api/tasks/1/approvals' && init?.method === 'POST') {
        return jsonResponse(200, { id: 1, decision: 'approved' });
      }
      return null;
    });
    const panel = await openApprovals();
    expect(within(panel).getByText(/Approval: No decision/)).toBeTruthy();
    expect(within(panel).getByText(/revision 1/)).toBeTruthy();

    fireEvent.click(within(panel).getByRole('button', { name: 'Approve Task A' }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/tasks/1/approvals' && init?.method === 'POST',
      );
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({ decision: 'approved' });
    });
  });

  it('hides approve/reject without the approve capability', async () => {
    stubFetch('agent');
    renderDetail(['read']);
    await waitFor(() => expect(screen.getByText('Task A')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Review approvals Task A' }));
    const panel = await screen.findByRole('region', { name: 'Approvals for Task A' });
    expect(within(panel).queryByRole('button', { name: 'Approve Task A' })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Reject Task A' })).toBeNull();
  });

  it('lets a human create and revoke a bypass authorization', async () => {
    const fetchMock = stubFetch(
      'human',
      (url, init) => {
        if (url === '/api/tasks/1/approvals/bypass-authorizations' && init?.method === 'POST') {
          return jsonResponse(200, authorization());
        }
        if (
          url === '/api/tasks/1/approvals/bypass-authorizations/9/revoke' &&
          init?.method === 'POST'
        ) {
          return jsonResponse(200, authorization({ state: 'revoked' }));
        }
        return null;
      },
      [authorization()],
    );
    renderDetail(['read', 'approve', 'update']);
    await waitFor(() => expect(screen.getByText('Task A')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Review approvals Task A' }));
    const panel = await screen.findByRole('region', { name: 'Approvals for Task A' });

    fireEvent.change(within(panel).getByLabelText('Authorized boss'), { target: { value: 'boss' } });
    fireEvent.change(within(panel).getByLabelText('Bypass reason'), { target: { value: 'hotfix' } });
    fireEvent.change(within(panel).getByLabelText('TTL hours'), { target: { value: '2' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Create bypass authorization' }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/tasks/1/approvals/bypass-authorizations' && init?.method === 'POST',
      );
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({
        authorized_boss: 'boss',
        reason: 'hotfix',
        ttl_hours: 2,
      });
    });

    fireEvent.click(within(panel).getByRole('button', { name: 'Revoke authorization 9' }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url) === '/api/tasks/1/approvals/bypass-authorizations/9/revoke' &&
            init?.method === 'POST',
        ),
      ).toBe(true);
    });
  });

  it('lets a boss consume a live authorization', async () => {
    const fetchMock = stubFetch(
      'boss',
      (url, init) => {
        if (url === '/api/tasks/1/approvals' && init?.method === 'POST') {
          return jsonResponse(200, { id: 2, decision: 'bypass' });
        }
        return null;
      },
      [authorization()],
    );
    renderDetail(['read', 'approve']);
    await waitFor(() => expect(screen.getByText('Task A')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Review approvals Task A' }));
    const panel = await screen.findByRole('region', { name: 'Approvals for Task A' });
    expect(within(panel).queryByLabelText('Authorized boss')).toBeNull();

    fireEvent.click(within(panel).getByRole('button', { name: 'Consume authorization 9' }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/tasks/1/approvals' && init?.method === 'POST',
      );
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({
        decision: 'bypass',
        bypass_authorization_id: 9,
      });
    });
  });

  it('shows a refusal inline', async () => {
    stubFetch('agent', (url, init) => {
      if (url === '/api/tasks/1/approvals' && init?.method === 'POST') {
        return jsonResponse(409, {
          error: { code: 'self_approval', message: 'a task cannot be self-approved' },
        });
      }
      return null;
    });
    const panel = await openApprovals();
    fireEvent.click(within(panel).getByRole('button', { name: 'Approve Task A' }));
    await waitFor(() =>
      expect(within(panel).getByText('a task cannot be self-approved')).toBeTruthy(),
    );
  });
});
