'use client';

// Backlog panel inside the Projects module. Items are ordered by position; the
// create/edit/reorder/ready/drop/done/reopen controls are rendered only for a
// caller whose capabilities include `plan`, and reads need `read`.
import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../lib/api';
import {
  ITEM_TYPES,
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
} from '../lib/backlog';
import { Button } from './ui/button';
import { Input } from './ui/input';

const failureText = (err: unknown, fallback: string): string =>
  err instanceof ApiError ? err.message : fallback;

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
  const [type, setType] = useState<string>(ITEM_TYPES[0]);
  const [acceptance, setAcceptance] = useState('');
  const [editing, setEditing] = useState<{ id: number; title: string; acceptance: string } | null>(
    null,
  );
  const canTerminal = callerKind === 'human' || callerKind === 'boss';

  useEffect(() => {
    let live = true;
    fetchPlanningMeta()
      .then((meta) => {
        if (live) setCallerKind(meta.caller_kind);
      })
      .catch(() => {
        if (live) setCallerKind(null);
      });
    return () => {
      live = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!canRead) return;
    const next = await fetchBacklog(project);
    setItems(next);
  }, [project, canRead]);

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

  // One place for a mutation: busy flag, refusal text, then a fresh read.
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
        <form
          className="mt-2 flex flex-wrap items-center gap-1.5"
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
            {ITEM_TYPES.map((value) => (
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

      <ul className="mt-2 flex flex-col gap-1">        {items.map((item, index) => (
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
                    {item.type} · {item.status} · {item.linked_tasks_done}/{item.linked_tasks} tasks Done
                    {item.sprint != null
                      ? ` · Sprint #${item.sprint.number} ${item.sprint.name}`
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
                                    overrideReason.trim() === '' ? undefined : overrideReason.trim(),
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
                          onClick={() => void run(() => dropBacklogItem(item.id), 'Could not drop the item')}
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
  );
}
