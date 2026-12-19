'use client';
import { useEffect, useRef, useState } from 'react';
import { Agent, ApiError, View, fetchAgents, fetchLastActivity } from './lib/api';
import { useMessages, viewKey } from './hooks/useMessages';
import { useTheme } from './hooks/useTheme';
import { ContentBar } from './components/ContentBar';
import { OfflineBanner } from './components/OfflineBanner';
import { Rail, type Module } from './components/Rail';
import { ChatNav } from './components/Sidebar';
import { ProjectsNav } from './components/ProjectsSidebar';
import { ProjectDetail } from './components/ProjectDetail';
import { AllPortfolioView } from './components/AllPortfolioView';
import { AddProjectDialog } from './components/AddProjectDialog';
import { ChatFeed } from './components/ChatFeed';
import { Composer } from './components/Composer';
import { FloatingChatLauncher } from './components/FloatingChatLauncher';
import { MetricsView } from './components/MetricsView';
import { TypingIndicator } from './components/TypingIndicator';
import { Sidebar, SidebarContent, SidebarInset, SidebarProvider } from './components/ui/sidebar';
import { fetchTaskCounts, fetchTaskMeta, type TaskCounts, type TaskMeta } from './lib/tasks';
import { fetchProjects, type RegisteredProject } from './lib/projects';
import { fetchCoordinationAgents, type CoordinationAgent, type PresenceState } from './lib/coordination';
import { typingInView } from './lib/typing';
import type { ProjectView } from './lib/projectViews';

// The floating boss launcher is enabled for Projects and Metrics (D54,
// 2026-12-19); another module joins by adding its id to FLOATING_CHAT_MODULES.
const FLOATING_CHAT_MODULES: readonly string[] = ['projects', 'metrics'];
const BOSS_CONVERSATION: View = { kind: 'boss' };

// Client-side only (static export; no SSR data fetching, no Server Actions,
// no db access - decision 2). Sidebar collapse state is read in a mount
// effect, not in the initializer: the page is prerendered at build time, so
// render-path localStorage access would break the export (and hydration).
export default function App() {
  // D54 (human, 2026-12-19): every fresh load/reload lands on the dashboard;
  // no persistence - the rail still switches freely until the next reload.
  const [module, setModule] = useState<Module>('metrics');
  const [agents, setAgents] = useState<Agent[]>([]);
  const [view, setView] = useState<View>({ kind: 'boss' });
  // Chat list: expanded by default (empty collapsed set on first load); the
  // user's collapse choices persist across load/reload.
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [lastActivity, setLastActivity] = useState<Record<string, string | null>>({});
  const [projects, setProjects] = useState<RegisteredProject[]>([]);
  const [addOpen, setAddOpen] = useState(false);
  // Projects module selection: project name, the view it shows, and the board's
  // phase filter (null = All). The filter lives here so the breadcrumb can name
  // the selected phase.
  const [project, setProject] = useState<string | null>(null);
  // View selection stays in App keyed by project; Flowboard is the default.
  const [projectViews, setProjectViews] = useState<Record<string, ProjectView>>({});
  const projectView: ProjectView =
    project === null ? 'flowboard' : projectViews[project] ?? 'flowboard';
  const [boardPhase, setBoardPhase] = useState<number | null>(null);
  const [projectsExpanded, setProjectsExpanded] = useState<Set<string>>(() => new Set());
  // Presence: one roster fetch on project selection and on stream reconnect;
  // live phases arrive as typing frames on the single app-level SSE stream.
  const [coordinationAgents, setCoordinationAgents] = useState<CoordinationAgent[] | null>(null);
  const [coordinationError, setCoordinationError] = useState('');
  const [typingStates, setTypingStates] = useState<Record<string, PresenceState | null>>({});
  const [streamOpens, setStreamOpens] = useState(0);
  const [tasksVersion, setTasksVersion] = useState(0);
  const taskBurst = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bumpTasks = (): void => {
    if (taskBurst.current !== null) return;
    taskBurst.current = setTimeout(() => {
      taskBurst.current = null;
      setTasksVersion((v) => v + 1);
    }, 100);
  };
  // Task vocabulary and per-project counts: meta drives the phase/status names
  // everywhere; counts drives the sidebar and the work-items metric.
  const [meta, setMeta] = useState<TaskMeta | null>(null);
  const [taskCounts, setTaskCounts] = useState<TaskCounts>({});
  // The sidebar writes a `sidebar_state` cookie on every toggle; nothing used
  // to read it back, so a collapsed list re-opened on reload.
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // Read failures are tracked per source so the UI can say "can't reach the
  // API" instead of rendering an empty dashboard.
  const [readFailures, setReadFailures] = useState({
    agents: false,
    projects: false,
    activity: false,
    tasks: false,
  });
  const [reloadKey, setReloadKey] = useState(0);
  const { feed, failed: feedFailed, retry: retryFeed, loadOlder, recents, typing } = useMessages(
    view,
    agents,
    {
      onTypingFrame: (frame) => {
        setTypingStates((prev) => ({ ...prev, [frame.name]: frame.phase }));
      },
      onOpen: () => {
        // A fresh stream re-sends the typing snapshot; drop stale local phases
        // and refetch the roster once (one fetch per reconnect).
        setTypingStates({});
        setStreamOpens((n) => n + 1);
      },
      onTaskEvent: bumpTasks,
    },
  );
  const typingEntries = typingInView(typing, view, agents);
  const [theme, selectTheme] = useTheme();

  useEffect(
    () => () => {
      if (taskBurst.current !== null) clearTimeout(taskBurst.current);
    },
    [],
  );

  useEffect(() => {
    // One roster fetch on entering Projects (ALL or project selection) and on
    // stream reconnect; the roster carries every visible project's agents.
    if (module !== 'projects') return;
    let live = true;
    fetchCoordinationAgents()
      .then((payload) => {
        if (!live) return;
        setCoordinationAgents(payload.agents);
        setCoordinationError('');
      })
      .catch((err: unknown) => {
        if (!live) return;
        setCoordinationError(
          err instanceof ApiError ? err.message : 'Could not load the agents',
        );
      });
    return () => {
      live = false;
    };
  }, [module, streamOpens, reloadKey]);

  const presenceAgents = (coordinationAgents ?? []).map((agent) => {
    if (!Object.hasOwn(typingStates, agent.name)) return agent;
    const override = typingStates[agent.name];
    const state: PresenceState =
      override !== null && override !== undefined
        ? override
        : agent.presence.state === 'offline' || agent.presence.state === 'unknown'
          ? agent.presence.state
          : 'idle';
    return state === agent.presence.state
      ? agent
      : { ...agent, presence: { ...agent.presence, state } };
  });

  useEffect(() => {
    if (window.innerWidth < 768) return; // never auto-open the mobile sheet
    const match = document.cookie.match(/(?:^|;\s*)sidebar_state=(true|false)/);
    if (match) setSidebarOpen(match[1] === 'true');
  }, []);

  useEffect(() => {
    try {
      const saved = localStorage.getItem('lobby.sidebar.collapsed');
      if (saved) {
        const parsed: unknown = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.every((v) => typeof v === 'string')) {
          setCollapsed(new Set(parsed));
        }
      }
    } catch {
      /* storage unavailable - default expanded */
    }
  }, []);

  useEffect(() => {
    // Keep the last good data on failure; only flag it.
    fetchAgents()
      .then((next) => {
        setAgents(next);
        setReadFailures((f) => ({ ...f, agents: false }));
      })
      .catch(() => setReadFailures((f) => ({ ...f, agents: true })));
    // Store-backed sidebar stamps: one fetch on load, no polling.
    fetchLastActivity()
      .then((next) => {
        setLastActivity(next);
        setReadFailures((f) => ({ ...f, activity: false }));
      })
      .catch(() => setReadFailures((f) => ({ ...f, activity: true })));
    // The registry is the only source of projects now; on failure keep the
    // last good rows so the sidebar never blanks.
    fetchProjects()
      .then((next) => {
        setProjects(next);
        setReadFailures((f) => ({ ...f, projects: false }));
      })
      .catch(() => setReadFailures((f) => ({ ...f, projects: true })));
  }, [reloadKey]);

  const refreshProjects = () => {
    fetchProjects()
      .then((next) => {
        setProjects(next);
        setReadFailures((f) => ({ ...f, projects: false }));
      })
      .catch(() => setReadFailures((f) => ({ ...f, projects: true })));
  };

  // A selection that left the registry (removed by the dialog) must not keep
  // rendering its board; drop it as soon as the refreshed list arrives.
  useEffect(() => {
    if (project !== null && !projects.some((row) => row.name === project)) setProject(null);
  }, [projects, project]);

  useEffect(() => {
    // Meta and counts are one read: a failure keeps the last good pair so the
    // module never guesses phase or status names. Re-runs on a task event
    // burst; agents and activity above are not task-derived and stay put.
    Promise.all([fetchTaskMeta(), fetchTaskCounts()])
      .then(([nextMeta, nextCounts]) => {
        setMeta(nextMeta);
        setTaskCounts(nextCounts);
        setReadFailures((f) => ({ ...f, tasks: false }));
      })
      .catch(() => setReadFailures((f) => ({ ...f, tasks: true })));
  }, [reloadKey, tasksVersion, module]);

  const offline =
    readFailures.agents || readFailures.projects || readFailures.activity || readFailures.tasks || feedFailed;
  const retryAll = () => {
    setReloadKey((k) => k + 1);
    retryFeed();
  };

  const openProject = (name: string): void => {
    setProject(name);
    setProjectViews((prev) => ({ ...prev, [name]: 'flowboard' }));
    setBoardPhase(null);
    setProjectsExpanded((prev) => new Set(prev).add(name));
  };

  // Phase names come from meta.
  const phases = meta?.phases ?? [];

  const title =
    view.kind === 'all'
      ? 'All projects'
      : view.kind === 'boss'
        ? 'Boss'
        : view.kind === 'project'
          ? view.name
          : `${view.name} - ${agents.find((a) => a.name === view.name)?.project ?? ''}`;

  // An agent belongs to a project, so the chat breadcrumb nests like the
  // Projects module does: Chat room > <project> > <agent>. Crumbs are plain
  // text (no navigation).
  const agentProject =
    view.kind === 'agent'
      ? agents.find((a) => a.name === view.name)?.project ?? ''
      : '';

  const crumbs =
    module === 'metrics'
      ? ['Metrics']
      : module === 'chat'
        ? view.kind === 'agent'
          ? ['Chat room', ...(agentProject ? [agentProject] : []), view.name]
          : ['Chat room', title]
        : module === 'projects'
          ? project === null
            ? ['Projects', 'ALL']
            : ['Projects', project, ...(boardPhase === null ? [] : [`Phase ${boardPhase + 1}`])]
          : ['Office'];

  // Metrics is self-contained: no sidebar content and no trigger for it.
  const metricsActive = module === 'metrics';

  return (
    <SidebarProvider
      className="h-svh overflow-hidden"
      open={sidebarOpen}
      onOpenChange={setSidebarOpen}
      style={{ '--sidebar-width': '20rem' } as React.CSSProperties}
    >
      <Rail module={module} onModule={setModule} theme={theme} onTheme={selectTheme} />

      {!metricsActive && (
        <Sidebar collapsible="offcanvas">
          <SidebarContent className="gap-0 overflow-hidden p-0">
          {module === 'chat' && (
            <ChatNav
              agents={agents}
              recents={recents}
              lastActivity={lastActivity}
              view={view}
              collapsed={collapsed}
              onToggleExpand={(p) =>
                setCollapsed((prev) => {
                  const next = new Set(prev);
                  next.has(p) ? next.delete(p) : next.add(p);
                  try {
                    localStorage.setItem('lobby.sidebar.collapsed', JSON.stringify([...next]));
                  } catch {
                    /* storage unavailable - session-only */
                  }
                  return next;
                })
              }
              onSelect={(v) => setView(v)}
            />
          )}
          {module === 'projects' && (
            <ProjectsNav
              projects={projects.map((p) => p.name)}
              agents={presenceAgents}
              error={readFailures.projects}
              selected={project}
              expanded={projectsExpanded}
              onToggleExpand={(p) =>
                setProjectsExpanded((prev) => {
                  const next = new Set(prev);
                  next.has(p) ? next.delete(p) : next.add(p);
                  return next;
                })
              }
              onSelectProject={(p) => {
                if (p === '') {
                  setProject(null);
                  setBoardPhase(null);
                  return;
                }
                openProject(p);
              }}
              onAddProject={() => setAddOpen(true)}
            />
          )}
        </SidebarContent>
        </Sidebar>
      )}

      <SidebarInset className="min-h-0 min-w-0">
        <ContentBar crumbs={crumbs} showTrigger={!metricsActive} />
        {offline && <OfflineBanner onRetry={retryAll} />}

        {/* Chat stays MOUNTED but hidden across module round-trips: this
            preserves ChatFeed reading position and the Composer draft. */}
        <div
          className="flex min-h-0 flex-1"
          style={module === 'chat' ? undefined : { display: 'none' }}
        >
          <div className="flex min-w-0 flex-1 flex-col">
            <ChatFeed
              active={module === 'chat'}
              msgs={feed.messages}
              directional={view.kind !== 'boss'}
              loadingOlder={feed.loadingOlder}
              hasMore={feed.hasMore}
              ready={feed.ready}
              error={feedFailed}
              onRetry={retryFeed}
              onLoadOlder={loadOlder}
              resetKey={viewKey(view)}
              footer={
                typingEntries.length > 0 ? <TypingIndicator entries={typingEntries} /> : null
              }
            />
            <Composer
              key={`${view.kind}:${'name' in view ? view.name : ''}`}
              agents={agents}
              view={view}
              onSent={() => fetchAgents().then(setAgents)}
            />
          </div>
        </div>

        {module === 'projects' && (
          <>
            {project === null ? (
              <AllPortfolioView
                presenceAgents={presenceAgents}
                onOpenProject={openProject}
                reloadKey={reloadKey}
                version={tasksVersion}
              />
            ) : (
              <ProjectDetail
                project={project}
                view={projectView}
                onViewChange={(next) => {
                  if (project !== null) setProjectViews((prev) => ({ ...prev, [project]: next }));
                }}
                version={tasksVersion}
                phases={phases}
                statuses={meta?.statuses ?? []}
                coordinationAgents={coordinationAgents === null ? null : presenceAgents}
                coordinationAgentsError={coordinationError}
                globalOffline={offline}
                reloadKey={reloadKey}
                capabilities={meta?.capabilities ?? []}
                boardPhase={boardPhase}
                onBoardPhase={setBoardPhase}
              />
            )}
            <AddProjectDialog
              open={addOpen}
              onOpenChange={setAddOpen}
              onChanged={refreshProjects}
              counts={taskCounts}
            />
          </>
        )}

        {module === 'metrics' && <MetricsView />}

        {module === 'office' && (
          <div className="flex min-h-0 flex-1 items-center justify-center p-6">
            <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 text-center">
              <p className="text-sm font-semibold">Office</p>
              <p className="mt-1 text-sm text-muted-foreground">Coming soon.</p>
            </div>
          </div>
        )}
      </SidebarInset>

      <FloatingChatLauncher
        module={module}
        enabledModules={FLOATING_CHAT_MODULES}
        conversation={BOSS_CONVERSATION}
        agents={agents}
      />
    </SidebarProvider>
  );
}
