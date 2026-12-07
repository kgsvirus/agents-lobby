// @vitest-environment jsdom
// Add project dialog: registering a folder from the registry and removing a
// project without its tasks.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AddProjectDialog } from '../src/components/AddProjectDialog';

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

const REGISTERED = { id: 1, name: 'TaskFlow', path: 'C:/dev/TaskFlow' };
const CANDIDATE = { name: 'Agents-Lobby', path: 'C:/dev/Agents-Lobby' };

/** Routes the two registry reads; `override` handles one request first. */
const stubFetch = (
  override: (url: string, init?: RequestInit) => Response | Promise<Response> | null,
) => {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const handled = override(url, init);
    if (handled !== null) return handled;
    if (url === '/api/projects') return jsonResponse(200, [REGISTERED]);
    // The server already drops folders that are registered.
    if (url === '/api/projects/available') return jsonResponse(200, [CANDIDATE]);
    return jsonResponse(404, { error: { code: 'not_found', message: `unexpected ${url}` } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

const renderDialog = (props: Partial<React.ComponentProps<typeof AddProjectDialog>> = {}) =>
  render(
    <AddProjectDialog
      open
      onOpenChange={() => {}}
      onChanged={() => {}}
      counts={{}}
      {...props}
    />,
  );

describe('AddProjectDialog', () => {
  it('lists available folders and hides registered ones', async () => {
    stubFetch(() => null);
    renderDialog();

    const available = await screen.findByRole('region', { name: 'Available' });
    expect(within(available).getByText('Agents-Lobby')).toBeTruthy();
    expect(within(available).getByText('C:/dev/Agents-Lobby')).toBeTruthy();
    expect(within(available).queryByText('TaskFlow')).toBeNull();

    const added = screen.getByRole('region', { name: 'Added' });
    expect(within(added).getByText('TaskFlow')).toBeTruthy();
  });

  it('adds a project and reports the change', async () => {
    const onChanged = vi.fn();
    const fetchMock = stubFetch((url, init) =>
      url === '/api/projects' && init?.method === 'POST'
        ? jsonResponse(201, { id: 2, name: 'Agents-Lobby', path: 'C:/dev/Agents-Lobby' })
        : null,
    );
    renderDialog({ onChanged });

    fireEvent.click(await screen.findByRole('button', { name: 'Add Agents-Lobby' }));

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(post?.[0]).toBe('/api/projects');
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({
      name: 'Agents-Lobby',
      path: 'C:/dev/Agents-Lobby',
    });

    const added = screen.getByRole('region', { name: 'Added' });
    expect(within(added).getByText('Agents-Lobby')).toBeTruthy();
    const available = screen.getByRole('region', { name: 'Available' });
    expect(within(available).queryByText('Agents-Lobby')).toBeNull();
  });

  it('shows an empty state when nothing is left to add', async () => {
    stubFetch((url) => (url === '/api/projects/available' ? jsonResponse(200, []) : null));
    renderDialog();

    expect(await screen.findByText('No folders left to add.')).toBeTruthy();
  });

  it('asks before removing', async () => {
    const fetchMock = stubFetch(() => null);
    renderDialog();

    fireEvent.click(await screen.findByRole('button', { name: 'Remove TaskFlow' }));

    expect(screen.getByText('Remove TaskFlow? Its tasks are kept.')).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByText('Remove TaskFlow? Its tasks are kept.')).toBeNull();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  });

  it('removes after confirmation', async () => {
    const onChanged = vi.fn();
    const fetchMock = stubFetch((url, init) =>
      url === '/api/projects/1' && init?.method === 'DELETE' ? jsonResponse(204, undefined) : null,
    );
    renderDialog({ onChanged });

    fireEvent.click(await screen.findByRole('button', { name: 'Remove TaskFlow' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    const del = fetchMock.mock.calls.find(([, init]) => init?.method === 'DELETE');
    expect(del?.[0]).toBe('/api/projects/1');
    // Fastify parses DELETE bodies: a JSON Content-Type on the empty body
    // would make the route answer 400 before the handler runs.
    expect(del?.[1]?.headers ?? {}).not.toHaveProperty('Content-Type');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Remove TaskFlow' })).toBeNull(),
    );
  });

  it('surfaces a refusal as text', async () => {
    stubFetch((url, init) =>
      url === '/api/projects/1' && init?.method === 'DELETE'
        ? jsonResponse(409, {
            error: { code: 'project_has_tasks', message: 'TaskFlow still has 3 tasks' },
          })
        : null,
    );
    renderDialog();

    fireEvent.click(await screen.findByRole('button', { name: 'Remove TaskFlow' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    expect(await screen.findByText('TaskFlow still has 3 tasks')).toBeTruthy();
    // No confirmation state left behind, and the row survives.
    expect(screen.queryByText('Remove TaskFlow? Its tasks are kept.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove TaskFlow' })).toBeTruthy();
  });

  it('disables removal and shows the count while a project has tasks', async () => {
    stubFetch(() => null);
    renderDialog({
      counts: { TaskFlow: { phases: [0, 0, 3, 0, 0, 0, 0, 0], statuses: {} } },
    });

    const remove = (await screen.findByRole('button', {
      name: 'Remove TaskFlow',
    })) as HTMLButtonElement;
    expect(remove.disabled).toBe(true);
    expect(screen.getByText('3 tasks')).toBeTruthy();
    // No confirmation state can be reached from a disabled action.
    fireEvent.click(remove);
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
  });

  it('leaves removal enabled when the project has no tasks', async () => {
    stubFetch(() => null);
    renderDialog({
      counts: { TaskFlow: { phases: [0, 0, 0, 0, 0, 0, 0, 0], statuses: {} } },
    });

    const remove = (await screen.findByRole('button', {
      name: 'Remove TaskFlow',
    })) as HTMLButtonElement;
    expect(remove.disabled).toBe(false);
    expect(screen.queryByText(/\d+ tasks?/)).toBeNull();
  });

  it('clears a pending confirmation when the dialog reopens', async () => {
    stubFetch(() => null);
    const props = { onOpenChange: () => {}, onChanged: () => {}, counts: {} };
    const { rerender } = render(<AddProjectDialog open={false} {...props} />);
    rerender(<AddProjectDialog open {...props} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Remove TaskFlow' }));
    expect(screen.getByText('Remove TaskFlow? Its tasks are kept.')).toBeTruthy();

    rerender(<AddProjectDialog open={false} {...props} />);
    rerender(<AddProjectDialog open {...props} />);

    expect(await screen.findByRole('button', { name: 'Remove TaskFlow' })).toBeTruthy();
    expect(screen.queryByText('Remove TaskFlow? Its tasks are kept.')).toBeNull();
  });

  it('disables Cancel while the removal is in flight', async () => {
    stubFetch((url, init) =>
      url === '/api/projects/1' && init?.method === 'DELETE'
        ? new Promise<Response>(() => {})
        : null,
    );
    renderDialog();

    fireEvent.click(await screen.findByRole('button', { name: 'Remove TaskFlow' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(
        true,
      );
    });
  });

  it('keeps controls disabled while a request is in flight', async () => {
    const onChanged = vi.fn();
    stubFetch((url, init) =>
      url === '/api/projects' && init?.method === 'POST'
        ? new Promise<Response>(() => {})
        : null,
    );
    renderDialog({ onChanged });

    fireEvent.click(await screen.findByRole('button', { name: 'Add Agents-Lobby' }));

    await waitFor(() => {
      const add = screen.getByRole('button', { name: 'Add Agents-Lobby' }) as HTMLButtonElement;
      expect(add.disabled).toBe(true);
    });
    expect(onChanged).not.toHaveBeenCalled();
  });
});
