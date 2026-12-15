'use client';

// Backlog panel inside the Projects module. Items page newest-first (or oldest)
// with a (created_at, id) keyset cursor; the add form has its own container and
// the list container holds only items. The create/edit/reorder/ready/drop/done/
// reopen controls are rendered only for a caller whose capabilities include
// `plan`, and reads need `read`.
import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../lib/api';
import {
  createBacklogItem,
  doneBacklogItem,
  dropBacklogItem,
  fetchBacklog,
  fetchPlanningMeta,
  moveBacklogItem,
  readyBacklogItem,
  reopenBacklogItem,
  updateBacklogItem,
  type BacklogItem,
  type BacklogSort,
} from '../lib/backlog';
import { Button } from './ui/button';
import { Input } from './ui/input';

const failureText = (err: unknown, fallback: string): string =>
  err instanceof ApiError ? err.message : fallback;

const PAGE_SIZES = [20, 50, 100] as const;
type PageSize = (typeof PAGE_SIZES)[number] | 'all';
/** All walks pages of the API maximum, never one unbounded request. */
const ALL_PAGE = 100;

interface Cursor {
  afterCreatedAt: string;
  afterId: number;
}

const cursorOf = (item: BacklogItem): Cursor => ({
  afterCreatedAt: item.created_at,
  afterId: item.id,
});

export function BacklogPanel({
  project,
  capabilities,
  reloadKey = 0,
}: {
  project: string;
  capabilities: string[];
  /** The Projects module's live-update counter; a bump refetches. */
  reloadKey?: number;
}) {
  const canRead = capabilities.includes('read');
  const canPlan = capabilities.includes('plan');
  const [items, setItems] = useState<BacklogItem[]>([]);
  const [callerKind, setCallerKind] = useState<string | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const [type, setType] = useState('');
  const [statusFilter, setStatusFilter] = useState<'open' | 'done' | 'all'>('open');
  const [typeFilter, setTypeFilter] = useState('all');
  const [acceptance, setAcceptance] = useState('');
  const [editing, setEditing] = useState<{ id: number; title: string; acceptance: string } | null>(
    null,
  );
  const [sort, setSort] = useState<BacklogSort>('newest');
  const [pageSize, setPageSize] = useState<PageSize>(20);
  const [page, setPage] = useState(1);
  // cursors[i] is the cursor that fetches page i+1; page 1 has none.
  const [cursors, setCursors] = useState<Array<Cursor | null>>([null]);
  const [nextCursor, setNextCursor] = useState<Cursor | null>(null);
  const canTerminal = callerKind === 'human' || callerKind === 'boss';
  const cursor = cursors[page - 1] ?? null;

  useEffect(() => {
    let live = true;
    fetchPlanningMeta()
      .then((meta) => {
        if (!live) return;
        setCallerKind(meta.caller_kind);
        setTypes(meta.types);
        setType((current) =>
          current !== '' && meta.types.includes(current) ? current : meta.types[0] ?? '',
        );
      })
      .catch(() => {
        if (live) setCallerKind(null);
      });
    return () => {
      live = false;
    };
  }, []);

  // One project at a time: a switch restarts at page 1 with the default Open view.
  useEffect(() => {
    setPage(1);
    setCursors([null]);
    setStatusFilter('open');
    setTypeFilter('all');
  }, [project]);

  // The visible view: same sort, page size and cursor. Mutations refetch it.
  const refresh = useCallback(async () => {
    if (!canRead) return;
    // Open is the work queue (open + ready), requested as the server's active filter.
    const statusParam =
      statusFilter === 'open' ? 'active' : statusFilter === 'done' ? 'done' : undefined;
    if (pageSize === 'all') {
      const all: BacklogItem[] = [];
      let at: Cursor | null = null;
      for (;;) {
        const rows = await fetchBacklog(project, {
          sort,
          ...(statusParam === undefined ? {} : { status: statusParam }),
          ...(typeFilter === 'all' ? {} : { type: typeFilter }),
          limit: ALL_PAGE,
          ...(at === null
            ? {}
            : { afterCreatedAt: at.afterCreatedAt, afterId: at.afterId }),
        });
        all.push(...rows);
        const last = rows[rows.length - 1];
        if (rows.length < ALL_PAGE || last === undefined) break;
        at = cursorOf(last);
      }
      setItems(all);
      setNextCursor(null);
      return;
    }
    const rows = await fetchBacklog(project, {
      sort,
      ...(statusParam === undefined ? {} : { status: statusParam }),
      ...(typeFilter === 'all' ? {} : { type: typeFilter }),
      limit: pageSize,
      ...(cursor === null
        ? {}
        : { afterCreatedAt: cursor.afterCreatedAt, afterId: cursor.afterId }),
    });
    setItems(rows);
    const last = rows[rows.length - 1];
    setNextCursor(rows.length === pageSize && last !== undefined ? cursorOf(last) : null);
  }, [canRead, pageSize, project, sort, cursor, statusFilter, typeFilter]);

  useEffect(() => {
    let live = true;
    refresh()
      .then(() => {
        if (live) setError('');
      })
      .catch((err: unknown) => {
        if (live) setError(failureText(err, 'Could not load the backlog'));
      });
    return () => {
      live = false;
    };
  }, [refresh, reloadKey]);

  // One place for a mutation: busy flag, refusal text, then a fresh read of
  // the CURRENT view (page, size and sort included).
  const run = async (action: () => Promise<unknown>, fallback: string): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      await action();
      await refresh();
    } catch (err) {
      setError(failureText(err, fallback));
    } finally {
      setBusy(false);
    }
  };

  const add = () => {
    const name = title.trim();
    if (name === '' || busy) return;
    void run(async () => {
      await createBacklogItem({
        project,
        title: name,
        type,
        ...(acceptance.trim() === '' ? {} : { acceptance_criteria: acceptance }),
      });
      setTitle('');
      setAcceptance('');
    }, 'Could not create the item');
  };

  const saveEdit = () => {
    if (editing === null || busy) return;
    void run(async () => {
      await updateBacklogItem(editing.id, {
        title: editing.title,
        acceptance_criteria: editing.acceptance.trim() === '' ? null : editing.acceptance,
      });
      setEditing(null);
    }, 'Could not update the item');
  };

  const move = (index: number, afterId: number | null) => {
    const item = items[index];
    if (item === undefined || busy) return;
    void run(() => moveBacklogItem(item.id, afterId), 'Could not reorder the item');
  };

  const changePageSize = (size: PageSize): void => {
    setPageSize(size);
    // A new page size always starts at the newest page.
    setPage(1);
    setCursors([null]);
  };

  const changeSort = (next: BacklogSort): void => {
    // A different order invalidates every keyset cursor: restart at page 1.
    setSort(next);
    setPage(1);
    setCursors([null]);
  };

  const changeStatusFilter = (next: 'open' | 'done' | 'all'): void => {
    setStatusFilter(next);
    setPage(1);
    setCursors([null]);
  };

  const changeTypeFilter = (next: string): void => {
    setTypeFilter(next);
    setPage(1);
    setCursors([null]);
  };

  const nextPage = (): void => {
    if (nextCursor === null) return;
    setCursors((previous) => {
      const next = previous.slice(0, page);
      next[page] = nextCursor;
      return next;
    });
    setPage(page + 1);
  };

  if (!canRead) {
    return (
      <section aria-label="Backlog" className="rounded-lg border border-border bg-card p-3">
        <p className="text-sm text-muted-foreground">No backlog access for this caller.</p>
      </section>
    );
  }

  return (
    <section aria-label="Backlog" className="rounded-lg border border-border bg-card p-3">
      <h2 className="text-sm font-semibold text-foreground">Backlog</h2>

      {error !== '' && <p className="mt-1 text-sm text-destructive">{error}</p>}

      {canPlan && (
        <section
          aria-label="Add backlog item"
          className="mt-2 rounded-md border border-border bg-background p-2"
        >
          <form
            className="flex flex-wrap items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              add();
            }}
          >
            <Input
              aria-label="New backlog item title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="New item"
              autoComplete="off"
            />
            <select
              aria-label="New backlog item type"
              className="h-8 rounded-md border border-border bg-background px-2 text-sm"
              value={type}
              onChange={(event) => setType(event.target.value)}
            >
              {types.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
            <Input
              aria-label="New backlog item acceptance criteria"
              value={acceptance}
              onChange={(event) => setAcceptance(event.target.value)}
              placeholder="Acceptance criteria"
              autoComplete="off"
            />
            <Button type="submit" size="sm" disabled={busy || title.trim() === ''}>
              Add item
            </Button>
          </form>
        </section>
      )}

      {canPlan && canTerminal && (
        <div className="mt-2 flex items-center gap-1.5">
          <Input
            aria-label="Override reason"
            value={overrideReason}
            onChange={(event) => setOverrideReason(event.target.value)}
            placeholder="Override reason (completion without task links)"
            autoComplete="off"
          />
        </div>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
        <label className="flex items-center gap-1">
          Status:
          <select
            aria-label="Filter backlog by status"
            value={statusFilter}
            onChange={(event) =>
              changeStatusFilter(
                event.target.value === 'done'
                  ? 'done'
                  : event.target.value === 'all'
                    ? 'all'
                    : 'open',
              )
            }
            className="h-6 cursor-pointer rounded-md border border-border bg-background px-1 text-[11px] text-foreground focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
          >
            <option value="open">Open</option>
            <option value="done">Done</option>
            <option value="all">All</option>
          </select>
        </label>

        <label className="flex items-center gap-1">
          Type:
          <select
            aria-label="Filter backlog by type"
            value={typeFilter}
            onChange={(event) => changeTypeFilter(event.target.value)}
            className="h-6 cursor-pointer rounded-md border border-border bg-background px-1 text-[11px] text-foreground focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
          >
            <option value="all">All</option>
            {types.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>

        <label className="flex items-center gap-1">
          Sort:
          <select
            aria-label="Sort backlog items"
            value={sort}
            onChange={(event) => changeSort(event.target.value === 'oldest' ? 'oldest' : 'newest')}
            className="h-6 cursor-pointer rounded-md border border-border bg-background px-1 text-[11px] text-foreground focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
          >
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
          </select>
        </label>

        <fieldset className="flex items-center gap-2">
          <legend className="float-left mr-1">Show</legend>
          {[...PAGE_SIZES, 'all' as const].map((size) => (
            <label key={String(size)} className="flex items-center gap-1">
              <input
                type="radio"
                name="backlog-page-size"
                aria-label={`Items per page ${size === 'all' ? 'All' : size}`}
                checked={pageSize === size}
                onChange={() => changePageSize(size)}
                className="size-3.5 accent-blue-600"
              />
              {size === 'all' ? 'All' : size}
            </label>
          ))}
        </fieldset>

        {pageSize !== 'all' && (
          <div className="ml-auto flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Previous backlog page"
              disabled={page <= 1}
              onClick={() => setPage((current) => Math.max(1, current - 1))}
              className="h-6 cursor-pointer rounded-md border border-border bg-background px-1.5 text-[11px] text-foreground hover:bg-accent disabled:cursor-default disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
            >
              Prev
            </button>
            <span>Page {page}</span>
            <button
              type="button"
              aria-label="Next backlog page"
              disabled={nextCursor === null}
              onClick={nextPage}
              className="h-6 cursor-pointer rounded-md border border-border bg-background px-1.5 text-[11px] text-foreground hover:bg-accent disabled:cursor-default disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
            >
              Next
            </button>
          </div>
        )}
      </div>

      <section aria-label="Backlog items" className="mt-2">
        <ul className="flex flex-col gap-1">
          {items.map((item, index) => (
            <li key={item.id} className="flex flex-wrap items-center gap-1.5 text-sm">
              {editing?.id === item.id ? (
                <>
                  <Input
                    aria-label={`Edit title ${item.title}`}
                    value={editing.title}
                    onChange={(event) => setEditing({ ...editing, title: event.target.value })}
                  />
                  <Input
                    aria-label={`Edit acceptance criteria ${item.title}`}
                    value={editing.acceptance}
                    onChange={(event) => setEditing({ ...editing, acceptance: event.target.value })}
                    placeholder="Acceptance criteria"
                  />
                  <Button size="sm" disabled={busy} onClick={saveEdit}>
                    Save {item.title}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setEditing(null)}>
                    Cancel
                  </Button>
                </>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate">
                    #{item.number} {item.title}
                    <span className="ml-1.5 text-xs text-muted-foreground">
                      {item.type} - {item.status} - {item.linked_tasks_done}/{item.linked_tasks}{' '}
                      tasks Done
                      {item.sprint != null
                        ? ` - Sprint #${item.sprint.number} ${item.sprint.name}`
                        : ''}
                    </span>
                  </span>
                  {canPlan && (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Move ${item.title} up`}
                        disabled={busy || index === 0}
                        onClick={() => move(index, index < 2 ? null : items[index - 2]!.id)}
                      >
                        Up
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Move ${item.title} down`}
                        disabled={busy || index === items.length - 1}
                        onClick={() => move(index, items[index + 1]!.id)}
                      >
                        Down
                      </Button>
                      {(item.status === 'open' || item.status === 'ready') && (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Edit ${item.title}`}
                            disabled={busy}
                            onClick={() =>
                              setEditing({
                                id: item.id,
                                title: item.title,
                                acceptance: item.acceptance_criteria ?? '',
                              })
                            }
                          >
                            Edit
                          </Button>
                          {item.status === 'open' && (
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`Mark ${item.title} ready`}
                              disabled={busy}
                              onClick={() =>
                                void run(
                                  () => readyBacklogItem(item.id),
                                  'Could not mark the item ready',
                                )
                              }
                            >
                              Ready
                            </Button>
                          )}
                          {item.status === 'ready' && canTerminal && (
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={`Complete ${item.title}`}
                              disabled={busy}
                              onClick={() =>
                                void run(
                                  () =>
                                    doneBacklogItem(
                                      item.id,
                                      overrideReason.trim() === ''
                                        ? undefined
                                        : overrideReason.trim(),
                                    ),
                                  'Could not complete the item',
                                )
                              }
                            >
                              Done
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Drop ${item.title}`}
                            disabled={busy}
                            onClick={() =>
                              void run(() => dropBacklogItem(item.id), 'Could not drop the item')
                            }
                          >
                            Drop
                          </Button>
                        </>
                      )}
                      {(item.status === 'done' || item.status === 'dropped') && canTerminal && (
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Reopen ${item.title}`}
                          disabled={busy}
                          onClick={() =>
                            void run(() => reopenBacklogItem(item.id), 'Could not reopen the item')
                          }
                        >
                          Reopen
                        </Button>
                      )}
                    </>
                  )}
                </>
              )}
            </li>
          ))}
          {items.length === 0 && (
            <li className="text-sm text-muted-foreground">No backlog items yet.</li>
          )}
        </ul>
      </section>
    </section>
  );
}
