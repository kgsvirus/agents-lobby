import { useState } from 'react';
import { ChevronDown, Folder, LayoutGrid } from 'lucide-react';
import { agentLabel, hh, sortAgentsByRole } from '../lib/api';
import type { CoordinationAgent, PresenceState } from '../lib/coordination';
import { Button } from './ui/button';

interface Props {
  projects: string[];
  /** Presence roster from the one /api/coordination/agents fetch. */
  agents: CoordinationAgent[];
  /** The projects read failed: say so instead of claiming there are none. */
  error?: boolean;
  selected: string | null;
  expanded: Set<string>;
  onToggleExpand: (project: string) => void;
  /** Picking a project opens its flow board. */
  onSelectProject: (project: string) => void;
  /** Opens the projects dialog (add and remove); lives in the header so it exists with zero projects. */
  onAddProject: () => void;
}

const DOT_CLASS: Record<PresenceState, string> = {
  thinking: 'bg-violet-500',
  typing: 'bg-blue-500',
  working: 'bg-emerald-500',
  idle: 'bg-amber-500',
  offline: 'bg-red-500',
  unknown: 'bg-muted-foreground/40',
};

// Projects -> the project's agent list. The chevron sits at the far right of
// the project row; expanding shows each agent's name, role, presence and last
// activity. The five view tabs live in the main view. Search filters project
// names.
export function ProjectsNav({
  projects,
  agents,
  error = false,
  selected,
  expanded,
  onToggleExpand,
  onSelectProject,
  onAddProject,
}: Props) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();

  const agentsOf = (project: string) => agents.filter((a) => a.project === project);
  const stampOf = (project: string) => {
    const ts = agentsOf(project)
      .map((a) => a.presence.lastActivityAt ?? '')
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
          const list = sortAgentsByRole(agentsOf(project));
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
                  {list.length === 0 ? (
                    <p className="px-2 py-1.5 text-[11px] text-muted-foreground">
                      No agents registered
                    </p>
                  ) : (
                    <ul aria-label={`${project} agents`} className="flex flex-col gap-0.5">
                      {list.map((agent) => (
                        <li
                          key={agent.name}
                          data-presence={agent.presence.state}
                          className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[12px]"
                        >
                          <span
                            aria-hidden="true"
                            className={`size-2 shrink-0 rounded-full ${DOT_CLASS[agent.presence.state]}`}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-foreground">{agent.name}</span>
                            <span className="block truncate text-[10px] text-muted-foreground">
                              {agentLabel(agent.agent, agent.role) ?? '-'}
                            </span>
                          </span>
                          <span className="shrink-0 text-[10px] text-muted-foreground">
                            {agent.presence.state}
                          </span>
                          <span className="w-9 shrink-0 text-right text-[10px] text-muted-foreground">
                            {agent.presence.lastActivityAt
                              ? hh(agent.presence.lastActivityAt)
                              : '-'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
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
