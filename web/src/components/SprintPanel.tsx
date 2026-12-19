'use client';

// Sprint panel inside the Projects module. The list and history are reads; the
// create/edit/start/complete/cancel and membership controls need `plan`, the
// same gate the server applies. One active sprint per project is a server rule;
// the Start button is additionally disabled until a goal and an item exist.
import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../lib/api';
import { fetchBacklog, type BacklogItem } from '../lib/backlog';
import {
  addSprintItem,
  cancelSprint,
  completeSprint,
  createSprint,
  fetchSprint,
  fetchSprints,
  removeSprintItem,
  startSprint,
  updateSprint,
  type Sprint,
  type SprintDetail,
  type SprintOutcomeFilter,
  type SprintStatusFilter,
} from '../lib/sprints';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { SprintReviewPanel } from './SprintReviewPanel';

const failureText = (err: unknown, fallback: string): string =>
  err instanceof ApiError ? err.message : fallback;

/** All walks pages of the API maximum, never one unbounded request. */
const ALL_PAGE = 100;
interface SprintCursor {
  afterCreatedAt: string;
  afterId: number;
}

const isTerminal = (status: string): boolean => status === 'completed' || status === 'cancelled';

interface EditState {
  id: number;
  name: string;
  goal: string;
  start: string;
  end: string;
}

export function SprintPanel({
  project,
  capabilities,
  reloadKey = 0,
  onChanged,
}: {
  project: string;
  capabilities: string[];
  reloadKey?: number;
  /** A successful mutation asks the owner to refresh its sprint total. */
  onChanged?: () => void;
}) {
  const canRead = capabilities.includes('read');
  const canPlan = capabilities.includes('plan');
  const [sprints, setSprints] = useState<Sprint[]>([]);
  const [backlog, setBacklog] = useState<BacklogItem[]>([]);
  const [selected, setSelected] = useState<SprintDetail | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [editing, setEditing] = useState<EditState | null>(null);
  const [scheduleId, setScheduleId] = useState('');
  const [carryoverTo, setCarryoverTo] = useState('');
  // Sprint list paging: newest first by default, radio 20/50/100/All, and a
  // (created_at, id) keyset cursor per page.
  const [sprintSort, setSprintSort] = useState<'newest' | 'oldest'>('newest');
  const [sprintStatus, setSprintStatus] = useState<'' | SprintStatusFilter>('');
  const [sprintOutcome, setSprintOutcome] = useState<'' | SprintOutcomeFilter>('');
  const [sprintSearch, setSprintSearch] = useState('');
  const [sprintPageSize, setSprintPageSize] = useState<20 | 50 | 100 | 'all'>(20);
  const [sprintPage, setSprintPage] = useState(1);
  const [sprintCursors, setSprintCursors] = useState<Array<SprintCursor | null>>([null]);
  const [nextSprintCursor, setNextSprintCursor] = useState<SprintCursor | null>(null);

  // Every panel below the project header is mounted once and re-used when the
  // caller switches project, so per-project selection must be dropped: a sprint
  // detail (and its controls) must never be shown under another project.
  useEffect(() => {
    setSelected(null);
    setEditing(null);
    setScheduleId('');
    setCarryoverTo('');
    setError('');
    // The list belongs to the previous project until the refetch lands: empty it
    // so a stale row (and its Open control) is never shown under the new header.
    setSprints([]);
    setBacklog([]);
    setSprintStatus('');
    setSprintOutcome('');
    setSprintSearch('');
    setSprintPage(1);
    setSprintCursors([null]);
  }, [project]);

  const resetSprintPaging = (): void => {
    setSprintPage(1);
    setSprintCursors([null]);
  };

  const refreshList = useCallback(async () => {
    if (!canRead) return;
    const backlogPromise = fetchBacklog(project);
    const search = sprintSearch.trim();
    const filters = {
      ...(sprintStatus === '' ? {} : { status: sprintStatus }),
      ...(sprintOutcome === '' ? {} : { outcome: sprintOutcome }),
      ...(search === '' ? {} : { search }),
    };
    let nextSprints: Sprint[];
    if (sprintPageSize === 'all') {
      nextSprints = [];
      let at: SprintCursor | null = null;
      for (;;) {
        const rows = await fetchSprints(project, {
          ...filters,
          sort: sprintSort,
          limit: ALL_PAGE,
          ...(at === null
            ? {}
            : { afterCreatedAt: at.afterCreatedAt, afterId: at.afterId }),
        });
        nextSprints.push(...rows);
        const last = rows[rows.length - 1];
        if (rows.length < ALL_PAGE || last === undefined) break;
        at = { afterCreatedAt: last.created_at, afterId: last.id };
      }
      setNextSprintCursor(null);
    } else {
      const cursor = sprintCursors[sprintPage - 1] ?? null;
      nextSprints = await fetchSprints(project, {
        ...filters,
        sort: sprintSort,
        limit: sprintPageSize,
        ...(cursor === null
          ? {}
          : { afterCreatedAt: cursor.afterCreatedAt, afterId: cursor.afterId }),
      });
      const last = nextSprints[nextSprints.length - 1];
      setNextSprintCursor(
        nextSprints.length === sprintPageSize && last !== undefined
          ? { afterCreatedAt: last.created_at, afterId: last.id }
          : null,
      );
    }
    const nextBacklog = await backlogPromise;
    setSprints(nextSprints);
    setBacklog(nextBacklog);
  }, [
    project,
    canRead,
    sprintSort,
    sprintStatus,
    sprintOutcome,
    sprintSearch,
    sprintPageSize,
    sprintPage,
    sprintCursors,
  ]);

  useEffect(() => {
    let live = true;
    refreshList()
      .then(() => {
        if (live) setError('');
      })
      .catch((err: unknown) => {
        if (live) setError(failureText(err, 'Could not load the sprints'));
      });
    return () => {
      live = false;
    };
  }, [refreshList, reloadKey]);

  // One place for a mutation: busy flag, refusal text, a fresh list, and a
  // fresh detail for the sprint the caller is looking at.
  const run = async (
    action: () => Promise<unknown>,
    fallback: string,
    keepSelected = true,
  ): Promise<void> => {
    setBusy(true);
    setError('');
    const selectedId = selected?.id;
    try {
      await action();
      await refreshList();
      onChanged?.();
      if (keepSelected && selectedId !== undefined) {
        setSelected(await fetchSprint(selectedId));
      }
    } catch (err) {
      setError(failureText(err, fallback));
    } finally {
      setBusy(false);
    }
  };

  const submitCreate = () => {
    const value = name.trim();
    if (value === '' || busy) return;
    void run(async () => {
      await createSprint({
        project,
        name: value,
        ...(goal.trim() === '' ? {} : { goal: goal.trim() }),
        ...(startDate === '' ? {} : { start_date: startDate }),
        ...(endDate === '' ? {} : { end_date: endDate }),
      });
      setName('');
      setGoal('');
      setStartDate('');
      setEndDate('');
    }, 'Could not create the sprint', false);
  };

  const submitEdit = () => {
    if (editing === null || busy) return;
    void run(async () => {
      await updateSprint(editing.id, {
        name: editing.name,
        goal: editing.goal.trim() === '' ? null : editing.goal,
        start_date: editing.start === '' ? null : editing.start,
        end_date: editing.end === '' ? null : editing.end,
      });
      setEditing(null);
    }, 'Could not update the sprint');
  };

  const openSprint = (id: number) => {
    void (async () => {
      setBusy(true);
      setError('');
      try {
        setSelected(await fetchSprint(id));
      } catch (err) {
        setError(failureText(err, 'Could not open the sprint'));
      } finally {
        setBusy(false);
      }
    })();
  };

  const addItem = () => {
    if (selected === null || scheduleId === '' || busy) return;
    void run(async () => {
      await addSprintItem(selected.id, Number(scheduleId));
      setScheduleId('');
    }, 'Could not schedule the item');
  };

  if (!canRead) {
    return (
      <section aria-label="Sprints" className="rounded-lg border border-border bg-card p-3">
        <p className="text-sm text-muted-foreground">No sprint access for this caller.</p>
      </section>
    );
  }

  const openSprints = sprints.filter((sprint) => !isTerminal(sprint.status));
  const history = sprints.filter((sprint) => isTerminal(sprint.status));
  const plannedTargets = sprints.filter((sprint) => sprint.status === 'planned');
  const scheduleChoices = backlog.filter((item) => item.status === 'ready');

  return (
    <section aria-label="Sprints" className="rounded-lg border border-border bg-card p-3">
      <h2 className="text-sm font-semibold text-foreground">Sprints</h2>
      {error !== '' && <p className="mt-1 text-sm text-destructive">{error}</p>}

      {canPlan && (
        <section
          aria-label="Create sprint"
          className="mt-2 rounded-md border border-border bg-background p-2"
        >
          <form
            className="flex flex-wrap items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              submitCreate();
            }}
          >
            <Input
              aria-label="New sprint name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="New sprint"
              autoComplete="off"
            />
            <Input
              aria-label="New sprint goal"
              value={goal}
              onChange={(event) => setGoal(event.target.value)}
              placeholder="Goal"
              autoComplete="off"
            />
            <Input
              aria-label="New sprint start date"
              type="date"
              value={startDate}
              onChange={(event) => setStartDate(event.target.value)}
            />
            <Input
              aria-label="New sprint end date"
              type="date"
              value={endDate}
              onChange={(event) => setEndDate(event.target.value)}
            />
            <Button type="submit" size="sm" disabled={busy || name.trim() === ''}>
              Create sprint
            </Button>
          </form>
        </section>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
        <label className="flex items-center gap-1">
          Sort:
          <select
            aria-label="Sort sprints"
            value={sprintSort}
            onChange={(event) => {
              setSprintSort(event.target.value === 'oldest' ? 'oldest' : 'newest');
              // A different order invalidates the keyset cursors.
              resetSprintPaging();
            }}
            className="h-6 cursor-pointer rounded-md border border-border bg-background px-1 text-[11px] text-foreground focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
          >
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
          </select>
        </label>

        <label className="flex items-center gap-1">
          Status:
          <select
            aria-label="Filter sprints by status"
            value={sprintStatus}
            onChange={(event) => {
              const value = event.target.value;
              setSprintStatus(
                value === 'planned' ||
                  value === 'active' ||
                  value === 'completed' ||
                  value === 'cancelled'
                  ? value
                  : '',
              );
              resetSprintPaging();
            }}
            className="h-6 cursor-pointer rounded-md border border-border bg-background px-1 text-[11px] text-foreground focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
          >
            <option value="">All</option>
            <option value="planned">Planned</option>
            <option value="active">Active</option>
            <option value="completed">Completed</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </label>

        <label className="flex items-center gap-1">
          Outcome:
          <select
            aria-label="Filter sprints by outcome"
            value={sprintOutcome}
            onChange={(event) => {
              const value = event.target.value;
              setSprintOutcome(
                value === 'clean' || value === 'carried' || value === 'dropped' ? value : '',
              );
              resetSprintPaging();
            }}
            className="h-6 cursor-pointer rounded-md border border-border bg-background px-1 text-[11px] text-foreground focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
          >
            <option value="">All</option>
            <option value="clean">Clean (0 carried)</option>
            <option value="carried">Carried &gt; 0</option>
            <option value="dropped">Dropped &gt; 0</option>
          </select>
        </label>

        <Input
          aria-label="Search sprints"
          value={sprintSearch}
          onChange={(event) => {
            setSprintSearch(event.target.value);
            resetSprintPaging();
          }}
          placeholder="Search name or goal"
          autoComplete="off"
          className="h-6 w-[150px] rounded-md px-1.5 text-[11px]"
        />

        <fieldset className="flex items-center gap-2">
          <legend className="float-left mr-1">Show</legend>
          {([20, 50, 100, 'all'] as const).map((size) => (
            <label key={String(size)} className="flex items-center gap-1">
              <input
                type="radio"
                name="sprint-page-size"
                aria-label={`Sprints per page ${size === 'all' ? 'All' : size}`}
                checked={sprintPageSize === size}
                onChange={() => {
                  setSprintPageSize(size);
                  resetSprintPaging();
                }}
                className="size-3.5 accent-blue-600"
              />
              {size === 'all' ? 'All' : size}
            </label>
          ))}
        </fieldset>

        {sprintPageSize !== 'all' && (
          <div className="ml-auto flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Previous sprint page"
              disabled={sprintPage <= 1}
              onClick={() => setSprintPage((current) => Math.max(1, current - 1))}
              className="h-6 cursor-pointer rounded-md border border-border bg-background px-1.5 text-[11px] text-foreground hover:bg-accent disabled:cursor-default disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
            >
              Prev
            </button>
            <span>Page {sprintPage}</span>
            <button
              type="button"
              aria-label="Next sprint page"
              disabled={nextSprintCursor === null}
              onClick={() => {
                if (nextSprintCursor === null) return;
                setSprintCursors((previous) => {
                  const next = previous.slice(0, sprintPage);
                  next[sprintPage] = nextSprintCursor;
                  return next;
                });
                setSprintPage(sprintPage + 1);
              }}
              className="h-6 cursor-pointer rounded-md border border-border bg-background px-1.5 text-[11px] text-foreground hover:bg-accent disabled:cursor-default disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
            >
              Next
            </button>
          </div>
        )}
      </div>

      <section aria-label="Sprint list" className="mt-2">
        <ul aria-label="Sprints list" className="flex flex-col gap-1">
        {openSprints.map((sprint) => (
          <li key={sprint.id} className="flex flex-wrap items-center gap-1.5 text-sm">
            {editing?.id === sprint.id ? (
              <>
                <Input
                  aria-label={`Edit sprint name ${sprint.name}`}
                  value={editing.name}
                  onChange={(event) => setEditing({ ...editing, name: event.target.value })}
                />
                <Input
                  aria-label={`Edit sprint goal ${sprint.name}`}
                  value={editing.goal}
                  onChange={(event) => setEditing({ ...editing, goal: event.target.value })}
                />
                <Input
                  aria-label={`Edit sprint start date ${sprint.name}`}
                  type="date"
                  value={editing.start}
                  onChange={(event) => setEditing({ ...editing, start: event.target.value })}
                />
                <Input
                  aria-label={`Edit sprint end date ${sprint.name}`}
                  type="date"
                  value={editing.end}
                  onChange={(event) => setEditing({ ...editing, end: event.target.value })}
                />
                <Button size="sm" disabled={busy} onClick={submitEdit}>
                  Save {sprint.name}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setEditing(null)}>
                  Cancel
                </Button>
              </>
            ) : (
              <>
                <span className="min-w-0 flex-1 truncate">
                  #{sprint.number} {sprint.name}
                  <span className="ml-1.5 text-xs text-muted-foreground">
                    {sprint.status} - {sprint.item_count} item{sprint.item_count === 1 ? '' : 's'}
                  </span>
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Open sprint ${sprint.name}`}
                  onClick={() => openSprint(sprint.id)}
                >
                  Open
                </Button>
                {canPlan && sprint.status === 'planned' && (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Edit sprint ${sprint.name}`}
                      disabled={busy}
                      onClick={() =>
                        setEditing({
                          id: sprint.id,
                          name: sprint.name,
                          goal: sprint.goal ?? '',
                          start: sprint.start_date ?? '',
                          end: sprint.end_date ?? '',
                        })
                      }
                    >
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Start sprint ${sprint.name}`}
                      disabled={busy || (sprint.goal ?? '').trim() === '' || sprint.item_count === 0}
                      onClick={() => void run(() => startSprint(sprint.id), 'Could not start the sprint')}
                    >
                      Start
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Cancel sprint ${sprint.name}`}
                      disabled={busy}
                      onClick={() => void run(() => cancelSprint(sprint.id), 'Could not cancel the sprint')}
                    >
                      Cancel
                    </Button>
                  </>
                )}
                {canPlan && sprint.status === 'active' && (
                  <>
                    <select
                      aria-label="Carryover target"
                      className="h-8 max-w-full rounded-md border border-border bg-background px-2 text-sm"
                      value={carryoverTo}
                      onChange={(event) => setCarryoverTo(event.target.value)}
                    >
                      <option value="">No successor</option>
                      {plannedTargets.map((target) => (
                        <option key={target.id} value={String(target.id)}>
                          #{target.number} {target.name}
                        </option>
                      ))}
                    </select>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Complete sprint ${sprint.name}`}
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () =>
                            completeSprint(
                              sprint.id,
                              carryoverTo === '' ? null : Number(carryoverTo),
                            ),
                          'Could not complete the sprint',
                          false,
                        )
                      }
                    >
                      Complete
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Cancel sprint ${sprint.name}`}
                      disabled={busy}
                      onClick={() => void run(() => cancelSprint(sprint.id), 'Could not cancel the sprint')}
                    >
                      Cancel
                    </Button>
                  </>
                )}
              </>
            )}
          </li>
        ))}
        {openSprints.length === 0 && (
          <li className="text-sm text-muted-foreground">No open sprints yet.</li>
        )}
      </ul>

      {selected !== null && (
        <section aria-label="Sprint detail" className="mt-3 border-t border-border pt-2">
          <h3 className="text-sm font-semibold text-foreground">
            #{selected.number} {selected.name} - {selected.status}
          </h3>
          <ul aria-label="Sprint items" className="mt-1 flex flex-col gap-1">
            {selected.items.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center gap-1.5 text-sm">
                <span className="min-w-0 flex-1 truncate">
                  #{item.number} {item.title}
                  <span className="ml-1.5 text-xs text-muted-foreground">
                    {item.status}
                    {item.outcome !== null ? ` - ${item.outcome}` : ''}
                    {` - ${item.linked_tasks_done}/${item.linked_tasks} Done`}
                  </span>
                </span>
                {canPlan && !isTerminal(selected.status) && item.removed_at === null && (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Remove ${item.title}`}
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () => removeSprintItem(selected.id, item.backlog_item_id),
                        'Could not unschedule the item',
                      )
                    }
                  >
                    Remove
                  </Button>
                )}
              </li>
            ))}
            {selected.items.length === 0 && (
              <li className="text-sm text-muted-foreground">No items in this sprint.</li>
            )}
          </ul>
          {isTerminal(selected.status) && (
            <SprintReviewPanel
              sprintId={selected.id}
              capabilities={capabilities}
              onChanged={() => {
                void refreshList();
                void fetchSprint(selected.id)
                  .then((next) => setSelected(next))
                  .catch(() => undefined);
              }}
            />
          )}
          {canPlan && !isTerminal(selected.status) && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <select
                aria-label="Backlog item to schedule"
                className="h-8 max-w-full rounded-md border border-border bg-background px-2 text-sm"
                value={scheduleId}
                onChange={(event) => setScheduleId(event.target.value)}
              >
                <option value="">Choose a ready item</option>
                {scheduleChoices.map((item) => (
                  <option key={item.id} value={String(item.id)}>
                    #{item.number} {item.title}
                  </option>
                ))}
              </select>
              <Button size="sm" disabled={busy || scheduleId === ''} onClick={addItem}>
                Add item
              </Button>
            </div>
          )}
        </section>
      )}

      <section aria-label="Sprint history" className="mt-3 border-t border-border pt-2">
        <h3 className="text-sm font-semibold text-foreground">History</h3>
        <ul className="mt-1 flex flex-col gap-1">
          {history.map((sprint) => (
            <li key={sprint.id} className="flex flex-wrap items-center gap-1.5 text-sm">
              <span>
                #{sprint.number} {sprint.name} - {sprint.status} - {sprint.outcomes.completed} completed -{' '}
                {sprint.outcomes.carried} carried - {sprint.outcomes.dropped} dropped
              </span>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Open sprint ${sprint.name}`}
                onClick={() => openSprint(sprint.id)}
              >
                Open
              </Button>
            </li>
          ))}
          {history.length === 0 && (
            <li className="text-sm text-muted-foreground">No closed sprints yet.</li>
          )}
        </ul>
      </section>
      </section>
    </section>
  );
}
