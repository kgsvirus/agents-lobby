import type { Status } from './statuses.js';

/** Task fields whose change bumps the revision and stales an approval (T2/T6). */
export const BUMP_FIELDS = [
  'title',
  'description',
  'acceptance_criteria',
  'implementation_ref',
] as const;

/** The backlog item a task is linked to, with the sprint that currently
 *  schedules it (an open membership), when any. */
export interface TaskBacklogLink {
  id: number;
  number: number;
  title: string;
  sprint: { id: number; number: number; name: string; status: string } | null;
}

export interface TaskRecord {
  id: number;
  /** Storage identity (registered_projects.id) - added in 0009. */
  projectId: number;
  /** Wire identity: the registered project NAME, joined for every read. */
  project: string;
  phase: number;
  title: string;
  description: string | null;
  assignee: string | null;
  status: Status;
  tagId: number | null;
  externalRef: string | null;
  backlogItemId: number | null;
  /** The linked item's display/context data, joined on every read. */
  backlogItem: TaskBacklogLink | null;
  /** The revision-bound approval pair. */
  revision: number;
  implementationRef: string | null;
  implementationRefNorm: string;
  /** Read-only derived count: task_verdicts rows for this item with decision=fail. */
  failedVerdicts: number;
  /** The last stage transition's handoff note (T3), null when none. */
  handoffNote: string | null;
  /** T6: the merged object's planning attributes (from the linked item). */
  acceptanceCriteria: string | null;
  itemType: string | null;
  /** T5 board scope: active sprint item, carried item, or outside the board. */
  boardScope: 'active' | 'carried' | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NewTask {
  projectId: number;
  phase: number;
  title: string;
  description?: string | null;
  assignee?: string | null;
  tagId?: number | null;
  externalRef?: string | null;
  backlogItemId?: number | null;
  implementationRef?: string | null;
  createdBy?: string | null;
}

export interface TaskFilter {
  project: string;
  phase?: number;
  status?: Status;
  assignee?: string;
  tagId?: number;
}

export interface DependencyRow {
  dependsOnTaskId: number;
  gateStatus: Status;
  parentStatus: Status;
}

export type TaskEventKind =
  | 'created'
  | 'moved'
  | 'updated'
  | 'assigned'
  | 'handed_off'
  | 'commented'
  | 'dependency_added'
  | 'dependency_removed'
  | 'dependency_changed'
  | 'blocked'
  | 'unblocked';

export interface NewTaskEvent {
  taskId: number;
  actor: string;
  actorKind: 'human' | 'boss' | 'agent' | 'system';
  kind: TaskEventKind;
  field?: string | null;
  oldValue?: string | null;
  newValue?: string | null;
  body?: string | null;
}

export interface TaskEventRecord extends NewTaskEvent {
  id: number;
  ts: string;
}

export interface Tag {
  id: number;
  name: string;
}
