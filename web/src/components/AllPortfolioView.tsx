'use client';

import { useEffect, useState } from 'react';
import { hh } from '../lib/api';
import {
  fetchBlockers,
  fetchCoordinationPortfolio,
  type Blocker,
  type CoordinationAgent,
  type CoordinationPortfolio,
  type CoordinationPortfolioHandoff,
  type PresenceState,
} from '../lib/coordination';
import { fetchPortfolio, type PortfolioReport } from '../lib/reporting';
import { fetchTasks, type TaskListItem } from '../lib/tasks';

interface Props {
  presenceAgents: CoordinationAgent[];
  onOpenProject: (project: string) => void;
  reloadKey?: number;
  version?: number;
}

interface AttentionEntry {
  key: string;
  project: string;
  kind: 'blocker' | 'handoff';
  createdAt: string;
  label: string;
  reason: string;
  detail: string;
}

const DOT_CLASS: Record<PresenceState, string> = {
  thinking: 'bg-violet-500',
  typing: 'bg-blue-500',
  working: 'bg-emerald-500',
  idle: 'bg-amber-500',
  offline: 'bg-red-500',
  unknown: 'bg-muted-foreground/40',
};

const plural = (count: number, one: string, many: string): string =>
  `${count} ${count === 1 ? one : many}`;

const ageOf = (iso: string): string => {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return '-';
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
};

const isWorking = (state: PresenceState): boolean =>
  state === 'thinking' || state === 'typing' || state === 'working';

// ALL portfolio: read-only cross-project summary, clickable project cards and
// the oldest-first needs-attention list. Presence comes from the app-level
// roster + typing frames (#77); no project-scoped tabs render here.
export function AllPortfolioView({
  presenceAgents,
  onOpenProject,
  reloadKey = 0,
  version = 0,
}: Props) {
  const [report, setReport] = useState<PortfolioReport | null>(null);
  const [tasksByProject, setTasksByProject] = useState<Record<string, TaskListItem[]>>({});
  const [blockers, setBlockers] = useState<Array<Blocker & { ageHours?: number }>>([]);
  const [handoffs, setHandoffs] = useState<CoordinationPortfolioHandoff[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    fetchPortfolio()
      .then(async (portfolio) => {
        let coordination: CoordinationPortfolio | null = null;
        try {
          coordination = await fetchCoordinationPortfolio();
        } catch {
          coordination = null;
        }
        const taskEntries = await Promise.all(
          portfolio.projects.map(async (entry) => {
            const rows = await fetchTasks({ project: entry.project }).catch(() => []);
            return [entry.project, rows] as const;
          }),
        );
        let blockerRows: Array<Blocker & { ageHours?: number }> = [];
        if (coordination !== null) {
          blockerRows = coordination.openBlockers;
        } else {
          // Agents cannot read /api/coordination/portfolio (human_only); fall
          // back to the per-project open blockers read, which is membership-scoped.
          const lists = await Promise.all(
            portfolio.projects.map((entry) => fetchBlockers(entry.project, 'open').catch(() => [])),
          );
          blockerRows = lists.flat();
        }
        if (!live) return;
        setReport(portfolio);
        setTasksByProject(Object.fromEntries(taskEntries));
        setBlockers(blockerRows);
        setHandoffs(coordination?.pendingHandoffs ?? []);
        setFailed(false);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [reloadKey, version]);

  if (report === null) {
    return (
      <section aria-label="Portfolio" className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        <p className="text-sm text-muted-foreground">
          {failed ? "Couldn't load the portfolio." : 'Loading portfolio...'}
        </p>
      </section>
    );
  }

  const agentsFor = (project: string) => presenceAgents.filter((agent) => agent.project === project);
  const blockersFor = (project: string) => blockers.filter((blocker) => blocker.project === project);
  const tasksFor = (project: string) => tasksByProject[project] ?? [];
  const openItemsFor = (project: string, entry: PortfolioReport['projects'][number]): number => {
    const rows = tasksFor(project);
    if (rows.length > 0) return rows.filter((task) => task.status !== 'Done').length;
    return Math.max(0, entry.tasks.total - (entry.tasks.by_status.Done ?? 0));
  };
  const queueCount = (
    project: string,
    entry: PortfolioReport['projects'][number],
    status: string,
    fallback: number,
  ): number => {
    const rows = tasksFor(project);
    if (rows.length > 0) return rows.filter((task) => task.status === status).length;
    return fallback;
  };

  const working = presenceAgents.filter((agent) => isWorking(agent.presence.state)).length;
  const idle = presenceAgents.filter((agent) => agent.presence.state === 'idle').length;
  const offline = presenceAgents.filter((agent) => agent.presence.state === 'offline').length;
  const totalOpen = report.projects.reduce(
    (sum, entry) => sum + openItemsFor(entry.project, entry),
    0,
  );

  const unclaimed = report.projects
    .flatMap((entry) =>
      tasksFor(entry.project)
        .filter((task) => task.assignee === null && task.status !== 'Done')
        .map((task) => ({ ...task, project: entry.project })),
    )
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0];

  const attention: AttentionEntry[] = [
    ...blockers.map((blocker) => ({
      key: `blocker-${blocker.id}`,
      project: blocker.project,
      kind: 'blocker' as const,
      createdAt: blocker.createdAt,
      label: `${blocker.severity} blocker`,
      reason: blocker.reason,
      detail:
        blocker.escalatedTo !== null
          ? `escalated to ${blocker.escalatedTo}`
          : (blocker.responsible ?? 'unassigned'),
    })),
    ...handoffs.map((handoff) => ({
      key: `handoff-${handoff.id}`,
      project: handoff.project,
      kind: 'handoff' as const,
      createdAt: handoff.createdAt,
      label: 'pending handoff',
      reason: `${handoff.fromAgent} -> ${handoff.toAgent}`,
      detail: handoff.note,
    })),
  ].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

  return (
    <section
      aria-label="Portfolio"
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4"
    >
      <div className="flex flex-col gap-2">
        <h1 className="text-lg font-semibold text-foreground">Portfolio</h1>
        <section
          aria-label="Portfolio summary"
          className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-border bg-card px-3 py-2 text-xs text-muted-foreground"
        >
          <span>{plural(report.projects.length, 'project', 'projects')}</span>
          <span>{`${working} working`}</span>
          <span>{`${idle} idle`}</span>
          <span>{`${offline} offline`}</span>
          <span>{`${totalOpen} open items`}</span>
          <span>
            Oldest unclaimed:{' '}
            {unclaimed
              ? `${unclaimed.title} (${ageOf(unclaimed.created_at)})`
              : 'none'}
          </span>
        </section>
      </div>

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {report.projects.map((entry) => {
          const agents = agentsFor(entry.project);
          const projectBlockers = blockersFor(entry.project);
          const escalations = projectBlockers.filter(
            (blocker) => blocker.escalatedTo !== null,
          ).length;
          const rows = tasksFor(entry.project);
          const sprintTasks = entry.active_sprint
            ? rows.filter((task) => task.backlog_item?.sprint?.status === 'active')
            : [];
          const sprintDone = sprintTasks.filter((task) => task.status === 'Done').length;
          const openItems = openItemsFor(entry.project, entry);
          const forApproval = queueCount(entry.project, entry, 'For approval', entry.review_queue);
          const readyForTesting = queueCount(
            entry.project,
            entry,
            'Ready for testing',
            entry.tasks.by_status['Ready for testing'] ?? 0,
          );
          const lastActivity =
            entry.last_activity ??
            agents
              .map((agent) => agent.presence.lastActivityAt ?? '')
              .filter(Boolean)
              .sort()
              .slice(-1)[0] ??
            null;
          const activityText =
            typeof lastActivity === 'string' && lastActivity !== '' ? hh(lastActivity) : '-';
          return (
            <button
              key={entry.project}
              type="button"
              aria-label={`Open ${entry.project}`}
              onClick={() => onOpenProject(entry.project)}
              className="flex cursor-pointer flex-col gap-2 rounded-lg border border-border bg-card p-3 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-sm font-semibold text-foreground">
                  {entry.project}
                </span>
                <span className="shrink-0 text-[11px] text-muted-foreground">
                  {activityText}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5" aria-label={`${entry.project} presence`}>
                {agents.length === 0 ? (
                  <span className="text-[11px] text-muted-foreground">No agents</span>
                ) : (
                  agents.map((agent) => (
                    <span
                      key={agent.name}
                      role="img"
                      aria-label={`${agent.name}: ${agent.presence.state}`}
                      title={`${agent.name}: ${agent.presence.state}`}
                      className={`size-2 rounded-full ${DOT_CLASS[agent.presence.state]}`}
                    />
                  ))
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-2 text-xs text-foreground">
                <span>Active sprint:</span>
                {entry.active_sprint !== null ? (
                  <>
                    <span>
                      #{entry.active_sprint.number} {entry.active_sprint.name}
                    </span>
                    <span>
                      {sprintDone}/{sprintTasks.length}
                    </span>
                  </>
                ) : (
                  <span className="text-muted-foreground">No active sprint</span>
                )}
              </div>

              <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                <span>{`${openItems} open items`}</span>
                <span>{`${forApproval} For approval`}</span>
                <span>{`${readyForTesting} Ready for testing`}</span>
                <span>{plural(projectBlockers.length, 'blocker', 'blockers')}</span>
                <span>{plural(escalations, 'escalation', 'escalations')}</span>
              </div>
            </button>
          );
        })}
      </div>

      <section aria-label="Needs attention" className="rounded-lg border border-border bg-card p-3">
        <h2 className="text-sm font-semibold text-foreground">Needs attention</h2>
        {attention.length === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">Nothing needs attention.</p>
        ) : (
          <ul aria-label="Needs attention" className="mt-2 flex flex-col gap-1.5">
            {attention.map((item) => (
              <li
                key={item.key}
                className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md border border-border bg-background px-2.5 py-2 text-xs"
              >
                <span className="font-medium text-foreground">{item.project}</span>
                <span className="rounded-full border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {item.label}
                </span>
                <span className="min-w-0 flex-1 text-foreground">{item.reason}</span>
                <span className="text-muted-foreground">{item.detail}</span>
                <span className="text-muted-foreground">
                  {ageOf(item.createdAt)} old
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
