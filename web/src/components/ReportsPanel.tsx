'use client';

// Project Scrum report view. Read-only: overview counts, the active sprint,
// sprint history, review/retro history, approval/authorization audit and the
// bounded activity feed. Absent data is labelled "not recorded", never zero.
import { useEffect, useState } from 'react';
import { ApiError } from '../lib/api';
import { fetchScrumsReport, type ScrumsReport } from '../lib/reporting';

const failureText = (err: unknown, fallback: string): string =>
  err instanceof ApiError ? err.message : fallback;

export function ReportsPanel({
  project,
  capabilities,
  reloadKey = 0,
}: {
  project: string;
  capabilities: string[];
  reloadKey?: number;
}) {
  const canRead = capabilities.includes('read');
  const [report, setReport] = useState<ScrumsReport | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!canRead) return;
    let live = true;
    fetchScrumsReport(project)
      .then((next) => {
        if (live) {
          setReport(next);
          setError('');
        }
      })
      .catch((err: unknown) => {
        if (live) setError(failureText(err, 'Could not load the report'));
      });
    return () => {
      live = false;
    };
  }, [project, canRead, reloadKey]);

  if (!canRead) {
    return (
      <section aria-label="Reports" className="rounded-lg border border-border bg-card p-3">
        <p className="text-sm text-muted-foreground">No report access for this caller.</p>
      </section>
    );
  }

  if (error !== '') {
    return (
      <section aria-label="Reports" className="rounded-lg border border-border bg-card p-3">
        <h2 className="text-sm font-semibold text-foreground">Reports</h2>
        <p className="mt-1 text-sm text-destructive">{error}</p>
      </section>
    );
  }

  if (report === null) {
    return (
      <section aria-label="Reports" className="rounded-lg border border-border bg-card p-3">
        <p className="text-sm text-muted-foreground">Loading report...</p>
      </section>
    );
  }

  const backlog = report.backlog;
  return (
    <section aria-label="Reports" className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3">
      <h2 className="text-sm font-semibold text-foreground">Reports</h2>

      <section aria-label="Overview" className="rounded-md border border-border bg-background p-2">
        <h3 className="text-xs font-semibold tracking-[0.04em] uppercase">Backlog</h3>
        <p className="mt-1 text-sm">
          {backlog.total} items · {backlog.open} open · {backlog.ready} ready · {backlog.done} done ·{' '}
          {backlog.dropped} dropped
        </p>
        <p className="text-xs text-muted-foreground">
          {backlog.linked_to_tasks} linked to tasks · {backlog.with_incomplete_linked_tasks} with incomplete
          linked tasks · {backlog.scheduled_now} scheduled now · {backlog.carried_ever} carried ever
        </p>
      </section>

      <section aria-label="Active sprint" className="rounded-md border border-border bg-background p-2">
        <h3 className="text-xs font-semibold tracking-[0.04em] uppercase">Active sprint</h3>
        {report.active_sprint === null ? (
          <p className="mt-1 text-sm text-muted-foreground">No active sprint.</p>
        ) : (
          <p className="mt-1 text-sm">
            #{report.active_sprint.number} {report.active_sprint.name} · {report.active_sprint.open_items}{' '}
            open items · {report.active_sprint.linked_tasks_done}/{report.active_sprint.linked_tasks}{' '}
            linked tasks Done
          </p>
        )}
      </section>

      <section aria-label="Sprint history" className="rounded-md border border-border bg-background p-2">
        <h3 className="text-xs font-semibold tracking-[0.04em] uppercase">Sprint history</h3>
        {report.sprints.length === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">No sprints yet.</p>
        ) : (
          <ul className="mt-1 flex flex-col gap-1 text-sm">
            {report.sprints.map((sprint) => (
              <li key={sprint.id}>
                #{sprint.number} {sprint.name} · {sprint.status} · {sprint.outcomes.completed} completed ·{' '}
                {sprint.outcomes.carried} carried · {sprint.outcomes.dropped} dropped
                {sprint.carryover_to !== null
                  ? ` · carried over to #${sprint.carryover_to.number}`
                  : ''}
                {sprint.status === 'completed' || sprint.status === 'cancelled'
                  ? sprint.review === null
                    ? ' · review not recorded'
                    : ` · review ${sprint.review.review_date}`
                  : ''}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section
        aria-label="Review and retrospective history"
        className="rounded-md border border-border bg-background p-2"
      >
        <h3 className="text-xs font-semibold tracking-[0.04em] uppercase">Review and retrospective</h3>
        {report.review_history.length === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">No history.</p>
        ) : (
          <ul className="mt-1 flex flex-col gap-2 text-sm">
            {report.review_history.map((entry) => (
              <li key={entry.sprint_id}>
                <p className="font-medium">
                  #{entry.number} {entry.name}
                </p>
                {entry.review === null ? (
                  <p className="text-xs text-muted-foreground">Review not recorded.</p>
                ) : (
                  <p className="text-xs">
                    Review: {entry.review.outcome} · {entry.review.completed_summary} /{' '}
                    {entry.review.incomplete_summary} · participants {entry.review.participants.join(', ')}
                  </p>
                )}
                {entry.retrospective === null ? (
                  <p className="text-xs text-muted-foreground">Retrospective not recorded.</p>
                ) : (
                  <p className="text-xs">
                    Retro: {entry.retrospective.went_well} / {entry.retrospective.did_not_go_well}
                  </p>
                )}
                {entry.actions.length > 0 && (
                  <ul className="mt-1 flex flex-col gap-0.5 text-xs">
                    {entry.actions.map((action) => (
                      <li key={action.id}>
                        {action.text} · {action.owner} · {action.status}
                        {action.backlog_item !== null
                          ? ` · backlog #${action.backlog_item.number} ${action.backlog_item.title}`
                          : ''}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Approval audit" className="rounded-md border border-border bg-background p-2">
        <h3 className="text-xs font-semibold tracking-[0.04em] uppercase">Approval audit</h3>
        {report.approvals.length === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">No approval or bypass records.</p>
        ) : (
          <ul className="mt-1 flex flex-col gap-1 text-sm">
            {report.approvals.map((entry) => (
              <li key={entry.id}>
                #{entry.task_id} {entry.task_title} · r{entry.revision} · {entry.decision}
                {entry.bypass_kind !== null ? ` (${entry.bypass_kind})` : ''} · {entry.actor} (
                {entry.actor_kind}) · {entry.ts}
                {entry.settled
                  ? ' · current'
                  : entry.superseded_by !== null
                    ? ` · superseded by ${entry.superseded_by}`
                    : ' · not current'}
                {entry.decision === 'bypass'
                  ? ` · human ${entry.human_authorizer ?? 'not recorded'} · boss ${entry.boss_actor ?? 'not recorded'}`
                  : ''}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Authorization audit" className="rounded-md border border-border bg-background p-2">
        <h3 className="text-xs font-semibold tracking-[0.04em] uppercase">Bypass authorizations</h3>
        {report.authorizations.length === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">No bypass authorizations.</p>
        ) : (
          <ul className="mt-1 flex flex-col gap-1 text-sm">
            {report.authorizations.map((entry) => (
              <li key={entry.id}>
                #{entry.id} task #{entry.task_id} · r{entry.revision} · {entry.authorized_by} authorized{' '}
                {entry.authorized_boss} · {entry.terminal_kind ?? (entry.expired_now ? 'expired' : 'live')} ·
                expires {entry.expires_at}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Activity" className="rounded-md border border-border bg-background p-2">
        <h3 className="text-xs font-semibold tracking-[0.04em] uppercase">Activity</h3>
        {report.activity.length === 0 ? (
          <p className="mt-1 text-sm text-muted-foreground">No recorded activity.</p>
        ) : (
          <ul className="mt-1 flex flex-col gap-0.5 text-xs">
            {report.activity.map((entry, index) => (
              <li key={`${entry.ts}-${entry.kind}-${index}`}>
                {entry.ts} · {entry.kind} · {entry.actor ?? 'actor not recorded'} · {entry.target.label}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Not recorded" className="rounded-md border border-dashed border-border p-2">
        <h3 className="text-xs font-semibold tracking-[0.04em] uppercase">Not recorded</h3>
        <ul className="mt-1 list-disc pl-4 text-xs text-muted-foreground">
          {report.gaps.map((gap) => (
            <li key={gap}>{gap}</li>
          ))}
        </ul>
      </section>
    </section>
  );
}
