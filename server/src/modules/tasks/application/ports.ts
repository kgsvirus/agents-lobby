// Tasks application - persistence port (modules/tasks/application).
// The service owns validation and transactions; this port only moves rows.
import type { Capability } from '../domain/capabilities.js';
import type { Status } from '../domain/statuses.js';
import type {
  DependencyRow,
  NewTask,
  NewTaskEvent,
  Tag,
  TaskEventRecord,
  TaskFilter,
  TaskRecord,
} from '../domain/task.js';

/** The fields updateTask may change (status is not updatable here). */
export type TaskPatch = Partial<
  Pick<
    TaskRecord,
    | 'title'
    | 'description'
    | 'acceptanceCriteria'
    | 'assignee'
    | 'tagId'
    | 'phase'
    | 'backlogItemId'
    | 'implementationRef'
  >
>;

export interface DependentTask {
  id: number;
  title: string;
}

/** Per-project totals: exactly 8 phase slots, every status present. */
export type TaskCounts = Record<
  string,
  { phases: number[]; statuses: Record<Status, number> }
>;

/** The pair decision the Done gate reads from the approvals module. */
export interface GateDecisionRow {
  id: number;
  decision: 'approved' | 'rejected' | 'bypass';
  revision: number;
  implementationRefNorm: string;
  bypassKind: string | null;
}

export interface TaskApprovalGate {
  latestForPair(taskId: number, revision: number, implementationRefNorm: string): GateDecisionRow | null;
  latestOverall(taskId: number): GateDecisionRow | null;
}

export interface TaskStore {
  insert(task: NewTask): TaskRecord;
  findById(id: number): TaskRecord | null;
  /** Matching tasks, created_at ascending. */
  list(filter: TaskFilter): TaskRecord[];
  counts(): TaskCounts;
  /** One UPDATE: the provided fields, revision + 1 only when a bump field
   *  actually changed, the derived norm, updated_at. */
  update(id: number, patch: TaskPatch): void;
  /** Sets status, the stage owner, the declared phase and the handoff note in
   *  one UPDATE (T3), plus updated_at. */
  move(
    id: number,
    status: Status,
    handoff: { assignee: string | null; phase: number; note: string | null },
  ): void;
  /** OD-1: atomic self-claim; true only when the row was unassigned. */
  claim(id: number, assignee: string): boolean;
  /**
   * ACM handoff: moves an assignment only while the task still belongs to
   * `fromAssignee` and is not Done. Ownership is not a bump field, so the
   * revision stays put. False = the owner changed (or the task closed) first.
   */
  transfer(id: number, fromAssignee: string, toAssignee: string): boolean;
  dependenciesOf(taskId: number): DependencyRow[];
  addDependency(taskId: number, dependsOnTaskId: number, gateStatus: Status): void;
  setGate(taskId: number, dependsOnTaskId: number, gateStatus: Status): void;
  removeDependency(taskId: number, dependsOnTaskId: number): void;
  insertEvent(event: NewTaskEvent): void;
  /** The actor of the earliest `created` event, or null when there is none. */
  creatorOf(taskId: number): string | null;
  /** Tasks blocked by this one, ordered by id. */
  dependentsOf(taskId: number): DependentTask[];
  /** Approvals + authorisations naming the task (delete guard). */
  approvalAuditCount(taskId: number): number;
  /** Removes both dependency directions, the task's events and the task row. */
  deleteTask(taskId: number): void;
  /** Oldest first. */
  eventsOf(taskId: number): TaskEventRecord[];
  /** The backlog item a link would target (id + owning project), or null. */
  backlogItemOf(id: number): { id: number; projectId: number } | null;
  /** Tasks linked to a backlog item; the completion gate reads these inside
   *  the planning write transaction. */
  linkedTasksOf(itemId: number): Array<{ id: number; title: string; status: Status }>;
  tags(): Tag[];
  insertTag(name: string): Tag;
  renameTag(id: number, name: string): void;
  deleteTag(id: number): void;
  tagInUse(id: number): boolean;
  /** Role -> capabilities, as stored in the matrix. */
  roles(): Record<string, Capability[]>;
  /** Replaces the role rows and records every changed pair as a seat override. */
  setRoleCapabilities(role: string, capabilities: readonly Capability[], changedBy?: string): void;
}
