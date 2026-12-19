'use client';

import { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Button } from './ui/button';
import { ApprovalPanel } from './ApprovalPanel';
import { fetchBacklog, type BacklogItem } from '../lib/backlog';
import { agentLabel } from '../lib/api';
import { inBoardScope, updateTask, type TaskListItem } from '../lib/tasks';

const assigneeOf = (item: TaskListItem): string => item.assignee ?? 'Unassigned';
const ownerLabelOf = (item: TaskListItem): string | null =>
  agentLabel(item.assignee_agent, item.assignee_role);
const tagOf = (item: TaskListItem): string => item.tag?.name ?? 'No tag';

const linkLabel = (item: TaskListItem): string => {
  const link = item.backlog_item;
  if (link === null) return 'No backlog link';
  const sprint = link.sprint === null ? '' : ` - Sprint #${link.sprint.number} ${link.sprint.name}`;
  return `Backlog #${link.number} ${link.title}${sprint}`;
};

// Flow board for a project: columns come from the meta statuses, cards from
// the real task list. The Phase control filters client-side; a card shows its
// own phase and backlog link. A caller with `update` may link or unlink it to a
// same-project backlog item.
export function FlowBoard({
  phases,
  phaseFilter,
  onPhaseFilter,
  statuses,
  items,
  project,
  capabilities = [],
  onChanged,
}: {
  phases: string[];
  /** null = All phases. */
  phaseFilter: number | null;
  onPhaseFilter: (index: number | null) => void;
  statuses: string[];
  items: TaskListItem[];
  project: string;
  capabilities?: string[];
  /** A successful link change asks the owner to refetch tasks and panels. */
  onChanged?: () => void;
}) {
  const canUpdate = capabilities.includes('update');
  // T5: active sprint items plus carried items until the next sprint starts.
  const scoped = items.filter(inBoardScope);
  const activeSprint =
    scoped.map((item) => item.backlog_item?.sprint ?? null).find((s) => s?.status === 'active') ??
    null;
  const sprintLabel =
    activeSprint === null
      ? scoped.length === 0
        ? 'No active sprint'
        : 'No active sprint - carried from the last sprint'
      : new RegExp(`^Sprint ${activeSprint.number}(?!\\d)`).test(activeSprint.name)
        ? activeSprint.name
        : `Sprint ${activeSprint.number} - ${activeSprint.name}`;
  const [backlog, setBacklog] = useState<BacklogItem[]>([]);
  const [editing, setEditing] = useState<number | null>(null);
  const [approvalsFor, setApprovalsFor] = useState<number | null>(null);
  const [selectedLink, setSelectedLink] = useState('');
  const [linkError, setLinkError] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [panel, setPanel] = useState(false);
  // Card order inside a column: created_at, tie-broken on id. Deliberately not
  // updated_at - a card moving between columns must not reshuffle.
  const [sort, setSort] = useState<'newest' | 'oldest'>('newest');
  // Hidden facets rather than selected ones: a facet that appears later (a new
  // tag or assignee) is visible by default and stale entries filter nothing.
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());

  const assignees = [...new Set(scoped.map(assigneeOf))].sort();
  const tags = [...new Set(scoped.map(tagOf))].sort();

  const facetKeys = [
    ...statuses.map((s) => `status:${s}`),
    ...assignees.map((a) => `agent:${a}`),
    ...tags.map((t) => `tag:${t}`),
  ];
  const activeCount = facetKeys.filter((key) => hidden.has(key)).length;

  const q = query.trim().toLowerCase();
  // Per-phase totals for the Phase control; the current selection then narrows
  // the list before the search and the facet checkboxes see it.
  const phaseCounts = phases.map((_, index) => scoped.filter((it) => it.phase === index).length);
  const phaseScoped = phaseFilter === null ? scoped : scoped.filter((it) => it.phase === phaseFilter);
  const order = sort === 'newest' ? -1 : 1;
  const byCreated = (a: TaskListItem, b: TaskListItem): number => {
    const at = a.created_at.localeCompare(b.created_at);
    return at !== 0 ? at * order : (a.id - b.id) * order;
  };
  const visible = phaseScoped.filter(
    (it) =>
      !hidden.has(`status:${it.status}`) &&
      !hidden.has(`agent:${assigneeOf(it)}`) &&
      !hidden.has(`tag:${tagOf(it)}`) &&
      (!q || it.title.toLowerCase().includes(q)),
  );

  const toggle = (key: string) =>
    setHidden((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });

  useEffect(() => {
    if (!panel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPanel(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [panel]);

  useEffect(() => {
    if (!canUpdate) return;
    let live = true;
    fetchBacklog(project)
      .then((next) => {
        if (live) setBacklog(next);
      })
      .catch(() => {
        // A failed candidate read leaves the editor with "No link" only.
      });
    return () => {
      live = false;
    };
  }, [project, canUpdate]);

  const saveLink = async (item: TaskListItem): Promise<void> => {
    setLinkBusy(true);
    setLinkError('');
    try {
      await updateTask(item.id, {
        backlog_item_id: selectedLink === '' ? null : Number(selectedLink),
      });
      setEditing(null);
      onChanged?.();
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : 'Could not update the link');
    } finally {
      setLinkBusy(false);
    }
  };

  const clear = () => {
    setQuery('');
    setHidden(new Set());
  };

  const visibleStatuses = statuses.filter((s) => !hidden.has(`status:${s}`));

  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col rounded-xl border border-border bg-card">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3.5 py-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-2 text-[13px] font-semibold">
          <span className="size-[7px] shrink-0 rounded-full bg-green-500 ring-3 ring-green-500/15" />
          <span className="shrink-0">Flow board</span>
          <span
            className="min-w-0 truncate text-[11px] font-normal whitespace-nowrap text-muted-foreground"
            title={sprintLabel}
          >
            {sprintLabel}
          </span>
        </div>

        {/* The controls row wraps its own items on mobile/tablet (T12 audit:
            an unwrapped row clipped Sort at x 360..455 and Clear at 801..844
            inside a 390px viewport). Desktop keeps one right-aligned line. */}
        <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
            Phase:
            <select
              aria-label="Phase filter"
              value={phaseFilter === null ? '' : String(phaseFilter)}
              onChange={(e) => onPhaseFilter(e.target.value === '' ? null : Number(e.target.value))}
              className="h-7 cursor-pointer rounded-md border border-border bg-background px-1.5 text-[11.5px] text-foreground focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
            >
              <option value="">All ({scoped.length})</option>
              {phases.map((label, index) => (
                <option key={label} value={String(index)}>
                  {`Phase ${index + 1} - ${label} (${phaseCounts[index]})`}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
            Sort:
            <select
              aria-label="Sort cards"
              value={sort}
              onChange={(e) => setSort(e.target.value === 'oldest' ? 'oldest' : 'newest')}
              className="h-7 cursor-pointer rounded-md border border-border bg-background px-1.5 text-[11.5px] text-foreground focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
            >
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
            </select>
          </label>

          <div className="relative w-[210px] shrink-0">
            <svg
              className="absolute top-1/2 left-2 -translate-y-1/2 text-muted-foreground"
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter work items..."
              className="h-7 w-full rounded-md border border-border bg-background pr-2 pl-7 text-[11.5px] text-foreground placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
            />
          </div>

          <div className="relative">
            <button
              type="button"
              onClick={() => setPanel((p) => !p)}
              aria-expanded={panel}
              className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-2 text-[11.5px] text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:outline-none"
            >
              Filter: {activeCount === 0 ? 'all' : activeCount}
              <ChevronDown size={11} />
            </button>

            {panel && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setPanel(false)} aria-hidden="true" />
                <div
                  role="group"
                  aria-label="Work item filters"
                  className="max-md:fixed max-md:inset-x-3 max-md:bottom-3 max-md:top-auto max-md:z-50 max-md:max-h-[60vh] max-md:w-auto md:absolute md:top-full md:right-0 md:z-50 md:mt-1.5 max-h-[430px] w-60 overflow-auto rounded-lg border border-border bg-card p-1.5 shadow-xl"
                >
                  <Group label="Status">
                    {statuses.length === 0 ? (
                      <p className="px-1 text-[11px] text-muted-foreground">No statuses</p>
                    ) : (
                      statuses.map((s) => (
                        <Check
                          key={s}
                          label={s}
                          checked={!hidden.has(`status:${s}`)}
                          onChange={() => toggle(`status:${s}`)}
                        />
                      ))
                    )}
                  </Group>
                  <Group label="Agent">
                    {assignees.length === 0 ? (
                      <p className="px-1 text-[11px] text-muted-foreground">No assignees</p>
                    ) : (
                      assignees.map((a) => (
                        <Check
                          key={a}
                          label={a}
                          checked={!hidden.has(`agent:${a}`)}
                          onChange={() => toggle(`agent:${a}`)}
                        />
                      ))
                    )}
                  </Group>
                  <Group label="Tag">
                    {tags.length === 0 ? (
                      <p className="px-1 text-[11px] text-muted-foreground">No tags</p>
                    ) : (
                      tags.map((t) => (
                        <Check
                          key={t}
                          label={t}
                          checked={!hidden.has(`tag:${t}`)}
                          onChange={() => toggle(`tag:${t}`)}
                        />
                      ))
                    )}
                  </Group>
                </div>
              </>
            )}
          </div>

          <span className="text-[11px] whitespace-nowrap text-muted-foreground">
            {visible.length} item{visible.length === 1 ? '' : 's'}
          </span>
          <Button variant="ghost" size="sm" onClick={clear} className="h-7 px-2 text-[11.5px]">
            Clear
          </Button>
        </div>
      </div>

      {/* The grid owns the vertical space: one bounded row, so a tall column
          scrolls its own cards instead of growing the page. */}
      <div className="grid min-h-0 min-w-0 flex-1 auto-cols-[minmax(178px,1fr)] grid-flow-col grid-rows-[minmax(0,1fr)] gap-2 overflow-x-auto p-2.5">
        {visibleStatuses.map((s) => {
          const inColumn = visible.filter((it) => it.status === s).sort(byCreated);
          return (
            <section
              key={s}
              className="flex min-h-0 flex-col gap-2 overflow-hidden rounded-lg border border-border bg-background p-2"
            >
              <h3 className="flex shrink-0 items-center gap-1.5 text-[11px] font-semibold tracking-[0.04em] text-foreground uppercase">
                {s}
                <span className="ml-auto rounded-full bg-muted px-1.5 text-[10px] text-muted-foreground">
                  {inColumn.length}
                </span>
              </h3>
              <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
                {inColumn.length === 0 ? (
                  <div className="rounded-md border border-dashed border-border px-1.5 py-3.5 text-center text-[10.5px] text-muted-foreground">
                    No items
                  </div>
                ) : (
                  inColumn.map((it) => (
                    <div
                      key={it.id}
                      className="rounded-md border border-border bg-card px-2 py-2"
                    >
                      <p className="text-[11.5px] leading-snug font-semibold text-foreground">
                        {it.title}
                      </p>
                      <p className="mt-0.5 text-[10.5px] text-muted-foreground">
                        Phase {it.phase + 1}
                        {phases[it.phase] ? ` - ${phases[it.phase]}` : ''}
                      </p>
                      <p className="mt-0.5 text-[10.5px] text-muted-foreground">
                        {assigneeOf(it)}
                        {ownerLabelOf(it) ? ` (${ownerLabelOf(it)})` : ''}
                      </p>
                    {it.handoff_note ? (
                      <p
                        className="mt-0.5 truncate text-[10.5px] text-muted-foreground"
                        title={it.handoff_note}
                      >
                        Handoff: {it.handoff_note}
                      </p>
                    ) : null}
                    <p className="mt-0.5 text-[10.5px] text-muted-foreground">{linkLabel(it)}</p>
                    <p className="mt-0.5 text-[10.5px] text-muted-foreground">
                      Approval: {it.approval.decision ?? 'none'} - revision {it.approval.revision}
                    </p>
                    {approvalsFor !== it.id && (it.failed_verdicts ?? 0) > 0 && (
                      <p className="mt-0.5 text-[10.5px] text-muted-foreground">
                        Failed verdicts: {it.failed_verdicts}
                      </p>
                    )}
                    <div className="mt-1.5 flex flex-wrap items-center gap-1">
                      {it.tag !== null && (
                        <span className="inline-block rounded-full border border-border px-1.5 text-[9.5px] text-muted-foreground">
                          {it.tag.name}
                        </span>
                      )}
                      {it.blocked_by.length > 0 && (
                        <span
                          className="inline-block rounded-full border border-destructive/40 px-1.5 text-[9.5px] text-destructive"
                          title="Waiting on unsatisfied dependencies"
                        >
                          Blocked by {it.blocked_by.length}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Review approvals ${it.title}`}
                        className="h-6 px-1.5 text-[10.5px]"
                        onClick={() => setApprovalsFor(approvalsFor === it.id ? null : it.id)}
                      >
                        Approvals
                      </Button>
                      {canUpdate && (
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Link backlog ${it.title}`}
                          className="h-6 px-1.5 text-[10.5px]"
                          onClick={() => {
                            setEditing(it.id);
                            setSelectedLink(it.backlog_item_id === null ? '' : String(it.backlog_item_id));
                            setLinkError('');
                          }}
                        >
                          Link
                        </Button>
                      )}
                    </div>
                    {approvalsFor === it.id && (
                      <ApprovalPanel
                        taskId={it.id}
                        taskTitle={it.title}
                        capabilities={capabilities}
                        failedVerdicts={it.failed_verdicts ?? 0}
                        onChanged={onChanged}
                      />
                    )}
                    {editing === it.id && (
                      <div className="mt-1 flex flex-col gap-1">
                        <select
                          aria-label={`Backlog item for ${it.title}`}
                          className="h-7 rounded-md border border-border bg-background px-1.5 text-[10.5px]"
                          value={selectedLink}
                          onChange={(event) => setSelectedLink(event.target.value)}
                        >
                          <option value="">No link</option>
                          {backlog.map((candidate) => (
                            <option key={candidate.id} value={String(candidate.id)}>
                              #{candidate.number} {candidate.title}
                              {candidate.sprint !== null
                                ? ` - Sprint #${candidate.sprint.number} ${candidate.sprint.name}`
                                : ''}
                            </option>
                          ))}
                        </select>
                        <div className="flex items-center gap-1">
                          <Button
                            size="sm"
                            aria-label={`Save backlog link ${it.title}`}
                            className="h-6 px-1.5 text-[10.5px]"
                            disabled={linkBusy}
                            onClick={() => void saveLink(it)}
                          >
                            Save link
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-6 px-1.5 text-[10.5px]"
                            onClick={() => setEditing(null)}
                          >
                            Cancel
                          </Button>
                        </div>
                        {linkError !== '' && (
                          <p className="text-[10px] text-destructive">{linkError}</p>
                        )}
                      </div>
                    )}
                    </div>
                  ))
                )}
              </div>
            </section>
          );
        })}
        {statuses.length === 0 && (
          <p className="p-6 text-xs text-muted-foreground">Task vocabulary unavailable.</p>
        )}
        {statuses.length > 0 && visibleStatuses.length === 0 && (
          <p className="p-6 text-xs text-muted-foreground">Every status is filtered out.</p>
        )}
      </div>
    </div>
  );
}

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col px-1 py-1.5 [&+&]:border-t [&+&]:border-border">
      <div className="mb-1 text-[10px] tracking-[0.06em] text-muted-foreground uppercase">
        {label}
      </div>
      {children}
    </div>
  );
}

function Check({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-[11.5px] hover:bg-accent">
      <input
        type="checkbox"
        checked={checked}
        onChange={onChange}
        className="size-3.5 accent-blue-600"
      />
      {label}
    </label>
  );
}
