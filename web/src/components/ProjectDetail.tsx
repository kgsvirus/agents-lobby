'use client';

import { useEffect, useRef, useState } from 'react';
import type { Agent } from '../lib/api';
import type { CoordinationAgent } from '../lib/coordination';
import { PROJECT_VIEWS, type ProjectView } from '../lib/projectViews';
import { fetchBacklog } from '../lib/backlog';
import { fetchSprints } from '../lib/sprints';
import { fetchScrumsReport } from '../lib/reporting';
import { fetchTasks, inBoardScope, type TaskCounts, type TaskListItem } from '../lib/tasks';
import { BacklogPanel } from './BacklogPanel';
import { SprintPanel } from './SprintPanel';
import { ReportsPanel } from './ReportsPanel';
import { CoordinationPanel } from './CoordinationPanel';
import { FlowBoard } from './FlowBoard';
import { OfflineBanner } from './OfflineBanner';

const OPEN_PAGE = 100;

async function countOpenBacklog(project: string): Promise<number> {
  let count = 0;
  let cursor: { afterCreatedAt: string; afterId: number } | null = null;
  for (;;) {
    const rows = await fetchBacklog(project, {
      status: 'active',
      sort: 'oldest',
      limit: OPEN_PAGE,
      ...(cursor === null ? {} : cursor),
    });
    count += rows.length;
    const last = rows[rows.length - 1];
    if (rows.length < OPEN_PAGE || last === undefined) return count;
    cursor = { afterCreatedAt: last.created_at, afterId: last.id };
  }
}

// Projects detail: the five view tabs and the selected view. Presence,
// friction (blockers/history) and activity live in their panels; the project
// title and four metric cards were removed in the main-view tabs redesign.
export function ProjectDetail({
  project,
  view = 'flowboard',
  onViewChange,
  version = 0,
  phases,
  statuses,
  counts,
  agents,
  lastActivity,
  coordinationAgents,
  coordinationAgentsError,
  globalOffline = false,
  reloadKey = 0,
  capabilities = [],
  boardPhase = null,
  onBoardPhase,
}: {
  project: string | null;
  view?: ProjectView;
  /** App owns the view selection; direct callers may omit it (local state). */
  onViewChange?: (view: ProjectView) => void;
  version?: number;
  phases: string[];
  statuses: string[];
  counts?: TaskCounts[string];
  agents?: Agent[];
  lastActivity?: Record<string, string | null>;
  coordinationAgents?: CoordinationAgent[] | null;
  coordinationAgentsError?: string;
  /** The app-wide banner is already offering one Retry for everything. */
  globalOffline?: boolean;
  /** The app-wide Retry's counter; a bump refetches the visible list too. */
  reloadKey?: number;
  /** The caller's capabilities (meta.capabilities): gates the backlog controls. */
  capabilities?: string[];
  /** The board's phase filter; null is All. Owned by App so the crumb can name it. */
  boardPhase?: number | null;
  onBoardPhase?: (index: number | null) => void;
}) {
  const canRead = capabilities.includes('read');
  const [items, setItems] = useState<TaskListItem[]>([]);
  const [listLoaded, setListLoaded] = useState(false);
  const [backlogOpenCount, setBacklogOpenCount] = useState<number | null>(null);
  const [sprintCount, setSprintCount] = useState<number | null>(null);
  const [listFailed, setListFailed] = useState(false);
  const [listKey, setListKey] = useState(0);
  const [sprintCountKey, setSprintCountKey] = useState(0);
  const [localView, setLocalView] = useState<ProjectView>(view);
  // A task link change changes the linked-task counts the panels render.
  const [linkedKey, setLinkedKey] = useState(0);
  // Which project the shown cards belong to; a switch clears them, a
  // live-update refetch keeps them until the fresh list lands.
  const shown = useRef<string | null>(null);

  useEffect(() => {
    setLocalView(view);
  }, [view]);

  useEffect(() => {
    // The Backlog tab count is the default Open view total (open + ready). Count
    // the same filtered list; fall back to the reporting report's open count if
    // the list read is unavailable.
    if (project === null || !canRead) {
      setBacklogOpenCount(null);
      return;
    }
    let live = true;
    setBacklogOpenCount(null);
    countOpenBacklog(project)
      .then((count) => {
        if (live) setBacklogOpenCount(count);
      })
      .catch(() => {
        fetchScrumsReport(project)
          .then((report) => {
            if (live) setBacklogOpenCount(report.backlog.open + report.backlog.ready);
          })
          .catch(() => {
            if (live) setBacklogOpenCount(null);
          });
      });
    return () => {
      live = false;
    };
  }, [project, version, reloadKey, listKey, canRead]);

  useEffect(() => {
    // The Sprints tab count is the project's total sprint count: the unfiltered
    // list, read without filters or paging.
    if (project === null || !canRead) {
      setSprintCount(null);
      return;
    }
    let live = true;
    setSprintCount(null);
    fetchSprints(project)
      .then((rows) => {
        if (live) setSprintCount(rows.length);
      })
      .catch(() => {
        if (live) setSprintCount(null);
      });
    return () => {
      live = false;
    };
  }, [project, version, reloadKey, listKey, sprintCountKey, canRead]);

  useEffect(() => {
    // Start empty so a project switch never shows the previous cards while the
    // new read is in flight.
    if (shown.current !== project) {
      shown.current = project;
      setItems([]);
      setListLoaded(false);
      setListFailed(false);
    }
    if (project === null) return;
    let live = true;
    // Every phase: the board's Phase control filters the fetched list.
    fetchTasks({ project })
      .then((next) => {
        if (!live) return;
        setItems(next);
        setListLoaded(true);
        setListFailed(false);
      })
      .catch(() => {
        if (live) setListFailed(true);
      });
    return () => {
      live = false;
    };
  }, [project, version, listKey, reloadKey]);

  if (project === null) {
    return (
      <div className="grid flex-1 place-items-center p-6">
        <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 text-center">
          <p className="text-sm font-semibold">Select a project</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Pick a project on the left to open its flow board.
          </p>
        </div>
      </div>
    );
  }

  void counts;
  void agents;
  void lastActivity;

  const activeView = onViewChange === undefined ? localView : view;
  const selectView = (next: ProjectView): void => {
    if (onViewChange !== undefined) onViewChange(next);
    else setLocalView(next);
  };
  const boardItems = items.filter(inBoardScope);
  // Counts only when available; a missing count renders nothing rather than a
  // wrong 0. Flowboard counts cards on the board (active sprint + carried);
  // Backlog counts the default Open backlog view; Sprints counts all sprints.
  const tabCount = (id: ProjectView): number | null => {
    if (id === 'flowboard') return listLoaded ? boardItems.length : null;
    if (id === 'backlog') return backlogOpenCount;
    if (id === 'sprints') return sprintCount;
    return null;
  };
  const countTitle = (id: ProjectView, count: number): string | undefined => {
    if (id === 'flowboard') return 'Cards on the board: active sprint + carried';
    if (id === 'backlog') return 'Open backlog items: default Open view';
    if (id === 'sprints') return `${count} ${count === 1 ? 'sprint' : 'sprints'}`;
    return undefined;
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
      {listFailed && !globalOffline && (
        <OfflineBanner onRetry={() => setListKey((k) => k + 1)} />
      )}

      <div
        role="group"
        aria-label="Project views"
        className="flex flex-wrap items-center gap-2 border-b border-border pb-3"
      >
        {PROJECT_VIEWS.map((entry) => {
          const active = activeView === entry.id;
          const count = tabCount(entry.id);
          return (
            <button
              key={entry.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => selectView(entry.id)}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3.5 py-1.5 text-[12.5px] transition-colors focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none ${
                active
                  ? 'border-border bg-accent text-foreground shadow-[0_0_0_1px_var(--border)_inset]'
                  : 'border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground'
              }`}
            >
              <span>{entry.label}</span>
              {count !== null && (
                <span
                  aria-hidden="true"
                  title={countTitle(entry.id, count)}
                  className="text-[11px] text-muted-foreground"
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {activeView === 'backlog' && (
        <BacklogPanel
          project={project}
          capabilities={capabilities}
          reloadKey={reloadKey + version + linkedKey}
        />
      )}

      {activeView === 'sprints' && (
        <SprintPanel
          project={project}
          capabilities={capabilities}
          reloadKey={reloadKey + version + linkedKey}
          onChanged={() => setSprintCountKey((key) => key + 1)}
        />
      )}

      {activeView === 'reports' && (
        <ReportsPanel
          project={project}
          capabilities={capabilities}
          reloadKey={reloadKey + version + linkedKey}
        />
      )}

      {activeView === 'coordination' && (
        <CoordinationPanel
          project={project}
          capabilities={capabilities}
          reloadKey={reloadKey + version + linkedKey}
          agents={coordinationAgents}
          agentsError={coordinationAgentsError}
          tasks={boardItems.map(({ id, title, assignee, assignee_role, assignee_agent, status }) => ({
            id,
            title,
            assignee,
            assignee_role,
            assignee_agent,
            status,
          }))}
        />
      )}

      {activeView === 'flowboard' && (
        <FlowBoard
          key={project}
          phases={phases}
          phaseFilter={boardPhase}
          onPhaseFilter={(index) => onBoardPhase?.(index)}
          statuses={statuses}
          items={boardItems}
          project={project}
          capabilities={capabilities}
          onChanged={() => {
            setListKey((k) => k + 1);
            setLinkedKey((k) => k + 1);
          }}
        />
      )}
    </div>
  );
}
