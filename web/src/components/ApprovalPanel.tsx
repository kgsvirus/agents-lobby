'use client';

// Revision-bound approval panel for one task. Visibility is capability and
// caller-kind driven; the server remains the authority on every action.
import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../lib/api';
import {
  consumeAuthorization,
  createAuthorization,
  fetchApprovals,
  recordDecision,
  revokeAuthorization,
  type ApprovalView,
} from '../lib/approvals';
import { Button } from './ui/button';
import { Input } from './ui/input';

const failureText = (err: unknown, fallback: string): string =>
  err instanceof ApiError ? err.message : fallback;

export function ApprovalPanel({
  taskId,
  taskTitle,
  capabilities,
  failedVerdicts = 0,
  onChanged,
}: {
  taskId: number;
  taskTitle: string;
  capabilities: string[];
  failedVerdicts?: number;
  onChanged?: () => void;
}) {
  const [view, setView] = useState<ApprovalView | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [boss, setBoss] = useState('boss');
  const [reason, setReason] = useState('');
  const [ttl, setTtl] = useState('1');

  const canApprove = capabilities.includes('approve');

  const refresh = useCallback(async () => {
    setView(await fetchApprovals(taskId));
  }, [taskId]);

  useEffect(() => {
    let live = true;
    fetchApprovals(taskId)
      .then((next) => {
        if (live) setView(next);
      })
      .catch((err: unknown) => {
        if (live) setError(failureText(err, 'Could not load the approvals'));
      });
    return () => {
      live = false;
    };
  }, [taskId]);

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

  const callerKind = view?.caller_kind ?? 'agent';
  const pair = view?.latest_for_pair ?? null;
  const decisionText =
    pair === null ? 'No decision' : pair.decision === 'bypass' ? `Bypass (${pair.bypass_kind})` : pair.decision;

  return (
    <section aria-label={`Approvals for ${taskTitle}`} className="mt-1 flex flex-col gap-1 border-t border-border pt-1">
      <p className="text-[10.5px] text-muted-foreground">
        Approval: {decisionText} - revision {view?.revision ?? '-'} - {view?.implementation_ref_norm || 'no ref'}
      </p>
      {failedVerdicts > 0 && (
        <p className="text-[10.5px] text-muted-foreground">Failed verdicts: {failedVerdicts}</p>
      )}
      {error !== '' && <p className="text-[10.5px] text-destructive">{error}</p>}

      {canApprove && (
        <div className="flex flex-wrap items-center gap-1">
          <Button
            size="sm"
            className="h-6 px-1.5 text-[10.5px]"
            aria-label={`Approve ${taskTitle}`}
            disabled={busy}
            onClick={() => void run(() => recordDecision(taskId, 'approved'), 'Could not approve')}
          >
            Approve
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-1.5 text-[10.5px]"
            aria-label={`Reject ${taskTitle}`}
            disabled={busy}
            onClick={() => void run(() => recordDecision(taskId, 'rejected'), 'Could not reject')}
          >
            Reject
          </Button>
        </div>
      )}

      {callerKind === 'human' && (
        <div className="flex flex-wrap items-center gap-1">
          <Input
            aria-label="Authorized boss"
            className="h-6"
            value={boss}
            onChange={(event) => setBoss(event.target.value)}
          />
          <Input
            aria-label="Bypass reason"
            className="h-6"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Reason"
          />
          <Input
            aria-label="TTL hours"
            className="h-6 w-16"
            type="number"
            min={1}
            max={168}
            value={ttl}
            onChange={(event) => setTtl(event.target.value)}
          />
          <Button
            size="sm"
            className="h-6 px-1.5 text-[10.5px]"
            aria-label="Create bypass authorization"
            disabled={busy || reason.trim() === ''}
            onClick={() =>
              void run(
                () =>
                  createAuthorization(taskId, {
                    authorized_boss: boss,
                    reason,
                    ttl_hours: Number(ttl),
                  }),
                'Could not create the authorisation',
              )
            }
          >
            Authorize
          </Button>
        </div>
      )}

      {(view?.authorizations ?? []).length > 0 && (
        <ul aria-label={`Authorizations for ${taskTitle}`} className="flex flex-col gap-0.5">
          {(view?.authorizations ?? []).map((auth) => (
            <li key={auth.id} className="flex flex-wrap items-center gap-1 text-[10.5px] text-muted-foreground">
              <span>
                #{auth.id} {auth.authorized_boss} - {auth.state} - expires {auth.expires_at}
              </span>
              {callerKind === 'human' && (auth.state === 'live' || auth.state === 'expired') && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-5 px-1 text-[10px]"
                  aria-label={`Revoke authorization ${auth.id}`}
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () => revokeAuthorization(taskId, auth.id),
                      'Could not revoke the authorisation',
                    )
                  }
                >
                  Revoke
                </Button>
              )}
              {callerKind === 'boss' && auth.state === 'live' && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-5 px-1 text-[10px]"
                  aria-label={`Consume authorization ${auth.id}`}
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () => consumeAuthorization(taskId, auth.id),
                      'Could not consume the authorisation',
                    )
                  }
                >
                  Consume
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
