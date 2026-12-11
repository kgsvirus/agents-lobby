'use client';

// Review and retrospective sections for a terminal sprint. Records are
// immutable once written; actions stay mutable and may become a backlog item
// exactly once.
import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../lib/api';
import {
  createRetro,
  createRetroAction,
  createReview,
  fetchRetro,
  fetchReview,
  linkRetroAction,
  updateRetroAction,
  RETRO_ACTION_STATUSES,
  type RetroAction,
  type SprintRetro,
  type SprintReview,
} from '../lib/sprints';
import { Button } from './ui/button';
import { Input } from './ui/input';

const failureText = (err: unknown, fallback: string): string =>
  err instanceof ApiError ? err.message : fallback;

export function SprintReviewPanel({
  sprintId,
  capabilities,
  onChanged,
}: {
  sprintId: number;
  capabilities: string[];
  onChanged?: () => void;
}) {
  const canPlan = capabilities.includes('plan');
  const [review, setReview] = useState<SprintReview | null>(null);
  const [retro, setRetro] = useState<SprintRetro | null>(null);
  const [actions, setActions] = useState<RetroAction[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [outcome, setOutcome] = useState('');
  const [completed, setCompleted] = useState('');
  const [incomplete, setIncomplete] = useState('');
  const [feedback, setFeedback] = useState('');
  const [reviewDate, setReviewDate] = useState('');
  const [participants, setParticipants] = useState('');

  const [wentWell, setWentWell] = useState('');
  const [didNotGoWell, setDidNotGoWell] = useState('');

  const [actionText, setActionText] = useState('');
  const [actionOwner, setActionOwner] = useState('');

  const refresh = useCallback(async () => {
    const [nextReview, nextRetro] = await Promise.all([fetchReview(sprintId), fetchRetro(sprintId)]);
    setReview(nextReview);
    setRetro(nextRetro.retro);
    setActions(nextRetro.actions);
  }, [sprintId]);

  useEffect(() => {
    let live = true;
    refresh()
      .then(() => {
        if (live) setError('');
      })
      .catch((err: unknown) => {
        if (live) setError(failureText(err, 'Could not load the review'));
      });
    return () => {
      live = false;
    };
  }, [refresh]);

  const run = async (action: () => Promise<unknown>, fallback: string): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      await action();
      await refresh();
      onChanged?.();
    } catch (err) {
      setError(failureText(err, fallback));
    } finally {
      setBusy(false);
    }
  };

  const submitReview = () => {
    if (busy) return;
    void run(
      () =>
        createReview(sprintId, {
          outcome,
          completed_summary: completed,
          incomplete_summary: incomplete,
          stakeholder_feedback: feedback.trim() === '' ? null : feedback,
          review_date: reviewDate,
          participants: participants
            .split(',')
            .map((name) => name.trim())
            .filter((name) => name !== ''),
        }),
      'Could not save the review',
    );
  };

  const submitRetro = () => {
    if (busy) return;
    void run(
      () => createRetro(sprintId, { went_well: wentWell, did_not_go_well: didNotGoWell }),
      'Could not save the retrospective',
    );
  };

  const addAction = () => {
    if (busy || actionText.trim() === '' || actionOwner.trim() === '') return;
    void run(async () => {
      await createRetroAction(sprintId, { text: actionText, owner: actionOwner });
      setActionText('');
      setActionOwner('');
    }, 'Could not add the action');
  };

  return (
    <section aria-label="Sprint review" className="mt-2 border-t border-border pt-2">
      <h4 className="text-[11px] font-semibold tracking-[0.04em] uppercase">Review</h4>
      {error !== '' && <p className="text-[10.5px] text-destructive">{error}</p>}
      {review !== null ? (
        <div className="mt-1 flex flex-col gap-0.5 text-[10.5px]">
          <p>Outcome: {review.outcome}</p>
          <p>Completed: {review.completed_summary}</p>
          <p>Incomplete: {review.incomplete_summary}</p>
          {review.stakeholder_feedback !== null && <p>Feedback: {review.stakeholder_feedback}</p>}
          <p>Date: {review.review_date}</p>
          <p>Participants: {review.participants.join(', ')}</p>
          <p>Author: {review.author}</p>
        </div>
      ) : canPlan ? (
        <form
          aria-label="New sprint review"
          className="mt-1 flex flex-wrap items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            submitReview();
          }}
        >
          <Input aria-label="Review outcome" className="h-6" value={outcome} onChange={(e) => setOutcome(e.target.value)} placeholder="Outcome" />
          <Input aria-label="Completed summary" className="h-6" value={completed} onChange={(e) => setCompleted(e.target.value)} placeholder="Completed" />
          <Input aria-label="Incomplete summary" className="h-6" value={incomplete} onChange={(e) => setIncomplete(e.target.value)} placeholder="Incomplete" />
          <Input aria-label="Stakeholder feedback" className="h-6" value={feedback} onChange={(e) => setFeedback(e.target.value)} placeholder="Feedback" />
          <Input aria-label="Review date" className="h-6" type="date" value={reviewDate} onChange={(e) => setReviewDate(e.target.value)} />
          <Input aria-label="Participants (comma separated)" className="h-6" value={participants} onChange={(e) => setParticipants(e.target.value)} placeholder="human, qa" />
          <Button type="submit" size="sm" className="h-6 px-1.5 text-[10.5px]" disabled={busy}>
            Create review
          </Button>
        </form>
      ) : (
        <p className="text-[10.5px] text-muted-foreground">No review recorded.</p>
      )}

      <h4 className="mt-2 text-[11px] font-semibold tracking-[0.04em] uppercase">Retrospective</h4>
      {retro !== null ? (
        <div className="mt-1 flex flex-col gap-0.5 text-[10.5px]">
          <p>Went well: {retro.went_well}</p>
          <p>Did not go well: {retro.did_not_go_well}</p>
          <p>Author: {retro.author}</p>
        </div>
      ) : canPlan ? (
        <form
          aria-label="New sprint retrospective"
          className="mt-1 flex flex-wrap items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            submitRetro();
          }}
        >
          <Input aria-label="Went well" className="h-6" value={wentWell} onChange={(e) => setWentWell(e.target.value)} placeholder="Went well" />
          <Input aria-label="Did not go well" className="h-6" value={didNotGoWell} onChange={(e) => setDidNotGoWell(e.target.value)} placeholder="Did not go well" />
          <Button type="submit" size="sm" className="h-6 px-1.5 text-[10.5px]" disabled={busy}>
            Create retrospective
          </Button>
        </form>
      ) : (
        <p className="text-[10.5px] text-muted-foreground">No retrospective recorded.</p>
      )}

      <h4 className="mt-2 text-[11px] font-semibold tracking-[0.04em] uppercase">Actions</h4>
      <ul aria-label="Retrospective actions" className="mt-1 flex flex-col gap-1">
        {actions.map((action) => (
          <li key={action.id} className="flex flex-wrap items-center gap-1 text-[10.5px]">
            <span className="min-w-0 flex-1 truncate">
              {action.text} · {action.owner}
              {action.backlog_item_id !== null ? ` · backlog #${action.backlog_item_id}` : ''}
            </span>
            {canPlan ? (
              <select
                aria-label={`Action status ${action.text}`}
                className="h-6 rounded-md border border-border bg-background px-1 text-[10px]"
                value={action.status}
                disabled={busy}
                onChange={(event) =>
                  void run(
                    () => updateRetroAction(sprintId, action.id, event.target.value),
                    'Could not update the action',
                  )
                }
              >
                {RETRO_ACTION_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </select>
            ) : (
              <span className="text-muted-foreground">{action.status}</span>
            )}
            {canPlan && action.backlog_item_id === null && (
              <Button
                size="sm"
                variant="ghost"
                className="h-5 px-1 text-[10px]"
                aria-label={`Create backlog item from ${action.text}`}
                disabled={busy}
                onClick={() =>
                  void run(
                    () => linkRetroAction(sprintId, action.id),
                    'Could not create the backlog item',
                  )
                }
              >
                To backlog
              </Button>
            )}
          </li>
        ))}
        {actions.length === 0 && <li className="text-[10.5px] text-muted-foreground">No actions yet.</li>}
      </ul>
      {canPlan && (
        <form
          aria-label="New retro action"
          className="mt-1 flex flex-wrap items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            addAction();
          }}
        >
          <Input aria-label="Action text" className="h-6" value={actionText} onChange={(e) => setActionText(e.target.value)} placeholder="Action" />
          <Input aria-label="Action owner" className="h-6" value={actionOwner} onChange={(e) => setActionOwner(e.target.value)} placeholder="Owner" />
          <Button type="submit" size="sm" className="h-6 px-1.5 text-[10.5px]" disabled={busy || actionText.trim() === '' || actionOwner.trim() === ''}>
            Add action
          </Button>
        </form>
      )}
    </section>
  );
}
