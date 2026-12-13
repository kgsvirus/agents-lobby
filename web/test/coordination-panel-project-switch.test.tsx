// @vitest-environment jsdom
// Regression: a delivery target chosen under one project must be dropped when
// the project changes. The human and boss are global, so a stale task id would
// deliver another project's task from the wrong view.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { CoordinationPanel } from '../src/components/CoordinationPanel';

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

function stub(): void {
  const fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/coordination/agents') return jsonResponse(200, { agents: [], sessionWindow: { truncated: false, limit: 300 } });
    if (url.startsWith('/api/coordination/blockers')) return jsonResponse(200, []);
    if (url.startsWith('/api/coordination/history')) return jsonResponse(200, []);
    return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
  });
  vi.stubGlobal('fetch', fetchMock);
}

const TASKS = [{ id: 7, title: 'Ship it', assignee: 'dev', status: 'On-going' }];

describe('Coordination panel project switch', () => {
  it('clears the selected delivery task when the project changes', async () => {
    stub();
    const { rerender } = render(
      <CoordinationPanel project="TaskFlow" capabilities={['read', 'assign']} tasks={TASKS} />,
    );
    const delivery = await screen.findByRole('region', { name: 'Delivery' });
    const select = (await within(delivery).findByLabelText(
      'Assigned task to deliver',
    )) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: '7' } });
    expect(select.value).toBe('7');

    // Same assignable task list, different project: the selection must not carry.
    rerender(<CoordinationPanel project="Other" capabilities={['read', 'assign']} tasks={TASKS} />);

    const after = (await within(delivery).findByLabelText(
      'Assigned task to deliver',
    )) as HTMLSelectElement;
    expect(after.value).toBe('');
    expect(
      (within(delivery).getByRole('button', { name: 'Deliver' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
