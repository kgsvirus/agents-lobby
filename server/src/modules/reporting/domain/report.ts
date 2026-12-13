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

/**
 * Task-level operational state for one project. Counts are of TASKS; statuses
 * are the board's six lanes. `blocked` is derived from task_dependencies whose
 * parent has not reached the gate status - the same predicate the move gate
 * uses, evaluated for every non-Done task rather than only at move time. A pending
 */
export interface OperationsReport {
  tasks: { total: number; by_status: Record<string, number>; unassigned: number };
  blocked: Array<{
    id: number;
    title: string;
    status: string;
    assignee: string | null;
    blocked_by: Array<{ id: number; status: string; gate_status: string }>;
  }>;
  /** Tasks waiting at For approval, with the pair a reviewer must decide. */
  review_queue: Array<{
    id: number;
    title: string;
    assignee: string | null;
    revision: number;
    implementation_ref: string | null;
    updated_at: string;
  }>;
  /** Not-Done tasks whose last update is at least `stale_after_days` old. */
  stale: Array<{
    id: number;
    title: string;
    status: string;
    assignee: string | null;
    updated_at: string;
    age_days: number;
  }>;
  stale_after_days: number;
}

/**
 * One family of measured intervals, in milliseconds. `sample` is how many
 * COMPLETE intervals were found; incomplete records never contribute. Below
 * `min_sample` a reader must not present the statistics as representative, so
 * `sufficient` is false and a UI shows the sample size instead of an average.
 * A missing value is null, never 0 - a zero sample and a zero duration differ.
 */
export interface DurationMetric {
  sample: number;
  sufficient: boolean;
  median_ms: number | null;
  mean_ms: number | null;
  min_ms: number | null;
  max_ms: number | null;
}

/** Sprint commitment versus recorded outcomes, across terminal sprints only. */
export interface CommitmentMetric {
  sprints: number;
  sufficient: boolean;
  committed: number;
  completed: number;
  carried: number;
  dropped: number;
  /** completed / committed, or null when nothing was committed. */
  completion_rate: number | null;
}

/**
 * Historical metrics derived from stored rows only. `definitions` states the
 * exact start and end event of every interval so a reader cannot mistake one
 * for another; `exclusions` lists what the data cannot support.
 */
export interface MetricsReport {
  min_sample: number;
  cycle_time: DurationMetric;
  lead_time: DurationMetric;
  review_turnaround: DurationMetric;
  blocker_duration: DurationMetric;
  delivery_to_ack: DurationMetric;
  delivery_to_processed: DurationMetric;
  handoff_turnaround: DurationMetric;
  commitment: CommitmentMetric;
  definitions: Record<string, string>;
  exclusions: string[];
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
  operations: OperationsReport;
  metrics: MetricsReport;
  gaps: string[];
}

/**
 * Portfolio view: a compact per-project summary. It is built from the same
 * project report, so every number traces to the same authoritative rows; it is
 * not a second source of truth. `last_activity` is the newest recorded
 * activity timestamp for the project (null when nothing is recorded).
 */
export interface PortfolioReport {
  generated_at: string;
  projects: Array<{
    project: string;
    backlog: BacklogReport;
    active_sprint: { number: number; name: string } | null;
    tasks: OperationsReport['tasks'];
    blocked: number;
    review_queue: number;
    approvals: number;
    last_activity: string | null;
  }>;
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
  'Operations "stale" is derived from tasks.updated_at: it means the row has not been written, not that nobody is working on it (a comment does not bump it).',
  'Agent availability lives in the coordination panel (live OpenCode sessions); this report shows workload as assigned tasks, never presence.',
  'Operations "blocked" is evaluated for every non-Done task, not only at move time; a completed task is never listed.',
];
