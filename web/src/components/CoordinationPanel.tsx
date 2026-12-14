'use client';

// Coordination view for one project: agent presence and workload, open
// blockers with resolve/escalate controls, task delivery and recent history.
// Reads need `read`; the blocker controls need `assign` or `plan`, delivery
// needs `assign` (the server gates every action the same way).
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, hh } from '../lib/api';
import {
  deliverTask,
  escalateBlocker,
  fetchBlockers,
  fetchCoordinationAgents,
  fetchCoordinationHistory,
  resolveBlocker,
  type Blocker,
  type CoordinationAgent,
  type CoordinationHistoryEntry,
  type EscalationTarget,
  type PresenceState,
  type TaskDelivery,
} from '../lib/coordination';
import { cn } from '../lib/utils';
import { Button } from './ui/button';
import { Input } from './ui/input';

const failureText = (err: unknown, fallback: string): string =>
  err instanceof ApiError ? err.message : fallback;

/** The contract caps one request at 200 rows; All walks pages of this size. */
const ALL_PAGE = 200;

/** Presence changes server-side; refresh the snapshot while the view is open. */
const PRESENCE_REFRESH_MS = 5_000;

const PRESENCE_CLASS: Record<PresenceState, string> = {
  thinking: 'bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200',
  typing: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200',
  working: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200',
  idle: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
  offline: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200',
  unknown: 'bg-muted text-muted-foreground',
};

export interface CoordinationTask {
  id: number;
  title: string;
  assignee: string | null;
  assignee_role?: string | null;
  status?: string;
}

const ageHoursOf = (blocker: Blocker): number => {
  if (typeof blocker.ageHours === 'number') return Math.round(blocker.ageHours * 10) / 10;
  const ms = Date.now() - Date.parse(blocker.createdAt);
  return Math.max(0, Math.round((ms / 3_600_000) * 10) / 10);
};

export function CoordinationPanel({
  project,
  capabilities,
  reloadKey = 0,
  tasks = [],
}: {
  project: string;
  capabilities: string[];
  reloadKey?: number;
  /** The board's already-fetched list; only assigned rows can be delivered. */
  tasks?: CoordinationTask[];
}) {
  const canRead = capabilities.includes('read');
  const canCoordinate = capabilities.includes('assign') || capabilities.includes('plan');
  const canDeliver = capabilities.includes('assign');
  const [agents, setAgents] = useState<CoordinationAgent[] | null>(null);
  const [agentsError, setAgentsError] = useState('');
  const [blockers, setBlockers] = useState<Blocker[] | null>(null);
  const [blockersError, setBlockersError] = useState('');
  const [history, setHistory] = useState<CoordinationHistoryEntry[] | null>(null);
  const [historyError, setHistoryError] = useState('');
  // History paging: the page size the reader picked and the 1-based page. A
  // page-size change returns to page 1 (newest first).
  const [historyPageSize, setHistoryPageSize] = useState<number | 'all'>(20);
  const [historyPage, setHistoryPage] = useState(1);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [deliverId, setDeliverId] = useState('');
  const [delivery, setDelivery] = useState<TaskDelivery | null>(null);
  const [deliveryError, setDeliveryError] = useState('');
  const [deliverBusy, setDeliverBusy] = useState(false);
  // The panel is project-scoped: a human/boss API caller receives every
  // registry agent, but this view only shows the project team.
  const agentsInProject = (agents ?? []).filter((agent) => agent.project === project);
  const agentsInFlight = useRef(0);

  // A task id chosen under one project must not survive a switch: the human and
  // boss are global, so a stale id would deliver another project's task from
  // this view. Drop the selection and any result when the project changes.
  useEffect(() => {
    setDeliverId('');
    setDelivery(null);
    setDeliveryError('');
    setDrafts({});
    setNotice('');
    setActionError('');
    // Blockers and history are project-scoped: drop the previous project's rows
    // instead of rendering them under the new header until the refetch lands.
    setBlockers(null);
    setHistory(null);
    setHistoryPage(1);
  }, [project]);

  useEffect(() => {
    if (!canRead) return;
    let live = true;
    agentsInFlight.current += 1;
    fetchCoordinationAgents()
      .then((next) => {
        if (live) {
          setAgents(next.agents);
          setAgentsError('');
        }
      })
      .catch((err: unknown) => {
        if (live) setAgentsError(failureText(err, 'Could not load the agents'));
      })
      .finally(() => {
        agentsInFlight.current -= 1;
      });
    return () => {
      live = false;
    };
  }, [canRead, reloadKey]);

  useEffect(() => {
    if (!canRead) return;
    let live = true;
    let timer: ReturnType<typeof setInterval> | null = null;

    const refresh = async (): Promise<void> => {
      if (agentsInFlight.current > 0) return;
      agentsInFlight.current += 1;
      try {
        const next = await fetchCoordinationAgents();
        if (live) {
          setAgents(next.agents);
          setAgentsError('');
        }
      } catch (err: unknown) {
        if (live) setAgentsError(failureText(err, 'Could not load the agents'));
      } finally {
        agentsInFlight.current -= 1;
      }
    };

    const start = (): void => {
      if (timer !== null) return;
      timer = setInterval(() => void refresh(), PRESENCE_REFRESH_MS);
    };
    const stop = (): void => {
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
    };
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') start();
      else stop();
    };

    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      live = false;
      stop();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [canRead]);

  const loadBlockers = useCallback(async () => {
    setBlockers(await fetchBlockers(project, 'open'));
    setBlockersError('');
  }, [project]);

  useEffect(() => {
    if (!canRead) return;
    let live = true;
    fetchBlockers(project, 'open')
      .then((next) => {
        if (live) {
          setBlockers(next);
          setBlockersError('');
        }
      })
      .catch((err: unknown) => {
        if (live) setBlockersError(failureText(err, 'Could not load the blockers'));
      });
    return () => {
      live = false;
    };
  }, [project, canRead, reloadKey]);

  useEffect(() => {
    if (!canRead) return;
    let live = true;
    const load = async (): Promise<void> => {
      // Paging goes through the contract; All walks 200-row pages until one
      // comes back short, never one unbounded request.
      if (historyPageSize === 'all') {
        const all: CoordinationHistoryEntry[] = [];
        for (let offset = 0; ; offset += ALL_PAGE) {
          const rows = await fetchCoordinationHistory(project, ALL_PAGE, offset);
          all.push(...rows);
          if (rows.length < ALL_PAGE) break;
        }
        if (live) {
          setHistory(all);
          setHistoryError('');
        }
        return;
      }
      const rows = await fetchCoordinationHistory(
        project,
        historyPageSize,
        (historyPage - 1) * historyPageSize,
      );
      if (live) {
        setHistory(rows);
        setHistoryError('');
      }
    };
    void load().catch((err: unknown) => {
      if (live) setHistoryError(failureText(err, 'Could not load the coordination history'));
    });
    return () => {
      live = false;
    };
  }, [project, canRead, reloadKey, historyPageSize, historyPage]);

  const act = async (fallback: string, action: () => Promise<string>): Promise<void> => {
    setBusy(true);
    setNotice('');
    setActionError('');
    try {
      setNotice(await action());
      await loadBlockers();
    } catch (err) {
      setActionError(failureText(err, fallback));
    } finally {
      setBusy(false);
    }
  };

  const resolve = (blocker: Blocker, resolution: string) =>
    act('Could not resolve the blocker', async () => {
      await resolveBlocker(blocker.id, resolution);
      setDrafts((current) => ({ ...current, [blocker.id]: '' }));
      return `Blocker #${blocker.id} resolved.`;
    });

  const escalate = (blocker: Blocker, to: EscalationTarget) =>
    act('Could not escalate the blocker', async () => {
      await escalateBlocker(blocker.id, to);
      return `Blocker #${blocker.id} escalated to ${to === 'boss' ? 'the boss' : 'the project head'}.`;
    });

  const deliver = async () => {
    if (deliverId === '') return;
    setDeliverBusy(true);
    setDelivery(null);
    setDeliveryError('');
    try {
      setDelivery(await deliverTask(Number(deliverId)));
    } catch (err) {
      setDeliveryError(failureText(err, 'Could not deliver the task'));
    } finally {
      setDeliverBusy(false);
    }
  };

  if (!canRead) {
    return (
      <section aria-label="Coordination" className="rounded-lg border border-border bg-card p-3">
        <p className="text-sm text-muted-foreground">No coordination access for this caller.</p>
      </section>
    );
  }

  // A Done task cannot be delivered (the API refuses task_terminal); keep it
  // out of the picker so the control never offers a terminal row.
  const assigned = tasks.filter(
    (task) => task.assignee !== null && task.assignee !== '' && task.status !== 'Done',
  );
  const orderedHistory = history === null ? [] : [...history].sort((a, b) => b.at.localeCompare(a.at));
  // T5: both queues are derived from status, never from assignment; the For
  // approval gate is unowned, Ready for testing belongs to the qa-reviewer.
  const reviewQueue = tasks.filter((task) => task.status === 'For approval');
  const testingQueue = tasks.filter((task) => task.status === 'Ready for testing');

  return (
    <section
      aria-label="Coordination"
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3"
    >
      <h2 className="text-sm font-semibold text-foreground">Coordination</h2>

      <section aria-label="Coordination agents" className="rounded-md border border-border bg-background p-2">
        <h3 className="text-xs font-semibold tracking-[0.04em] uppercase">Agents</h3>
        {agentsError !== '' ? (
          <p className="mt-1 text-sm text-destructive">{agentsError}</p>
        ) : agents === null ? (
          <p className="mt-1 text-sm text-muted-foreground">Loading agents...</p>
        ) : agentsInProject.length === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">No agents visible.</p>
        ) : (
          <table className="mt-1 w-full text-left text-sm">
            <thead>
              <tr className="text-[10px] tracking-[0.06em] text-muted-foreground uppercase">
                <th className="font-medium">Name</th>
                <th className="font-medium">Role</th>
                <th className="font-medium">Presence</th>
                <th className="font-medium">Open tasks</th>
                <th className="font-medium">Last activity</th>
              </tr>
            </thead>
            <tbody>
              {agentsInProject.map((agent) => (
                <tr key={agent.name}>
                  <td>{agent.name}</td>
                  <td>{agent.role === null || agent.role === '' ? '-' : agent.role}</td>
                  <td>
                    <span
                      className={cn(
                        'rounded-full px-1.5 py-0.5 text-[10px] font-medium',
                        PRESENCE_CLASS[agent.presence.state],
                      )}
                    >
                      {agent.presence.state}
                    </span>
                  </td>
                  <td>{agent.workload.openTasks}</td>
                  <td>
                    {agent.presence.lastActivityAt === null
                      ? '-'
                      : hh(agent.presence.lastActivityAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="mt-1.5 text-[11px] text-muted-foreground">
          Presence composes the live-session probe with the in-memory activity tracker. The
          tracker is swept at 15 minutes, so a lost turn-end can read as working that long;
          phases exist only for sessions whose events reach the listener.
        </p>
      </section>

      <section aria-label="Review queue" className="rounded-md border border-border bg-background p-2">
        <h3 className="text-xs font-semibold tracking-[0.04em] uppercase">Review queue</h3>
        {reviewQueue.length === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">No items awaiting approval.</p>
        ) : (
          <ul className="mt-1 flex flex-col gap-0.5 text-xs">
            {reviewQueue.map((task) => (
              <li key={task.id}>
                #{task.id} {task.title} - {task.assignee ?? 'unowned'}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Testing queue" className="rounded-md border border-border bg-background p-2">
        <h3 className="text-xs font-semibold tracking-[0.04em] uppercase">Testing queue</h3>
        {testingQueue.length === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">No items ready for testing.</p>
        ) : (
          <ul className="mt-1 flex flex-col gap-0.5 text-xs">
            {testingQueue.map((task) => (
              <li key={task.id}>
                #{task.id} {task.title} - {task.assignee ?? 'Unassigned'}
                {task.assignee_role ? ` (${task.assignee_role})` : ''}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Blockers" className="rounded-md border border-border bg-background p-2">
        <h3 className="text-xs font-semibold tracking-[0.04em] uppercase">Open blockers</h3>
        {blockersError !== '' ? (
          <p className="mt-1 text-sm text-destructive">{blockersError}</p>
        ) : blockers === null ? (
          <p className="mt-1 text-sm text-muted-foreground">Loading blockers...</p>
        ) : blockers.length === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">No open blockers.</p>
        ) : (
          <ul className="mt-1 flex flex-col gap-1.5">
            {blockers.map((blocker) => {
              const resolution = drafts[blocker.id] ?? '';
              return (
                <li key={blocker.id} className="rounded-md border border-border bg-card p-2">
                  <p className="text-sm">
                    #{blocker.id} task #{blocker.taskId} - {blocker.severity} - {ageHoursOf(blocker)}h old
                    - responsible {blocker.responsible ?? '-'}
                    {blocker.escalatedTo !== null ? ` - escalated to ${blocker.escalatedTo}` : ''}
                  </p>
                  <p className="text-xs text-muted-foreground">{blocker.reason}</p>
                  {canCoordinate && (
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      <Input
                        aria-label={`Resolution for blocker ${blocker.id}`}
                        className="h-7 max-w-xs"
                        placeholder="Resolution"
                        value={resolution}
                        onChange={(event) =>
                          setDrafts((current) => ({
                            ...current,
                            [blocker.id]: event.target.value,
                          }))
                        }
                      />
                      <Button
                        size="sm"
                        className="h-7 px-2 text-xs"
                        aria-label={`Resolve blocker ${blocker.id}`}
                        disabled={busy || resolution.trim() === ''}
                        onClick={() => void resolve(blocker, resolution.trim())}
                      >
                        Resolve
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        aria-label={`Escalate blocker ${blocker.id} to project head`}
                        disabled={busy}
                        onClick={() => void escalate(blocker, 'project-head')}
                      >
                        To project head
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        aria-label={`Escalate blocker ${blocker.id} to boss`}
                        disabled={busy}
                        onClick={() => void escalate(blocker, 'boss')}
                      >
                        To boss
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {notice !== '' && <p className="mt-1 text-xs text-foreground">{notice}</p>}
        {actionError !== '' && <p className="mt-1 text-xs text-destructive">{actionError}</p>}
      </section>

      <section aria-label="Delivery" className="rounded-md border border-border bg-background p-2">
        <h3 className="text-xs font-semibold tracking-[0.04em] uppercase">Delivery</h3>
        {!canDeliver ? (
          <p className="mt-1 text-sm text-muted-foreground">Delivery requires the assign capability.</p>
        ) : assigned.length === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">No assigned tasks.</p>
        ) : (
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <select
              aria-label="Assigned task to deliver"
              className="h-8 rounded-md border border-border bg-background px-2 text-sm"
              value={deliverId}
              onChange={(event) => setDeliverId(event.target.value)}
            >
              <option value="">Choose an assigned task</option>
              {assigned.map((task) => (
                <option key={task.id} value={String(task.id)}>
                  #{task.id} {task.title} - {task.assignee}
                </option>
              ))}
            </select>
            {canDeliver && (
              <Button
                size="sm"
                disabled={deliverBusy || deliverId === ''}
                onClick={() => void deliver()}
              >
                Deliver
              </Button>
            )}
          </div>
        )}
        {delivery !== null &&
          (delivery.state === 'failed' || delivery.error !== null ? (
            <p className="mt-1 text-xs text-destructive">
              {delivery.error ?? `Delivery ${delivery.state}`}
            </p>
          ) : (
            <p className="mt-1 text-xs text-foreground">
              Delivery {delivery.state} in {delivery.latencyMs ?? '-'} ms to {delivery.toAgent}
            </p>
          ))}
        {deliveryError !== '' && <p className="mt-1 text-xs text-destructive">{deliveryError}</p>}
      </section>

      <section
        aria-label="Coordination history"
        className="rounded-md border border-border bg-background p-2"
      >
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-xs font-semibold tracking-[0.04em] uppercase">History</h3>
          <div className="ml-auto flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
            <label className="flex items-center gap-1">
              Show
              <select
                aria-label="History page size"
                value={String(historyPageSize)}
                onChange={(event) => {
                  const value = event.target.value;
                  setHistoryPageSize(value === 'all' ? 'all' : Number(value));
                  // A new page size always starts at the newest page.
                  setHistoryPage(1);
                }}
                className="h-6 cursor-pointer rounded-md border border-border bg-background px-1 text-[11px] text-foreground focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
              >
                <option value="20">20</option>
                <option value="50">50</option>
                <option value="100">100</option>
                <option value="all">All</option>
              </select>
            </label>
            {historyPageSize !== 'all' && (
              <>
                <button
                  type="button"
                  aria-label="Previous history page"
                  disabled={historyPage <= 1}
                  onClick={() => setHistoryPage((page) => Math.max(1, page - 1))}
                  className="h-6 cursor-pointer rounded-md border border-border bg-background px-1.5 text-[11px] text-foreground hover:bg-accent disabled:cursor-default disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
                >
                  Prev
                </button>
                <span aria-live="polite">Page {historyPage}</span>
                <button
                  type="button"
                  aria-label="Next history page"
                  disabled={history === null || history.length < historyPageSize}
                  onClick={() => setHistoryPage((page) => page + 1)}
                  className="h-6 cursor-pointer rounded-md border border-border bg-background px-1.5 text-[11px] text-foreground hover:bg-accent disabled:cursor-default disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
                >
                  Next
                </button>
              </>
            )}
          </div>
        </div>
        {historyError !== '' ? (
          <p className="mt-1 text-sm text-destructive">{historyError}</p>
        ) : history === null ? (
          <p className="mt-1 text-sm text-muted-foreground">Loading history...</p>
        ) : orderedHistory.length === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">No coordination activity yet.</p>
        ) : (
          <ul className="mt-1 flex flex-col gap-0.5 text-xs">
            {orderedHistory.map((entry, index) => (
              <li key={`${entry.at}-${entry.type}-${index}`}>
                {entry.type} - {hh(entry.at)} - {entry.actor} - {entry.summary}
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
