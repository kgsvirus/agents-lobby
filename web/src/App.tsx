'use client';
import { useEffect, useState } from 'react';
import { Agent, View, fetchAgents, fetchLastActivity } from './lib/api';
import { useMessages, viewKey } from './hooks/useMessages';
import { useTaskEvents } from './hooks/useTaskEvents';
import { useTheme } from './hooks/useTheme';
import { ContentBar } from './components/ContentBar';
import { OfflineBanner } from './components/OfflineBanner';
import { Rail, type Module } from './components/Rail';
import { ChatNav } from './components/Sidebar';
import { ProjectsNav, type ProjectView } from './components/ProjectsSidebar';
import { ProjectDetail } from './components/ProjectDetail';
import { AddProjectDialog } from './components/AddProjectDialog';
import { ChatFeed } from './components/ChatFeed';
import { Composer } from './components/Composer';
import { TypingIndicator } from './components/TypingIndicator';
import { Sidebar, SidebarContent, SidebarInset, SidebarProvider } from './components/ui/sidebar';
import { fetchTaskCounts, fetchTaskMeta, type TaskCounts, type TaskMeta } from './lib/tasks';
import { fetchProjects, type RegisteredProject } from './lib/projects';
import { typingInView } from './lib/typing';

// Client-side only (static export; no SSR data fetching, no Server Actions,
// no db access - decision 2). Sidebar collapse state is read in a mount
// effect, not in the initializer: the page is prerendered at build time, so
// render-path localStorage access would break the export (and hydration).
export default function App() {
  const [module, setModule] = useState<Module>('chat');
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
  const [projectView, setProjectView] = useState<ProjectView>('flowboard');
  const [boardPhase, setBoardPhase] = useState<number | null>(null);
  const [projectsExpanded, setProjectsExpanded] = useState<Set<string>>(() => new Set());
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
  const { feed, failed: feedFailed, retry: retryFeed, loadOlder, recents, typing } = useMessages(view, agents);
  const typingEntries = typingInView(typing, view, agents);
  const [theme, selectTheme] = useTheme();
  // Live board updates: one version bump per burst while the module is open.
  const tasksVersion = useTaskEvents(module === 'projects');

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
    module === 'chat'
      ? view.kind === 'agent'
        ? ['Chat room', ...(agentProject ? [agentProject] : []), view.name]
        : ['Chat room', title]
      : module === 'projects'
        ? project === null
          ? ['Projects', 'ALL']
          : ['Projects', project, ...(boardPhase === null ? [] : [`Phase ${boardPhase + 1}`])]
        : ['Office'];

  return (
    <SidebarProvider
      className="h-svh overflow-hidden"
      open={sidebarOpen}
      onOpenChange={setSidebarOpen}
      style={{ '--sidebar-width': '20rem' } as React.CSSProperties}
    >
      <Rail module={module} onModule={setModule} theme={theme} onTheme={selectTheme} />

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
              agents={agents}
              lastActivity={lastActivity}
              error={readFailures.projects}
              selected={project}
              activeView={projectView}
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
                  setProjectView('flowboard');
                  setBoardPhase(null);
                  return;
                }
                setProject(p);
                setProjectView('flowboard');
                setBoardPhase(null);
                setProjectsExpanded((prev) => new Set(prev).add(p));
              }}
              onSelectView={(p, next) => {
                setProject(p);
                setProjectView(next);
                setProjectsExpanded((prev) => new Set(prev).add(p));
              }}
              onAddProject={() => setAddOpen(true)}
            />
          )}
        </SidebarContent>
      </Sidebar>

      <SidebarInset className="min-h-0 min-w-0">
        <ContentBar crumbs={crumbs} />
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
            <ProjectDetail
              project={project}
              view={projectView}
              version={tasksVersion}
              phases={phases}
              statuses={meta?.statuses ?? []}
              counts={project === null ? undefined : taskCounts[project]}
              agents={agents}
              lastActivity={lastActivity}
              globalOffline={offline}
              reloadKey={reloadKey}
              capabilities={meta?.capabilities ?? []}
              boardPhase={boardPhase}
              onBoardPhase={setBoardPhase}
            />
            <AddProjectDialog
              open={addOpen}
              onOpenChange={setAddOpen}
              onChanged={refreshProjects}
              counts={taskCounts}
            />
          </>
        )}

        {module === 'office' && (
          <div className="flex min-h-0 flex-1 items-center justify-center p-6">
            <div className="w-full max-w-md rounded-xl border border-border bg-card p-6 text-center">
              <p className="text-sm font-semibold">Office</p>
              <p className="mt-1 text-sm text-muted-foreground">Coming soon.</p>
            </div>
          </div>
        )}
      </SidebarInset>
    </SidebarProvider>
  );
}
