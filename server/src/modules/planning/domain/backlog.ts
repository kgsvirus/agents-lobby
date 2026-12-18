// Planning domain - the backlog item vocabulary and row shape
// (modules/planning/domain). Numbers are per project and permanent; position is
// the mutable order; status changes only through the dedicated routes.
export const ITEM_TYPES = ['feature', 'bug', 'chore', 'research', 'deploy'] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

export const ITEM_STATUSES = ['open', 'ready', 'done', 'dropped'] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

/** List status filters: every ItemStatus plus 'active' (open + ready). */
export const ITEM_STATUS_FILTERS = [...ITEM_STATUSES, 'active'] as const;
export type ItemStatusFilter = (typeof ITEM_STATUS_FILTERS)[number];

export interface LinkedSprintContext {
  id: number;
  number: number;
  name: string;
  status: string;
}

export interface BacklogItemRecord {
  id: number;
  projectId: number;
  project: string;
  number: number;
  position: number;
  title: string;
  description: string | null;
  acceptanceCriteria: string | null;
  type: ItemType;
  estimate: number | null;
  status: ItemStatus;
  doneOverrideActor: string | null;
  doneOverrideReason: string | null;
  doneOverrideAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  droppedAt: string | null;
  /** Why the item was dropped; null when dropped without a reason (0019). */
  droppedReason: string | null;
  /** 0014: tasks linked to this item and how many of them are Done. */
  linkedTaskCount: number;
  linkedTaskDoneCount: number;
  /** Derived read-only count: failed verdicts recorded on the item's work row. */
  failedVerdictCount: number;
  /** The sprint that currently schedules the item (open membership), if any. */
  sprint: LinkedSprintContext | null;
}

export interface BacklogFilter {
  project: string;
  status?: ItemStatusFilter;
  type?: ItemType;
  /** Only items ordered after this position (keyset pagination). */
  afterPosition?: number;
  limit: number;
}

/** Created-at keyset cursor: the (created_at, id) pair in the sort direction. */
export interface BacklogCreatedFilter {
  project: string;
  status?: ItemStatusFilter;
  type?: ItemType;
  afterCreatedAt?: string;
  afterId?: number;
  order: 'newest' | 'oldest';
  limit: number;
}

/** A terminal-only guard for the links the completion gate reads. */
export interface LinkedTaskStatus {
  status: string;
}

/** An open/closed sprint membership; `removedAt` null means the membership
 *  still schedules the item. */
export interface MembershipState {
  removedAt: string | null;
}
