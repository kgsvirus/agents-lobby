// Planning application - persistence port (modules/planning/application).
// The service owns validation and the transaction boundaries; the store only
// moves rows. `transaction` takes the write lock at BEGIN so numbering, append
// positions and resequencing cannot interleave with a second connection.
import type { Capability } from '../../tasks/domain/capabilities.js';
import type {
  BacklogCreatedFilter,
  BacklogFilter,
  BacklogItemRecord,
  ItemType,
} from '../domain/backlog.js';
import type {
  Outcome,
  RemovalReason,
  SprintDetail,
  SprintListFilter,
  SprintRecord,
  SprintSummary,
} from '../domain/sprint.js';

export interface NewBacklogItem {
  projectId: number;
  title: string;
  description: string | null;
  acceptanceCriteria: string | null;
  type: ItemType;
  estimate: number | null;
  createdBy: string;
  /** Actor kind recorded on the work row's created event. */
  createdByKind?: 'human' | 'boss' | 'agent' | 'system';
}

export interface BacklogPatch {
  title?: string;
  description?: string | null;
  acceptanceCriteria?: string | null;
  type?: ItemType;
  estimate?: number | null;
}

export interface CompletionOverride {
  actor: string;
  reason: string;
}

export interface BacklogStore {
  transaction<T>(fn: () => T): T;
  list(filter: BacklogFilter): BacklogItemRecord[];
  /** Created-at keyset page for the newest/oldest orders. */
  listByCreated(filter: BacklogCreatedFilter): BacklogItemRecord[];
  findById(id: number): BacklogItemRecord | null;
  /** Allocates the next number and MAX(position)+1 inside the caller's
   *  transaction, then inserts the row. */
  create(input: NewBacklogItem): BacklogItemRecord;
  update(id: number, patch: BacklogPatch): void;
  /** Writes positions 1..N for the given id order (caller's transaction). */
  applyPositions(projectId: number, ids: readonly number[]): void;
  setReady(id: number): void;
  setDropped(id: number, reason: string | null): void;
  setDone(id: number, override: CompletionOverride | null): void;
  setOpen(id: number): void;
  /** Role -> capabilities, the same matrix the tasks module reads. */
  roles(): Record<string, readonly Capability[]>;
}

export interface NewSprint {
  projectId: number;
  name: string;
  goal: string | null;
  startDate: string | null;
  endDate: string | null;
  createdBy: string;
}

export interface SprintPatch {
  name?: string;
  goal?: string | null;
  startDate?: string | null;
  endDate?: string | null;
}

/** An open membership row plus the scheduled item's stored status and its
 *  linked-task counts; completion decides `completed` vs `carried` from the
 *  status and refuses a false carry when every linked task is Done. */
export interface OpenSprintItem {
  membershipId: number;
  backlogItemId: number;
  itemStatus: string;
  itemNumber: number;
  linkedTaskCount: number;
  linkedTaskDoneCount: number;
}

export interface SprintStore {
  transaction<T>(fn: () => T): T;
  list(filter: SprintListFilter): SprintSummary[];
  findById(id: number): SprintRecord | null;
  detail(id: number): SprintDetail | null;
  /** Allocates the next number inside the caller's transaction, then inserts. */
  create(input: NewSprint): SprintRecord;
  update(id: number, patch: SprintPatch): void;
  countActive(projectId: number): number;
  setStarted(id: number): void;
  setCompleted(id: number, carryoverToSprintId: number | null): void;
  setCancelled(id: number): void;
  openItems(sprintId: number): OpenSprintItem[];
  closeMembership(
    id: number,
    reason: RemovalReason,
    outcome: Outcome,
    actor: string,
  ): void;
  addItem(input: { sprintId: number; backlogItemId: number; addedBy: string }): void;
  /** A sprint's own open membership for the item (unschedule lookup). */
  findOpenMembership(sprintId: number, backlogItemId: number): { id: number } | null;
  /** Any open membership for the item across all sprints (schedule guard). */
  findOpenMembershipForItem(backlogItemId: number): { id: number; sprintId: number } | null;
  insertCarryover(sprintId: number, backlogItemId: number, actor: string): void;
  /** Sprint rows a project holds; a non-zero count blocks project removal. */
  countByProject(project: string): number;
  roles(): Record<string, readonly Capability[]>;
}
