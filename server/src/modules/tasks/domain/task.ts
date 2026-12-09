import type { Status } from './statuses.js';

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
  | 'commented'
  | 'dependency_added'
  | 'dependency_removed'
  | 'dependency_changed';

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
