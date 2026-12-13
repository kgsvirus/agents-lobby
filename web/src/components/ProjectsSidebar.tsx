import { useState } from 'react';
import { ChevronDown, Folder, LayoutGrid } from 'lucide-react';
import type { Agent } from '../lib/api';
import { hh } from '../lib/api';
import { Button } from './ui/button';

/** The five views a selected project can show. Flowboard is the default. */
export const PROJECT_VIEWS = [
  { id: 'flowboard', label: 'Flowboard' },
  { id: 'coordination', label: 'Coordination' },
  { id: 'backlog', label: 'Backlog' },
  { id: 'sprints', label: 'Sprints' },
  { id: 'reports', label: 'Reports' },
] as const;

export type ProjectView = (typeof PROJECT_VIEWS)[number]['id'];

interface Props {
  projects: string[];
  agents: Agent[];
  lastActivity: Record<string, string | null>;
  /** The projects read failed: say so instead of claiming there are none. */
  error?: boolean;
  selected: string | null;
  /** The view the selected project is showing; exactly one row is active. */
  activeView: ProjectView;
  expanded: Set<string>;
  onToggleExpand: (project: string) => void;
  /** Picking a project opens its flow board. */
  onSelectProject: (project: string) => void;
  /** Picking a view swaps the main view for that project. */
  onSelectView: (project: string, view: ProjectView) => void;
  /** Opens the projects dialog (add and remove); lives in the header so it exists with zero projects. */
  onAddProject: () => void;
}

// Projects -> views. The chevron sits at the far right of the project row; the
// five views hang under it and selecting one swaps the main view. The search
// filters project names.
export function ProjectsNav({
  projects,
  agents,
  lastActivity,
  error = false,
  selected,
  activeView,
  expanded,
  onToggleExpand,
  onSelectProject,
  onSelectView,
  onAddProject,
}: Props) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();

  const agentsOf = (project: string) => agents.filter((a) => a.project === project);
  const stampOf = (project: string) => {
    // /api/last-activity has no project:* keys - aggregate the project's agents.
    const ts = agentsOf(project)
      .map((a) => lastActivity[`agent:${a.name}`] ?? '')
      .filter(Boolean)
      .sort()
      .slice(-1)[0];
    return ts ? hh(ts) : '';
  };

  const rowClass = (active: boolean) =>
    `flex w-full items-start gap-2 border-b border-border py-2.5 pr-2 pl-3.5 text-left transition-colors hover:bg-accent ${
      active ? 'bg-accent shadow-[inset_2px_0_0_var(--primary)]' : ''
    }`;

  const visible = projects.filter((p) => !q || p.toLowerCase().includes(q));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3.5">
        <h2 className="text-sm font-semibold text-foreground">Projects</h2>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          aria-label="Manage projects"
          onClick={onAddProject}
        >
          Manage
        </Button>
      </div>

      <div className="px-3 pt-3 pb-2">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search projects..."
          className="h-8 w-full rounded-lg border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {(!q || 'all'.includes(q)) && (
          <button
            type="button"
            onClick={() => onSelectProject('')}
            className={`${rowClass(selected === null)} cursor-pointer focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none`}
          >
            <LayoutGrid size={15} className="mt-0.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-semibold text-foreground">ALL</span>
              <span className="mt-0.5 block text-[11px] text-muted-foreground">
                Every project on this machine
              </span>
            </span>
            <span className="mt-0.5 shrink-0 text-[11px] text-muted-foreground">
              {projects.length}
            </span>
          </button>
        )}

        {visible.map((project) => {
          const open = expanded.has(project);
          const list = agentsOf(project);
          const active = selected === project;
          return (
            <div key={project}>
              <div className={rowClass(active)}>
                <button
                  type="button"
                  onClick={() => onSelectProject(project)}
                  className="flex min-w-0 flex-1 items-start gap-2 text-left focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
                >
                  <Folder size={15} className="mt-0.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-semibold text-foreground">
                      {project}
                    </span>
                    <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                      {list.length > 0
                        ? `${list.length} agent${list.length === 1 ? '' : 's'} - last activity ${stampOf(project) || '-'}`
                        : 'No agents registered'}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onToggleExpand(project)}
                  aria-expanded={open}
                  aria-label={`${open ? 'Collapse' : 'Expand'} ${project}`}
                  className="mt-0.5 grid size-6 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
                >
                  <ChevronDown
                    size={14}
                    className={`transition-transform ${open ? '' : '-rotate-90'}`}
                  />
                </button>
              </div>

              {open && (
                <div className="mr-2 mb-1.5 ml-5 border-l border-border pl-1.5">
                  {PROJECT_VIEWS.map((entry) => {
                    const viewActive = active && activeView === entry.id;
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        aria-current={viewActive ? 'page' : undefined}
                        onClick={() => onSelectView(project, entry.id)}
                        className={`flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] hover:bg-accent focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none ${
                          viewActive
                            ? 'bg-accent text-foreground shadow-[inset_2px_0_0_var(--primary)]'
                            : 'text-muted-foreground'
                        }`}
                      >
                        <span className="truncate">{entry.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}

        {visible.length === 0 && (
          <p className="px-3.5 py-6 text-xs text-muted-foreground">
            {error
              ? "Couldn't load projects."
              : projects.length === 0
                ? 'No projects found.'
                : 'No matches.'}
          </p>
        )}
      </div>
    </div>
  );
}
