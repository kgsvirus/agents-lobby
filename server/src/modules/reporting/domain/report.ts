// Reporting domain - the read-only project Scrum report payload. All counts
// are of backlog items unless a field says otherwise; outcomes come only from
// CLOSED sprint membership rows.

export interface BacklogReport {
  total: number;
  open: number;
  ready: number;
  done: number;
  dropped: number;
  linked_to_tasks: number;
  with_incomplete_linked_tasks: number;
  scheduled_now: number;
  carried_ever: number;
}

export interface ActiveSprintReport {
  id: number;
  number: number;
  name: string;
  goal: string | null;
  start_date: string | null;
  end_date: string | null;
  started_at: string | null;
  open_items: number;
  linked_tasks: number;
  linked_tasks_done: number;
}

export interface SprintReport {
  id: number;
  number: number;
  name: string;
  goal: string | null;
  status: string;
  start_date: string | null;
  end_date: string | null;
  started_at: string | null;
  ended_at: string | null;
  planned_dates: { start_date: string | null; end_date: string | null };
  actual_timestamps: { started_at: string | null; ended_at: string | null };
  outcomes: { completed: number; carried: number; dropped: number };
  open_memberships: number;
  carryover_to: { id: number; number: number } | null;
  review: { present: boolean; review_date: string; participants: string[] } | null;
  retrospective: { present: boolean } | null;
}

export interface ReviewHistoryEntry {
  sprint_id: number;
  number: number;
  name: string;
  review: {
    id: number;
    outcome: string;
    completed_summary: string;
    incomplete_summary: string;
    stakeholder_feedback: string | null;
    review_date: string;
    participants: string[];
    author: string;
    created_at: string;
  } | null;
  retrospective: {
    id: number;
    went_well: string;
    did_not_go_well: string;
    author: string;
    created_at: string;
  } | null;
  actions: Array<{
    id: number;
    text: string;
    owner: string;
    status: string;
    backlog_item_id: number | null;
    backlog_item: { number: number; title: string } | null;
    created_by: string;
    created_at: string;
    updated_at: string;
  }>;
}

export interface ApprovalAuditEntry {
  id: number;
  task_id: number;
  task_title: string;
  revision: number;
  decision: string;
  bypass_kind: string | null;
  actor: string;
  actor_kind: string;
  ts: string;
  bypass_authorization_id: number | null;
  human_authorizer: string | null;
  boss_actor: string | null;
  /** True when this decision is the latest for the task's CURRENT pair (not
   *  "was this decision replaced"). `superseded_by` names that latest decision
   *  when this row is not it; null when this row is current or the task has no
   *  decision for its current pair. */
  settled: boolean;
  superseded_by: number | null;
}

export interface AuthorizationAuditEntry {
  id: number;
  task_id: number;
  revision: number;
  authorized_by: string;
  authorized_boss: string;
  reason: string;
  authorized_at: string;
  expires_at: string;
  terminal_kind: string | null;
  terminal_at: string | null;
  consumed_approval_id: number | null;
  expired_now: boolean;
}

export interface ActivityEntry {
  ts: string;
  kind: string;
  actor: string | null;
  actor_kind: string | null;
  target: { type: string; id: number; label: string };
  project: string;
}

export interface ScrumsReport {
  project: string;
  backlog: BacklogReport;
  active_sprint: ActiveSprintReport | null;
  sprints: SprintReport[];
  review_history: ReviewHistoryEntry[];
  approvals: ApprovalAuditEntry[];
  authorizations: AuthorizationAuditEntry[];
  activity: ActivityEntry[];
  gaps: string[];
}

export const REPORT_GAPS: readonly string[] = [
  'Backlog ready, drop and reopen transitions store no actor (only dropped_at for drop).',
  'Backlog reordering is not recorded.',
  'Backlog item edits after creation are not recorded.',
  'Sprint start, completion and cancellation store timestamps but no actor.',
  'Retrospective action updates store updated_at but no updater.',
  'Bypass supersession stores no actor.',
  'Task dependency events are stored but are not part of this activity feed.',
];
