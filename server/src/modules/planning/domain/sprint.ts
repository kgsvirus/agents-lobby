// Planning domain - the sprint vocabulary and row shapes
// (modules/planning/domain). A sprint's number is per project and permanent;
// the lifecycle is planned -> active -> completed|cancelled and terminal rows
// are immutable. A membership is open until a removal block closes it.
export const SPRINT_STATUSES = ['planned', 'active', 'completed', 'cancelled'] as const;
export type SprintStatus = (typeof SPRINT_STATUSES)[number];

/** List filter over a sprint's outcomes: clean = 0 carried. */
export const SPRINT_OUTCOME_FILTERS = ['clean', 'carried', 'dropped'] as const;
export type SprintOutcomeFilter = (typeof SPRINT_OUTCOME_FILTERS)[number];

export const TERMINAL_SPRINT_STATUSES: readonly SprintStatus[] = ['completed', 'cancelled'];

export const REMOVAL_REASONS = ['unscheduled', 'sprint_ended'] as const;
export type RemovalReason = (typeof REMOVAL_REASONS)[number];

export const OUTCOMES = ['completed', 'carried', 'dropped'] as const;
export type Outcome = (typeof OUTCOMES)[number];

export interface SprintRecord {
  id: number;
  projectId: number;
  project: string;
  number: number;
  name: string;
  goal: string | null;
  startDate: string | null;
  endDate: string | null;
  status: SprintStatus;
  startedAt: string | null;
  endedAt: string | null;
  carryoverToSprintId: number | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** The list/history row: the sprint plus its membership tallies. */
export interface SprintSummary extends SprintRecord {
  itemCount: number;
  outcomes: Record<Outcome, number>;
}

/** Sprint list options. Absent sort keeps number ASC and the whole list. */
export interface SprintListFilter {
  project: string;
  status?: SprintStatus;
  outcome?: SprintOutcomeFilter;
  /** Case-insensitive substring over the sprint name and goal. */
  search?: string;
  sort?: 'newest' | 'oldest';
  limit?: number;
  /** The created_at half of the (created_at, id) cursor; paired with afterId. */
  afterCreatedAt?: string;
  afterId?: number;
}

/** A membership joined with the backlog item it schedules. */
export interface SprintItemRecord {
  id: number;
  sprintId: number;
  backlogItemId: number;
  number: number;
  title: string;
  status: string;
  outcome: Outcome | null;
  addedAt: string;
  addedBy: string;
  removedAt: string | null;
  removedBy: string | null;
  removedReason: RemovalReason | null;
  outcomeAt: string | null;
  /** Tasks linked to the scheduled backlog item and how many are Done. */
  linkedTaskCount: number;
  linkedTaskDoneCount: number;
}

export interface SprintDetail extends SprintRecord {
  itemCount: number;
  outcomes: Record<Outcome, number>;
  items: SprintItemRecord[];
}

export interface SprintFilter {
  project: string;
}

export function isTerminal(status: SprintStatus): boolean {
  return TERMINAL_SPRINT_STATUSES.includes(status);
}
