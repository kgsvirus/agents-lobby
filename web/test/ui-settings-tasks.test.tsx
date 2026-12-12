// @vitest-environment jsdom
// Task settings: tag administration and the role capability matrix.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SettingsDialog } from '../src/components/SettingsDialog';
import { Rail } from '../src/components/Rail';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const jsonResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  }) as unknown as Response;

const ROLES = [
  { role: 'developer', capabilities: ['read', 'create'] },
  { role: 'qa-reviewer', capabilities: [] },
];

const CAPABILITIES = ['read', 'create', 'update', 'assign', 'claim', 'move', 'comment', 'plan', 'approve'];

/** Routes the two settings reads; `override` handles one request first. */
const stubFetch = (
  override: (url: string, init?: RequestInit) => Response | null,
) => {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const handled = override(url, init);
    if (handled !== null) return handled;
    if (url === '/api/settings/tags') return jsonResponse(200, [{ id: 1, name: 'spec' }]);
    if (url === '/api/settings/roles') return jsonResponse(200, ROLES);
    return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

const renderDialog = (section: 'tags' | 'roles' = 'tags') =>
  render(<SettingsDialog open section={section} onOpenChange={() => {}} />);

describe('SettingsDialog', () => {
  it('lists tags and creates a new one', async () => {
    const fetchMock = stubFetch((url, init) => {
      if (url === '/api/settings/tags' && init?.method === 'POST') {
        return jsonResponse(200, { id: 3, name: 'spike' });
      }
      return null;
    });
    renderDialog();

    expect(await screen.findByText('spec')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('New tag name'), { target: { value: '  spike  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(await screen.findByText('spike')).toBeTruthy();
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(post?.[0]).toBe('/api/settings/tags');
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ name: 'spike' });
  });

  it('surfaces tag_in_use on delete', async () => {
    const fetchMock = stubFetch((url, init) => {
      if (url === '/api/settings/tags/1' && init?.method === 'DELETE') {
        return jsonResponse(409, {
          error: { code: 'tag_in_use', message: 'tag 1 is referenced by a task' },
        });
      }
      return null;
    });
    renderDialog();

    expect(await screen.findByText('spec')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete spec' }));

    expect(await screen.findByText('tag 1 is referenced by a task')).toBeTruthy();
    // A refused delete keeps the tag in the last good list.
    expect(screen.getByText('spec')).toBeTruthy();
    // Fastify parses DELETE bodies: a JSON Content-Type on the empty body
    // would make the route answer 400 before the handler runs.
    const del = fetchMock.mock.calls.find(([, init]) => init?.method === 'DELETE');
    expect(del?.[0]).toBe('/api/settings/tags/1');
    expect(del?.[1]?.headers ?? {}).not.toHaveProperty('Content-Type');
  });

  it('shows only the requested section', async () => {
    stubFetch(() => null);
    const tags = renderDialog('tags');

    expect(await screen.findByText('spec')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Tags' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'developer' })).toBeNull();
    tags.unmount();

    renderDialog('roles');
    expect(await screen.findByRole('group', { name: 'developer' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Roles' })).toBeTruthy();
    expect(screen.queryByLabelText('New tag name')).toBeNull();
  });

  it('renders one checkbox per capability for each role', async () => {
    stubFetch(() => null);
    renderDialog('roles');

    const developer = await screen.findByRole('group', { name: 'developer' });
    expect(within(developer).getAllByRole('checkbox')).toHaveLength(9);
    for (const capability of CAPABILITIES) {
      expect(within(developer).getByRole('checkbox', { name: capability })).toBeTruthy();
    }

    const qa = screen.getByRole('group', { name: 'qa-reviewer' });
    expect(within(qa).getAllByRole('checkbox')).toHaveLength(9);
  });

  it('saves a changed capability set', async () => {
    const fetchMock = stubFetch((url, init) =>
      url === '/api/settings/roles/developer' && init?.method === 'PUT'
        ? jsonResponse(200, { role: 'developer', capabilities: ['read', 'create', 'assign'] })
        : null,
    );
    renderDialog('roles');

    const developer = await screen.findByRole('group', { name: 'developer' });
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(within(developer).getByRole('checkbox', { name: 'assign' }));
    expect(screen.getByText('1 changed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(true);
    });
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT');
    expect(put?.[0]).toBe('/api/settings/roles/developer');
    expect(JSON.parse(String(put?.[1]?.body))).toEqual({
      capabilities: ['read', 'create', 'assign'],
      vocabulary: CAPABILITIES,
    });
  });

  it('saves every changed role from the single Save button', async () => {
    const fetchMock = stubFetch((url, init) => {
      if (init?.method === 'PUT' && url.startsWith('/api/settings/roles/')) {
        const role = url.slice('/api/settings/roles/'.length);
        return jsonResponse(200, {
          role,
          capabilities: JSON.parse(String(init.body)).capabilities,
        });
      }
      return null;
    });
    renderDialog('roles');

    const developer = await screen.findByRole('group', { name: 'developer' });
    const qa = screen.getByRole('group', { name: 'qa-reviewer' });
    fireEvent.click(within(developer).getByRole('checkbox', { name: 'move' }));
    fireEvent.click(within(qa).getByRole('checkbox', { name: 'read' }));
    expect(screen.getByText('2 changed')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(2);
    });
    const urls = fetchMock.mock.calls
      .filter(([, init]) => init?.method === 'PUT')
      .map(([url]) => url);
    expect(urls).toEqual(['/api/settings/roles/developer', '/api/settings/roles/qa-reviewer']);
  });
});

describe('Rail settings entry', () => {
  it('hides the menu entry when the principal is not human', async () => {
    const stubPrincipal = (kind: string) => {
      const fetchMock = vi.fn(async (url: string) =>
        url === '/api/auth-mode'
          ? jsonResponse(200, { mode: 'identity' })
          : url === '/api/principal'
            ? jsonResponse(200, { name: 'greg', kind })
            : jsonResponse(404, { error: { code: 'not_found', message: url } }),
      );
      vi.stubGlobal('fetch', fetchMock);
      return fetchMock;
    };

    const agentFetch = stubPrincipal('agent');
    const first = render(
      <Rail module="chat" onModule={() => {}} theme="dark" onTheme={() => {}} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await screen.findByText('Connection');
    await waitFor(() => {
      expect(agentFetch.mock.calls.some(([url]) => url === '/api/principal')).toBe(true);
    });
    expect(screen.queryByText('Tags')).toBeNull();
    expect(screen.queryByText('Board')).toBeNull();
    first.unmount();

    stubPrincipal('human');
    render(<Rail module="chat" onModule={() => {}} theme="dark" onTheme={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(await screen.findByText('Tags')).toBeTruthy();
    expect(screen.getByText('Roles')).toBeTruthy();
    expect(screen.getByText('Board')).toBeTruthy();
  });

  it('shows the menu entry in open mode', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === '/api/auth-mode'
          ? jsonResponse(200, { mode: 'open' })
          : jsonResponse(404, { error: { code: 'not_found', message: url } }),
      ),
    );
    render(<Rail module="chat" onModule={() => {}} theme="dark" onTheme={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(await screen.findByText('Tags')).toBeTruthy();
    expect(screen.getByText('Roles')).toBeTruthy();
  });
});
