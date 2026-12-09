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

/** The fields updateTask may change (status and phase are not updatable). */
export type TaskPatch = Partial<Pick<TaskRecord, 'title' | 'description' | 'assignee' | 'tagId' | 'phase'>>;

export interface DependentTask {
  id: number;
  title: string;
}

/** Per-project totals: exactly 8 phase slots, every status present. */
export type TaskCounts = Record<
  string,
  { phases: number[]; statuses: Record<Status, number> }
>;

export interface TaskStore {
  insert(task: NewTask): TaskRecord;
  findById(id: number): TaskRecord | null;
  /** Matching tasks, created_at ascending. */
  list(filter: TaskFilter): TaskRecord[];
  counts(): TaskCounts;
  /** Writes only the provided fields plus updated_at. */
  update(id: number, patch: TaskPatch): void;
  /** Sets status plus updated_at. */
  move(id: number, status: Status): void;
  dependenciesOf(taskId: number): DependencyRow[];
  addDependency(taskId: number, dependsOnTaskId: number, gateStatus: Status): void;
  setGate(taskId: number, dependsOnTaskId: number, gateStatus: Status): void;
  removeDependency(taskId: number, dependsOnTaskId: number): void;
  insertEvent(event: NewTaskEvent): void;
  /** The actor of the earliest `created` event, or null when there is none. */
  creatorOf(taskId: number): string | null;
  /** Tasks blocked by this one, ordered by id. */
  dependentsOf(taskId: number): DependentTask[];
  /** Removes both dependency directions, the task's events and the task row. */
  deleteTask(taskId: number): void;
  /** Oldest first. */
  eventsOf(taskId: number): TaskEventRecord[];
  tags(): Tag[];
  insertTag(name: string): Tag;
  renameTag(id: number, name: string): void;
  deleteTag(id: number): void;
  tagInUse(id: number): boolean;
  /** Role -> capabilities, as stored in the matrix. */
  roles(): Record<string, Capability[]>;
  setRoleCapabilities(role: string, capabilities: readonly Capability[]): void;
}
