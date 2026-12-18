// @vitest-environment jsdom
// Agent label display rule: the live session agent file when present, else the
// registry role, in all five label places (Projects sidebar, Coordination agent
// table, FlowBoard card owner, Coordination task rows, Chat sidebar).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { ProjectsNav } from '../src/components/ProjectsSidebar';
import { CoordinationPanel } from '../src/components/CoordinationPanel';
import { FlowBoard } from '../src/components/FlowBoard';
import { ChatNav } from '../src/components/Sidebar';
import type { CoordinationAgent } from '../src/lib/coordination';
import type { TaskListItem } from '../src/lib/tasks';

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

const agent = (over: Partial<CoordinationAgent> & { name: string }): CoordinationAgent => ({
  project: 'TaskFlow',
  role: null,
  agent: null,
  capabilities: ['read'],
  presence: { state: 'idle', lastActivityAt: null, detail: null },
  workload: { openTasks: 0, activeTasks: 0 },
  lastSeenAt: null,
  ...over,
});

const AGENTS: CoordinationAgent[] = [
  agent({ name: 'Mangesh', role: 'developer', agent: 'senior-developer' }),
  agent({ name: 'porty', role: null, agent: 'build' }),
  agent({ name: 'Sumit', role: 'scrum-master', agent: null }),
  agent({ name: 'Offline', role: 'developer', agent: null }),
];

describe('agent labels', () => {
  it('Projects sidebar shows the session agent file and falls back to the role', () => {
    render(
      <ProjectsNav
        projects={['TaskFlow']}
        agents={AGENTS}
        selected="TaskFlow"
        expanded={new Set(['TaskFlow'])}
        onToggleExpand={() => {}}
        onSelectProject={() => {}}
        onAddProject={() => {}}
      />,
    );
    const list = screen.getByRole('list', { name: 'TaskFlow agents' });
    expect(within(within(list).getByText('Mangesh').closest('li')!).getByText('senior-developer')).toBeTruthy();
    expect(within(within(list).getByText('porty').closest('li')!).getByText('build')).toBeTruthy();
    expect(within(within(list).getByText('Sumit').closest('li')!).getByText('scrum-master')).toBeTruthy();
    expect(within(within(list).getByText('Offline').closest('li')!).getByText('developer')).toBeTruthy();
  });

  it('Coordination agent table and task rows show the session agent file before the role', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.startsWith('/api/coordination/blockers')) return jsonResponse(200, []);
        if (url.startsWith('/api/coordination/history')) return jsonResponse(200, []);
        return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
      }),
    );
    render(
      <CoordinationPanel
        project="TaskFlow"
        capabilities={['read']}
        agents={AGENTS}
        tasks={[
          {
            id: 7,
            title: 'Senior work',
            assignee: 'Mangesh',
            assignee_role: 'developer',
            assignee_agent: 'senior-developer',
            status: 'Ready for testing',
          },
          {
            id: 8,
            title: 'Fallback work',
            assignee: 'Offline',
            assignee_role: 'developer',
            assignee_agent: null,
            status: 'Ready for testing',
          },
        ]}
      />,
    );
    const table = screen.getByRole('region', { name: 'Coordination agents' });
    expect(
      within(within(table).getByRole('row', { name: /Mangesh/ })).getByText('senior-developer'),
    ).toBeTruthy();
    expect(within(within(table).getByRole('row', { name: /porty/ })).getByText('build')).toBeTruthy();
    expect(
      within(within(table).getByRole('row', { name: /Offline/ })).getByText('developer'),
    ).toBeTruthy();
    expect(screen.getByText(/#7 Senior work - Mangesh \(senior-developer\)/)).toBeTruthy();
    expect(screen.getByText(/#8 Fallback work - Offline \(developer\)/)).toBeTruthy();
  });

  it('FlowBoard card owner shows the session agent file and falls back to the role', () => {
    const item = (over: Partial<TaskListItem>): TaskListItem => ({
      id: 1,
      project: 'TaskFlow',
      phase: 4,
      title: 'Card',
      description: null,
      assignee: 'Mangesh',
      assignee_role: 'developer',
      assignee_agent: 'senior-developer',
      status: 'On-going',
      tag: null,
      backlog_item_id: null,
      backlog_item: null,
      revision: 1,
      implementation_ref: null,
      implementation_ref_norm: '',
      approval: { revision: 1, implementation_ref_norm: '', decision: null, bypass_kind: null },
      created_at: '2026-12-19T00:00:00.000Z',
      updated_at: '2026-12-19T00:00:00.000Z',
      blocked_by: [],
      ...over,
    });
    render(
      <FlowBoard
        phases={['Planning', 'Requirements', 'System Design', 'Implementation plan', 'Implementation', 'Testing', 'Deployment', 'Maintenance']}
        phaseFilter={null}
        onPhaseFilter={() => {}}
        statuses={['To do', 'On-going', 'Ready for testing', 'Testing', 'For approval', 'Done']}
        project="TaskFlow"
        items={[
          item({ id: 1, title: 'Senior card' }),
          item({
            id: 2,
            title: 'Fallback card',
            assignee: 'Offline',
            assignee_agent: null,
          }),
        ]}
      />,
    );
    expect(screen.getByText('Mangesh (senior-developer)')).toBeTruthy();
    expect(screen.getByText('Offline (developer)')).toBeTruthy();
  });

  it('Chat sidebar shows the session agent file before the role', () => {
    render(
      <ChatNav
        agents={[
          { name: 'Mangesh', project: 'TaskFlow', role: 'developer', agent: 'senior-developer' },
          { name: 'porty', project: 'TaskFlow', agent: 'build' },
          { name: 'Sumit', project: 'TaskFlow', role: 'scrum-master' },
        ]}
        recents={[]}
        lastActivity={{}}
        view={{ kind: 'boss' }}
        collapsed={new Set()}
        onToggleExpand={() => {}}
        onSelect={() => {}}
      />,
    );
    expect(screen.getByText('Mangesh - senior-developer')).toBeTruthy();
    expect(screen.getByText('porty - build')).toBeTruthy();
    expect(screen.getByText('Sumit - Scrum-Master')).toBeTruthy();
  });
});
