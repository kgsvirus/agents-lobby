// Task domain client: the Projects module's only data source for tasks.
// Mirrors lib/api.ts (requestJson + typed responses); the browser session
// cookie authenticates the reads, and the settings writes reuse writeHeaders
// so shared-token mode can authenticate them too.
import { API_BASE, requestJson, writeHeaders } from './api';

export interface TaskListItem {
  id: number;
  project: string;
  phase: number;
  title: string;
  description: string | null;
  assignee: string | null;
  status: string;
  tag: { id: number; name: string } | null;
  created_at: string;
  updated_at: string;
  blocked_by: { id: number; status: string; gate_status: string }[];
}

export interface TaskDependency {
  id: number;
  gate_status: string;
  status: string;
}

export interface TaskEvent {
  id: number;
  ts: string;
  actor: string;
  actor_kind: string;
  kind: string;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
  body: string | null;
}

export interface TaskDetail extends TaskListItem {
  dependencies: TaskDependency[];
  events: TaskEvent[];
}

export interface TaskMeta {
  phases: string[];
  statuses: string[];
  tags: { id: number; name: string }[];
  capabilities: string[];
}

export type TaskCounts = Record<string, { phases: number[]; statuses: Record<string, number> }>;

export const fetchTaskMeta = async (): Promise<TaskMeta> =>
  requestJson<TaskMeta>('/api/tasks/meta');

export const fetchTaskCounts = async (): Promise<TaskCounts> =>
  requestJson<TaskCounts>('/api/tasks/counts');

export const fetchTasks = async ({
  project,
  phase,
}: {
  project: string;
  phase: number;
}): Promise<TaskListItem[]> => {
  const params = new URLSearchParams({ project, phase: String(phase) });
  return requestJson<TaskListItem[]>(`/api/tasks?${params}`);
};

export const fetchTask = async (id: number): Promise<TaskDetail> =>
  requestJson<TaskDetail>(`/api/tasks/${id}`);

// --- Settings (human only) ---------------------------------------------------

export interface Tag {
  id: number;
  name: string;
}

export interface RoleRow {
  role: string;
  capabilities: string[];
}

/** Server vocabulary, in matrix order. */
export const CAPABILITIES = ['read', 'create', 'update', 'assign', 'move', 'comment'] as const;

export const fetchTags = async (): Promise<Tag[]> =>
  requestJson<Tag[]>('/api/settings/tags', { headers: writeHeaders() });

export const createTag = async (name: string): Promise<Tag> =>
  requestJson<Tag>('/api/settings/tags', {
    method: 'POST',
    headers: writeHeaders(),
    body: JSON.stringify({ name }),
  });

export const renameTag = async (id: number, name: string): Promise<Tag> =>
  requestJson<Tag>(`/api/settings/tags/${id}`, {
    method: 'PATCH',
    headers: writeHeaders(),
    body: JSON.stringify({ name }),
  });

export const deleteTag = async (id: number): Promise<void> => {
  await requestJson<void>(`/api/settings/tags/${id}`, {
    method: 'DELETE',
    headers: writeHeaders(),
  });
};

export const fetchRoles = async (): Promise<RoleRow[]> =>
  requestJson<RoleRow[]>('/api/settings/roles', { headers: writeHeaders() });

export const saveRole = async (role: string, capabilities: string[]): Promise<RoleRow> =>
  requestJson<RoleRow>(`/api/settings/roles/${role}`, {
    method: 'PUT',
    headers: writeHeaders(),
    body: JSON.stringify({ capabilities }),
  });

const TASK_EVENT_TYPES = [
  'task.created',
  'task.moved',
  'task.updated',
  'task.dependency_added',
  'task.dependency_removed',
  'task.commented',
] as const;

/** Every task.* frame means the board may be stale; the caller refetches.
 *  Returns the EventSource so the caller closes it on unmount. */
export const subscribeTaskEvents = (onEvent: () => void): EventSource => {
  const es = new EventSource(`${API_BASE}/api/events`);
  for (const type of TASK_EVENT_TYPES) es.addEventListener(type, () => onEvent());
  return es;
};
