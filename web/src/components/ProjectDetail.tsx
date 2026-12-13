'use client';

import { useEffect, useRef, useState } from 'react';
import { Agent, hh } from '../lib/api';
import { fetchTasks, type TaskCounts, type TaskListItem } from '../lib/tasks';
import { BacklogPanel } from './BacklogPanel';
import { SprintPanel } from './SprintPanel';
import { ReportsPanel } from './ReportsPanel';
import { CoordinationPanel } from './CoordinationPanel';
import { Button } from './ui/button';
import { FlowBoard } from './FlowBoard';
import { OfflineBanner } from './OfflineBanner';

// Projects detail: page header, metrics strip, and one flow board for the
// selected phase. Agents and last activity stay chat-derived; phases and work
// items come from /api/tasks/counts, the board from the task list.
export function ProjectDetail({
  project,
  phaseIndex,
  version = 0,
  phases,
  statuses,
  counts,
  agents,
  lastActivity,
  globalOffline = false,
  reloadKey = 0,
  capabilities = [],
}: {
  project: string | null;
  phaseIndex: number;
  version?: number;
  phases: string[];
  statuses: string[];
  counts?: TaskCounts[string];
  agents: Agent[];
  lastActivity: Record<string, string | null>;
  /** The app-wide banner is already offering one Retry for everything. */
  globalOffline?: boolean;
  /** The app-wide Retry's counter; a bump refetches the visible list too. */
  reloadKey?: number;
  /** The caller's capabilities (meta.capabilities): gates the backlog controls. */
  capabilities?: string[];
}) {
  const [items, setItems] = useState<TaskListItem[]>([]);
  const [backlogOpen, setBacklogOpen] = useState(false);
  const [sprintsOpen, setSprintsOpen] = useState(false);
  const [reportsOpen, setReportsOpen] = useState(false);
  const [coordinationOpen, setCoordinationOpen] = useState(false);
  const [listFailed, setListFailed] = useState(false);
  const [listKey, setListKey] = useState(0);
  // A task link change changes the linked-task counts the panels render.
  const [linkedKey, setLinkedKey] = useState(0);
  // Which (project, phase) the shown cards belong to; a switch clears them,
  // a live-update refetch keeps them until the fresh list lands.
  const shown = useRef<string | null>(null);

  useEffect(() => {
    const selection = project === null ? null : `${project}/${phaseIndex}`;
    // Start empty so a project/phase switch never shows the previous cards
    // while the new read is in flight.
    if (shown.current !== selection) {
      shown.current = selection;
      setItems([]);
      setListFailed(false);
    }
    if (project === null) return;
    let live = true;
    fetchTasks({ project, phase: phaseIndex })
      .then((next) => {
        if (!live) return;
        setItems(next);
        setListFailed(false);
      })
      .catch(() => {
        if (live) setListFailed(true);
      });
    return () => {
      live = false;
    };
  }, [project, phaseIndex, version, listKey, reloadKey]);

  if (project === null) {
    return (
      <div className="grid flex-1 place-items-center p-6">
        <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 text-center">
          <p className="text-sm font-semibold">Select a project</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Pick a folder on the left, then a phase, to open its flow board.
          </p>
        </div>
      </div>
    );
  }

  const projectAgents = agents.filter((a) => a.project === project);
  // /api/last-activity has no project:* keys - aggregate the project's agents.
  const stamp = projectAgents
    .map((a) => lastActivity[`agent:${a.name}`] ?? '')
    .filter(Boolean)
    .sort()
    .slice(-1)[0];
  const phaseLabel = phases[phaseIndex] ?? '';

  const metrics = [
    { label: 'Agents', value: String(projectAgents.length) },
    { label: 'Phases', value: String(phases.length) },
    {
      label: 'Work items',
      value: String(counts?.phases.reduce((total, n) => total + n, 0) ?? 0),
    },
    { label: 'Last activity', value: stamp ? hh(stamp) : '-' },
  ];

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
      {listFailed && !globalOffline && (
        <OfflineBanner onRetry={() => setListKey((k) => k + 1)} />
      )}

      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold text-foreground">{project}</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {projectAgents.length} agent{projectAgents.length === 1 ? '' : 's'} - last activity{' '}
            {stamp ? hh(stamp) : '-'}
          </p>
        </div>
        <div className="ml-auto flex gap-2">
          <Button variant="outline" size="sm" onClick={() => setBacklogOpen((open) => !open)}>
            Backlog
          </Button>
          <Button variant="outline" size="sm" onClick={() => setSprintsOpen((open) => !open)}>
            Sprints
          </Button>
          <Button variant="outline" size="sm" onClick={() => setReportsOpen((open) => !open)}>
            Reports
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setCoordinationOpen((open) => !open)}
          >
            Coordination
          </Button>
          <Button variant="outline" size="sm" disabled title="Not wired yet">
            Open folder
          </Button>
        </div>
      </div>

      {backlogOpen && (
        <BacklogPanel
          project={project}
          capabilities={capabilities}
          reloadKey={reloadKey + version + linkedKey}
        />
      )}

      {sprintsOpen && (
        <SprintPanel
          project={project}
          capabilities={capabilities}
          reloadKey={reloadKey + version + linkedKey}
        />
      )}

      {reportsOpen && (
        <ReportsPanel
          project={project}
          capabilities={capabilities}
          reloadKey={reloadKey + version + linkedKey}
        />
      )}

      {coordinationOpen && (
        <CoordinationPanel
          project={project}
          capabilities={capabilities}
          reloadKey={reloadKey + version + linkedKey}
          tasks={items.map(({ id, title, assignee, status }) => ({ id, title, assignee, status }))}
        />
      )}

      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        {metrics.map((m) => (
          <div key={m.label} className="rounded-lg border border-border bg-card px-3 py-2">
            <div className="truncate text-[10px] tracking-[0.06em] text-muted-foreground uppercase">
              {m.label}
            </div>
            <div className="mt-0.5 text-[17px] font-semibold text-foreground">{m.value}</div>
          </div>
        ))}
      </div>

      <FlowBoard
        key={`${project}/${phaseIndex}`}
        phaseIndex={phaseIndex}
        phaseLabel={phaseLabel}
        statuses={statuses}
        items={items}
        project={project}
        capabilities={capabilities}
        onChanged={() => {
          setListKey((k) => k + 1);
          setLinkedKey((k) => k + 1);
        }}
      />
    </div>
  );
}
