// ACM (Agent Coordination Management) domain types and vocabularies.
//
// The task remains the single source of assignment/status truth (`tasks`);
// these rows are the coordination artifacts around it: delivery attempts,
// handoff requests, blockers and their escalations.
export const DELIVERY_STATES = ['accepted', 'failed', 'acked', 'processed', 'completed'] as const;
export type DeliveryState = (typeof DELIVERY_STATES)[number];

export const HANDOFF_STATES = ['pending', 'accepted', 'declined', 'cancelled'] as const;
export type HandoffState = (typeof HANDOFF_STATES)[number];

export const BLOCKER_SEVERITIES = ['low', 'medium', 'high'] as const;
export type BlockerSeverity = (typeof BLOCKER_SEVERITIES)[number];

export const BLOCKER_STATUSES = ['open', 'resolved'] as const;
export type BlockerStatus = (typeof BLOCKER_STATUSES)[number];

export const ESCALATION_TARGETS = ['project-head', 'boss'] as const;
export type EscalationTarget = (typeof ESCALATION_TARGETS)[number];

export interface TaskDeliveryRow {
  id: number;
  taskId: number;
  project: string;
  toAgent: string;
  session: string | null;
  state: DeliveryState;
  error: string | null;
  latencyMs: number | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  ackedAt: string | null;
  processedAt: string | null;
}

export interface NewTaskDelivery {
  taskId: number;
  project: string;
  toAgent: string;
  session: string | null;
  state: 'accepted' | 'failed';
  error: string | null;
  latencyMs: number;
  createdBy: string;
}

export interface TaskHandoffRow {
  id: number;
  taskId: number;
  project: string;
  fromAgent: string;
  toAgent: string;
  note: string;
  state: HandoffState;
  createdBy: string;
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
}

export interface NewTaskHandoff {
  taskId: number;
  project: string;
  fromAgent: string;
  toAgent: string;
  note: string;
  createdBy: string;
}

export interface TaskBlockerRow {
  id: number;
  taskId: number;
  project: string;
  reason: string;
  severity: BlockerSeverity;
  responsible: string | null;
  raisedBy: string;
  raisedByKind: string;
  status: BlockerStatus;
  resolution: string | null;
  createdAt: string;
  resolvedAt: string | null;
  escalatedTo: string | null;
  escalatedAt: string | null;
}

export interface NewTaskBlocker {
  taskId: number;
  project: string;
  reason: string;
  severity: BlockerSeverity;
  responsible: string | null;
  raisedBy: string;
  raisedByKind: string;
}

/** One escalation row written for a blocker (subject_kind = 'blocker'). */
export interface BlockerEscalationRow {
  id: number;
  subjectKind: string;
  subjectId: number;
  reason: string;
  tier: number;
  raisedBy: string;
  raisedAt: string;
  resolvedAt: string | null;
  details: string | null;
}

/** A merged history entry (tool-facing shape). */
export interface HistoryEntry {
  type: 'task_event' | 'delivery' | 'handoff' | 'blocker' | 'escalation';
  at: string;
  actor: string;
  taskId: number | null;
  summary: string;
}

export interface ProjectTaskEventRow {
  id: number;
  taskId: number;
  actor: string;
  kind: string;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  body: string | null;
  ts: string;
}
