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
} from '../lib/sprints';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { SprintReviewPanel } from './SprintReviewPanel';

const failureText = (err: unknown, fallback: string): string =>
  err instanceof ApiError ? err.message : fallback;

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
}: {
  project: string;
  capabilities: string[];
  reloadKey?: number;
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
  }, [project]);

  const refreshList = useCallback(async () => {
    if (!canRead) return;
    const [nextSprints, nextBacklog] = await Promise.all([fetchSprints(project), fetchBacklog(project)]);
    setSprints(nextSprints);
    setBacklog(nextBacklog);
  }, [project, canRead]);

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
        <form
          className="mt-2 flex flex-wrap items-center gap-1.5"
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
      )}

      <ul aria-label="Sprints list" className="mt-2 flex flex-col gap-1">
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
                      className="h-8 rounded-md border border-border bg-background px-2 text-sm"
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
                className="h-8 rounded-md border border-border bg-background px-2 text-sm"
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
  );
}
