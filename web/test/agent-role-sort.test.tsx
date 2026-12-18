// @vitest-environment jsdom
// Role-sorted agent lists: one shared helper orders displayed role labels
// scrum-master, product-architect, senior-developer, developer, qa-reviewer,
// devops-maintainer, then other labels alphabetically, then unlabeled; ties
// alphabetical by name. Applied to the Projects sidebar, Coordination agents
// table and Chat sidebar project agent list.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ProjectsNav } from '../src/components/ProjectsSidebar';
import { CoordinationPanel } from '../src/components/CoordinationPanel';
import { ChatNav } from '../src/components/Sidebar';
import { sortAgentsByRole } from '../src/lib/api';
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

type Entry = {
  name: string;
  role?: string | null;
  agent?: string | null;
};

const ENTRIES: Entry[] = [
  { name: 'NoRole', role: null, agent: null },
  { name: 'Dummy', role: 'coordinator' },
  { name: 'Mani', role: 'developer' },
  { name: 'porty', role: null, agent: 'build' },
  { name: 'Mangesh', role: 'developer', agent: 'senior-developer' },
  { name: 'Muskan', role: 'devops-maintainer' },
  { name: 'Nia', role: 'qa-reviewer' },
  { name: 'Jap', role: 'product-architect' },
  { name: 'Sumit', role: 'scrum-master' },
  { name: 'Zed', role: 'developer' },
];

const EXPECTED_ORDER = [
  'Sumit', // scrum-master
  'Jap', // product-architect
  'Mangesh', // senior-developer via the session agent file
  'Mani', // developer (alphabetical tie)
  'Zed', // developer
  'Nia', // qa-reviewer
  'Muskan', // devops-maintainer
  'porty', // build - other label, alphabetical
  'Dummy', // coordinator - other label, alphabetical
  'NoRole', // no label last
];

const coordAgent = (entry: Entry): CoordinationAgent => ({
  name: entry.name,
  project: 'TaskFlow',
  role: entry.role ?? null,
  agent: entry.agent ?? null,
  capabilities: ['read'],
  presence: { state: 'idle', lastActivityAt: null, detail: null },
  workload: { openTasks: 0, activeTasks: 0 },
  lastSeenAt: null,
});

const assertDocumentOrder = (elements: HTMLElement[]) => {
  for (let i = 0; i < elements.length - 1; i++) {
    expect(
      elements[i]!.compareDocumentPosition(elements[i + 1]!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  }
};

describe('agent role sort', () => {
  it('orders labels by the fixed role order, then other labels alphabetically, then unlabeled; ties by name', () => {
    const sorted = sortAgentsByRole(ENTRIES);
    expect(sorted.map((a) => a.name)).toEqual(EXPECTED_ORDER);
    // Input is not mutated.
    expect(ENTRIES[0]!.name).toBe('NoRole');
  });

  it('Projects sidebar sorts expanded agent rows by displayed role label', () => {
    render(
      <ProjectsNav
        projects={['TaskFlow']}
        agents={ENTRIES.map(coordAgent)}
        selected="TaskFlow"
        expanded={new Set(['TaskFlow'])}
        onToggleExpand={() => {}}
        onSelectProject={() => {}}
        onAddProject={() => {}}
      />,
    );
    const list = screen.getByRole('list', { name: 'TaskFlow agents' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((item) => item.querySelector('span.block')?.textContent)).toEqual(
      EXPECTED_ORDER,
    );
  });

  it('Coordination agents table sorts rows by displayed role label', async () => {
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
        agents={ENTRIES.map(coordAgent)}
      />,
    );
    const table = screen.getByRole('region', { name: 'Coordination agents' });
    const rows = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) => row.querySelector('td')?.textContent);
    expect(rows).toEqual(EXPECTED_ORDER);
  });

  it('Chat sidebar sorts project agents by displayed role label and keeps sort through search', () => {
    render(
      <ChatNav
        agents={ENTRIES.map((entry) => ({
          name: entry.name,
          project: 'TaskFlow',
          ...(entry.role ? { role: entry.role } : {}),
          ...(entry.agent ? { agent: entry.agent } : {}),
        }))}
        recents={[]}
        lastActivity={{}}
        view={{ kind: 'boss' }}
        collapsed={new Set()}
        onToggleExpand={() => {}}
        onSelect={() => {}}
      />,
    );
    const buttons = EXPECTED_ORDER.map((name) =>
      screen.getByRole('button', { name: new RegExp(`^${name}`) }),
    );
    assertDocumentOrder(buttons);

    // Filtering by name keeps the relative order and hides non-matches.
    fireEvent.change(screen.getByPlaceholderText('Search conversations...'), {
      target: { value: 'm' },
    });
    const matched = ['Sumit', 'Mangesh', 'Mani', 'Muskan', 'Dummy'].map((name) =>
      screen.getByRole('button', { name: new RegExp(`^${name}`) }),
    );
    assertDocumentOrder(matched);
    for (const hidden of ['Jap', 'Nia', 'porty', 'NoRole', 'Zed']) {
      expect(screen.queryByRole('button', { name: new RegExp(`^${hidden}`) })).toBeNull();
    }
  });
});
