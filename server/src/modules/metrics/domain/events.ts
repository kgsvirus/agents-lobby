// Metrics domain - recent-event text formatting (modules/metrics/domain/
// events.ts). The templates reproduce the mockup wording exactly (spec 6.4).
export type TaskEventType =
  | 'task.created'
  | 'task.moved'
  | 'task.commented'
  | 'task.deleted'
  | 'task.blocker.raised'
  | 'task.blocker.resolved'
  | 'task.blocker.escalated';

/** The payload fields the feed templates use (from shared/schemas/events.ts). */
export interface TaskEventInput {
  actor: string;
  project?: string;
  /** `task.moved` target status or `task.blocker.escalated` target. */
  to?: string;
  severity?: string;
}

/** Human-readable text for one task/blocker event, or null for event types
 *  the feed does not carry (the caller filters to the seven types). */
export function taskEventText(type: string, payload: TaskEventInput, title: string): string | null {
  const who = payload.actor;
  switch (type) {
    case 'task.created':
      return `${who} created "${title}" in ${payload.project}`;
    case 'task.moved':
      return `${who} moved "${title}" to ${payload.to}`;
    case 'task.commented':
      return `${who} commented on "${title}"`;
    case 'task.deleted':
      return `${who} deleted "${title}"`;
    case 'task.blocker.raised':
      return `${who} raised a blocker on "${title}" (${payload.severity})`;
    case 'task.blocker.resolved':
      return `${who} resolved a blocker on "${title}"`;
    case 'task.blocker.escalated':
      return `${payload.project} blocker on "${title}" escalated to ${payload.to === 'project-head' ? 'project head' : payload.to}`;
    default:
      return null;
  }
}

/** `<actor> approved "<title>" rev <revision>` wording for the two feed
 *  decisions (bypass stays out of the feed). */
export function approvalText(decision: 'approved' | 'rejected', actor: string, title: string, revision: number): string {
  return `${actor} ${decision} "${title}" rev ${revision}`;
}

/** `<sender> -> <receiver or 'all'>: <body>` with the body whitespace
 *  collapsed and cut to 100 characters (plus `...` when cut). */
export function messagePreview(sender: string, receiver: string | null, body: string): string {
  const collapsed = body.replace(/\s+/g, ' ').trim();
  const cut = collapsed.length > 100 ? `${collapsed.slice(0, 100)}...` : collapsed;
  return `${sender} -> ${receiver ?? 'all'}: ${cut}`;
}
