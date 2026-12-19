// @vitest-environment jsdom
// Floating corner launcher: Projects-only overlay boss chat reusing ChatFeed +
// Composer, independent of the current project view, with focus and unread
// handling derived client-side.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../src/App';
import type { Message } from '../src/lib/api';
import { FakeEventSource } from './fake-event-source';

beforeEach(() => {
  FakeEventSource.instances.length = 0;
  vi.stubGlobal('EventSource', vi.fn((url: string) => new FakeEventSource(url)));
});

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

const AGENTS = [{ name: 'Mani', project: 'TaskFlow', role: 'developer' }];
const PHASES = ['Planning', 'Requirements', 'System Design', 'Implementation plan', 'Implementation', 'Testing', 'Deployment', 'Maintenance'];
const STATUSES = ['To do', 'On-going', 'Ready for testing', 'Testing', 'For approval', 'Done'];

// Minimal overview payload: a fresh load lands on Metrics (D54), so the app
// fetches the metrics reads before any launcher interaction.
const OVERVIEW = {
  generated_at: '2026-12-19T00:00:00.000Z',
  scope: { project: null, projects: ['TaskFlow'], range: { since: null, until: null } },
  sessions: { total: 0, excluded_unmatched: 0, truncated: false, by_outcome: { succeeded: 0, failed: 0, interrupted: 0, unknown: 0 } },
  kpis: {
    delivery_health: {
      min_sample: 3,
      completion: { value: null, completed: 0, committed: 0, sprints: 0, sufficient: false },
      cycle_time: { sample: 0, sufficient: false, median_ms: null, mean_ms: null, min_ms: null, max_ms: null },
      lead_time: { sample: 0, sufficient: false, median_ms: null, mean_ms: null, min_ms: null, max_ms: null },
      review_turnaround: { sample: 0, sufficient: false, median_ms: null, mean_ms: null, min_ms: null, max_ms: null },
    },
    tokens: { headline: 0, input: 0, output: 0, reasoning: 0, cache_read: 0 },
    spend: { usd: null, priced_sessions: 0, total_sessions: 0, catalog_available: true, catalog_stale: false },
    error_rate: { value: null, failed: 0, interrupted: 0, denominator: 0 },
    busiest_agent: null,
  },
  by_project: [],
  by_model: [],
  table: [],
  daily: [],
  daily_truncated_sessions: 0,
};

const TASK = {
  id: 1,
  project: 'TaskFlow',
  phase: 4,
  title: 'Board card',
  description: null,
  assignee: 'Mani',
  status: 'On-going',
  tag: null,
  backlog_item_id: null,
  backlog_item: null,
  revision: 1,
  implementation_ref: null,
  implementation_ref_norm: '',
  approval: { revision: 1, implementation_ref_norm: '', decision: null, bypass_kind: null },
  created_at: '2026-12-18T00:00:00.000Z',
  updated_at: '2026-12-18T00:00:00.000Z',
  blocked_by: [],
};

const bossMsg = (id: number, text: string, from = 'boss'): Message => ({
  id,
  time: '2026-12-18T00:00:00.000Z',
  from,
  to: from === 'boss' ? null : 'boss',
  text,
});

function stubApp(initialBoss: Message[] = [], options: { hasMore?: boolean; older?: Message[] } = {}) {
  const prompts: Array<Record<string, unknown>> = [];
  const serverBoss = [...initialBoss];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/projects')
      return jsonResponse(200, [{ id: 1, name: 'TaskFlow', path: 'C:/x/TaskFlow' }]);
    if (url === '/api/agents') return jsonResponse(200, AGENTS);
    if (url === '/api/last-activity') return jsonResponse(200, {});
    if (url === '/api/tasks/meta')
      return jsonResponse(200, {
        phases: PHASES,
        statuses: STATUSES,
        tags: [],
        capabilities: ['read', 'plan'],
      });
    if (url === '/api/tasks/counts') return jsonResponse(200, {});
    if (url === '/api/tasks?project=TaskFlow') return jsonResponse(200, [TASK]);
    if (url.startsWith('/api/backlog?')) return jsonResponse(200, []);
    if (url.startsWith('/api/sprints?')) return jsonResponse(200, []);
    if (url === '/api/coordination/agents')
      return jsonResponse(200, { agents: [], sessionWindow: { truncated: false, limit: 300 } });
    if (url.startsWith('/api/metrics/overview')) return jsonResponse(200, OVERVIEW);
    if (url.startsWith('/api/metrics/recent-events')) return jsonResponse(200, { events: [] });
    if (url === '/prompt' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      prompts.push(body);
      return jsonResponse(200, { status: 'ok' });
    }
    if (url.startsWith('/api/messages')) {
      const parsed = new URL(url, 'http://lobby');
      if (parsed.searchParams.get('view') === 'boss') {
        if (parsed.searchParams.get('before') !== null) {
          return jsonResponse(200, { messages: options.older ?? [], hasMore: false });
        }
        return jsonResponse(200, { messages: [...serverBoss], hasMore: options.hasMore ?? false });
      }
      if (parsed.searchParams.get('view') === 'all') {
        return jsonResponse(200, { messages: [...serverBoss], hasMore: false });
      }
      return jsonResponse(200, { messages: [], hasMore: false });
    }
    return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, prompts, serverBoss };
}

const openProjects = async () => {
  render(<App />);
  fireEvent.click(screen.getByLabelText('Projects'));
  expect(await screen.findByRole('button', { name: 'Chat with Boss' })).toBeTruthy();
};

const openProject = async () => {
  await openProjects();
  fireEvent.click(await screen.findByText('TaskFlow'));
  expect(await screen.findByText('Board card')).toBeTruthy();
};

describe('floating chat launcher', () => {
  it('mounts in Projects AND Metrics (not Chat or Office), opens/closes from the corner, survives tab switches and manages focus', async () => {
    stubApp([bossMsg(1, 'Boss greeting')]);
    render(<App />);
    // D54: a fresh render lands on Metrics and the launcher mounts there too.
    expect(screen.queryByRole('button', { name: 'Chat with Boss' })).not.toBeNull();
    fireEvent.click(screen.getByLabelText('Chat room'));
    expect(screen.queryByRole('button', { name: 'Chat with Boss' })).toBeNull();
    fireEvent.click(screen.getByLabelText('Office'));
    expect(screen.queryByRole('button', { name: 'Chat with Boss' })).toBeNull();
    fireEvent.click(screen.getByLabelText('Projects'));
    expect(await screen.findByRole('button', { name: 'Chat with Boss' })).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Metrics'));
    expect(await screen.findByRole('button', { name: 'Chat with Boss' })).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Projects'));
    fireEvent.click(await screen.findByText('TaskFlow'));
    expect(await screen.findByText('Board card')).toBeTruthy();

    const launcher = screen.getByRole('button', { name: 'Chat with Boss' });
    fireEvent.click(launcher);
    const dialog = await screen.findByRole('dialog', { name: 'Chat with Boss panel' });
    await waitFor(() =>
      expect(document.activeElement).toBe(within(dialog).getByPlaceholderText('Type a message...')),
    );
    expect(within(dialog).getByText('Boss')).toBeTruthy();
    // The panel header already names the single fixed conversation, so the
    // composer must not repeat a recipient picker inside the dialog.
    expect(within(dialog).queryByRole('button', { name: /Recipients:/ })).toBeNull();
    expect(within(dialog).queryByText(/^To:/)).toBeNull();

    // Switching Projects tabs keeps the overlay open and does not change the view.
    fireEvent.click(screen.getByRole('button', { name: 'Backlog' }));
    expect(await screen.findByRole('region', { name: 'Backlog' })).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Chat with Boss panel' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Backlog' }).getAttribute('aria-current')).toBe('page');

    // Esc closes and returns focus to the launcher.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Chat with Boss panel' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Chat with Boss' }));

    // Close control closes and returns focus to the launcher too.
    fireEvent.click(screen.getByRole('button', { name: 'Chat with Boss' }));
    const dialogAgain = await screen.findByRole('dialog', { name: 'Chat with Boss panel' });
    fireEvent.click(within(dialogAgain).getByRole('button', { name: 'Close chat' }));
    expect(screen.queryByRole('dialog', { name: 'Chat with Boss panel' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Chat with Boss' }));
  });

  it('shows an unread badge for a new boss message while closed, clears it on open and never shows it while open', async () => {
    stubApp([bossMsg(1, 'Boss greeting')]);
    await openProject();
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(3));
    expect(screen.queryByLabelText(/unread message/i)).toBeNull();

    const overlayStream = FakeEventSource.instances[1]!;
    act(() => {
      overlayStream.emit('message.created', JSON.stringify(bossMsg(2, 'New boss reply')));
    });
    expect(await screen.findByLabelText('1 unread message from Boss')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Chat with Boss' }));
    const dialog = await screen.findByRole('dialog', { name: 'Chat with Boss panel' });
    await waitFor(() => expect(within(dialog).getByText('New boss reply')).toBeTruthy());
    expect(screen.queryByLabelText(/unread message/i)).toBeNull();

    // While open, another boss message shows in the feed with no badge.
    act(() => {
      overlayStream.emit('message.created', JSON.stringify(bossMsg(3, 'Second reply')));
    });
    await waitFor(() => expect(within(dialog).getByText('Second reply')).toBeTruthy());
    expect(screen.queryByLabelText(/unread message/i)).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Close chat' }));
    expect(screen.queryByLabelText(/unread message/i)).toBeNull();

    // A message arriving after close badges again.
    act(() => {
      overlayStream.emit('message.created', JSON.stringify(bossMsg(4, 'Later reply')));
    });
    expect(await screen.findByLabelText('1 unread message from Boss')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Chat with Boss' }));
    await screen.findByRole('dialog', { name: 'Chat with Boss panel' });
    expect(screen.queryByLabelText(/unread message/i)).toBeNull();
  });

  it('sends from the panel once, supports typing and older pages, and shares the conversation with Chat', async () => {
    const { prompts, fetchMock, serverBoss } = stubApp(
      [bossMsg(11, 'Latest boss message')],
      { hasMore: true, older: [bossMsg(10, 'Older boss message')] },
    );
    await openProject();
    // Fresh-load order (D54): [0] MetricsView stream, [1] the launcher's
    // overlay stream, [2] the app-level chat stream.
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(3));
    const appStream = FakeEventSource.instances[2]!;
    const overlayStream = FakeEventSource.instances[1]!;

    fireEvent.click(screen.getByRole('button', { name: 'Chat with Boss' }));
    const dialog = await screen.findByRole('dialog', { name: 'Chat with Boss panel' });
    await waitFor(() => expect(within(dialog).getByText('Latest boss message')).toBeTruthy());
    expect(within(dialog).queryByRole('button', { name: /Recipients:/ })).toBeNull();
    expect(within(dialog).queryByText(/^To:/)).toBeNull();
    // ChatFeed's paging wiring loads the older page in the overlay too.
    await waitFor(() => expect(within(dialog).getByText('Older boss message')).toBeTruthy());
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes('view=boss') && String(url).includes('before=11')),
    ).toBe(true);

    // Typing line works in the overlay.
    act(() => {
      overlayStream.emit('typing', JSON.stringify({ name: 'boss', phase: 'typing' }));
    });
    expect(await within(dialog).findByText(/is typing/)).toBeTruthy();
    act(() => {
      overlayStream.emit('typing', JSON.stringify({ name: 'boss', phase: null }));
    });

    // Sending posts once through the shared /prompt path.
    const textarea = within(dialog).getByPlaceholderText('Type a message...');
    fireEvent.change(textarea, { target: { value: 'Hello from Projects' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /send/i }));
    await waitFor(() => expect(prompts).toHaveLength(1));
    expect(prompts[0]).toEqual({ message: 'Hello from Projects' });
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url) === '/prompt').length,
    ).toBe(1);

    // The same server SSE row reaches both screens without duplication.
    const sent = bossMsg(12, 'Hello from Projects', 'human');
    serverBoss.push(sent);
    act(() => {
      appStream.emit('message.created', JSON.stringify(sent));
      overlayStream.emit('message.created', JSON.stringify(sent));
    });
    await waitFor(() => expect(within(dialog).getAllByText('Hello from Projects')).toHaveLength(1));
    const reply = bossMsg(13, 'Boss answer');
    serverBoss.push(reply);
    act(() => {
      appStream.emit('message.created', JSON.stringify(reply));
      overlayStream.emit('message.created', JSON.stringify(reply));
    });
    await waitFor(() => expect(within(dialog).getByText('Boss answer')).toBeTruthy());

    fireEvent.click(within(dialog).getByRole('button', { name: 'Close chat' }));
    fireEvent.click(screen.getByLabelText('Chat room'));
    expect(await screen.findByText('Boss answer')).toBeTruthy();
    expect(screen.getByText('Hello from Projects')).toBeTruthy();

    // Sending from the Chat module's boss view reaches the overlay too.
    const chatTextarea = screen.getByPlaceholderText('Type a message...');
    fireEvent.change(chatTextarea, { target: { value: 'Hello from Chat' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));
    await waitFor(() => expect(prompts).toHaveLength(2));
    expect(prompts[1]).toEqual({ message: 'Hello from Chat' });
    const fromChat = bossMsg(14, 'Hello from Chat', 'human');
    serverBoss.push(fromChat);
    act(() => {
      appStream.emit('message.created', JSON.stringify(fromChat));
      overlayStream.emit('message.created', JSON.stringify(fromChat));
    });
    await waitFor(() => expect(screen.getByText('Hello from Chat')).toBeTruthy());

    fireEvent.click(screen.getByLabelText('Projects'));
    await screen.findByRole('button', { name: 'Chat with Boss' });
    fireEvent.click(screen.getByRole('button', { name: 'Chat with Boss' }));
    const again = await screen.findByRole('dialog', { name: 'Chat with Boss panel' });
    await waitFor(() => expect(within(again).getByText('Hello from Chat')).toBeTruthy());
  });
});
