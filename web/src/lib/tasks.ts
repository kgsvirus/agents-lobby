// Task domain client: the Projects module's only data source for tasks.
// Mirrors lib/api.ts (requestJson + typed responses); every task route in
// shared-token mode needs the bearer token, so reads reuse writeHeaders too.
// Reads are wrapped in withReconnect: the identity-mode cookie can be minted
// after the first render (or lost on a server restart), and one silent
// reconnect keeps the board online.
import { API_BASE, authHeaders, requestJson, withReconnect, writeHeaders } from './api';

export interface TaskBacklogLink {
  id: number;
  number: number;
  title: string;
  sprint: { id: number; number: number; name: string; status: string } | null;
}

export interface TaskListItem {
  id: number;
  project: string;
  phase: number;
  title: string;
  description: string | null;
  assignee: string | null;
  status: string;
  tag: { id: number; name: string } | null;
  backlog_item_id: number | null;
  backlog_item: TaskBacklogLink | null;
  revision: number;
  implementation_ref: string | null;
  implementation_ref_norm: string;
  handoff_note?: string | null;
  acceptance_criteria?: string | null;
  type?: string | null;
  assignee_role?: string | null;
  board_scope?: 'active' | 'carried' | null;
  approval: {
    revision: number;
    implementation_ref_norm: string;
    decision: 'approved' | 'rejected' | 'bypass' | null;
    bypass_kind: string | null;
  };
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

export interface TaskStageTransition {
  from: string;
  to: string;
  ownerRole: string | null;
  evidence: string[];
}

export interface TaskStageEntry {
  type: string;
  profile: string;
  phase: number;
  transitions: TaskStageTransition[];
}

export interface TaskMeta {
  phases: string[];
  statuses: string[];
  tags: { id: number; name: string }[];
  capabilities: string[];
  /** T1 matrix export; the web never hard-codes a transition. */
  stages?: TaskStageEntry[];
}

/** T5 board scope: active sprint items and carried items only; a carried item
 *  is one card, never both. Older payloads without board_scope fall back to the
 *  open sprint status (and legacy unlinked cards stay visible). */
export function inBoardScope(item: TaskListItem): boolean {
  if (item.board_scope !== undefined) {
    return item.board_scope === 'active' || item.board_scope === 'carried';
  }
  if (item.backlog_item === null) return true;
  const sprint = item.backlog_item?.sprint;
  if (sprint === undefined || sprint === null) return true;
  return sprint.status === 'active';
}

export type TaskCounts = Record<string, { phases: number[]; statuses: Record<string, number> }>;

export const fetchTaskMeta = async (): Promise<TaskMeta> =>
  withReconnect(() => requestJson<TaskMeta>('/api/tasks/meta', { headers: writeHeaders() }));

export const fetchTaskCounts = async (): Promise<TaskCounts> =>
  withReconnect(() => requestJson<TaskCounts>('/api/tasks/counts', { headers: writeHeaders() }));

export const fetchTasks = async ({
  project,
  phase,
}: {
  project: string;
  /** Omitted = every phase of the project (the board filters client-side). */
  phase?: number;
}): Promise<TaskListItem[]> => {
  const params = new URLSearchParams({ project });
  if (phase !== undefined) params.set('phase', String(phase));
  return withReconnect(() =>
    requestJson<TaskListItem[]>(`/api/tasks?${params}`, { headers: writeHeaders() }),
  );
};

export const fetchTask = async (id: number): Promise<TaskDetail> =>
  withReconnect(() =>
    requestJson<TaskDetail>(`/api/tasks/${id}`, { headers: writeHeaders() }),
  );

/** Link, relink or unlink a task to a same-project backlog item. */
export const updateTask = async (
  id: number,
  patch: { backlog_item_id: number | null },
): Promise<TaskListItem> =>
  requestJson<TaskListItem>(`/api/tasks/${id}`, {
    method: 'PATCH',
    headers: writeHeaders(),
    body: JSON.stringify(patch),
  });

// --- Settings (human only) ---------------------------------------------------

export interface Tag {
  id: number;
  name: string;
}

export interface RoleRow {
  role: string;
  capabilities: string[];
}

/** Server vocabulary, in matrix order. Must equal the server constant. */
export const CAPABILITIES = [
  'read',
  'create',
  'update',
  'assign',
  'claim',
  'move',
  'comment',
  'plan',
  'approve',
] as const;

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
    // Bodyless DELETE: no Content-Type, or Fastify's JSON parser rejects it.
    headers: authHeaders(),
  });
};

export const fetchRoles = async (): Promise<RoleRow[]> =>
  requestJson<RoleRow[]>('/api/settings/roles', { headers: writeHeaders() });

export const saveRole = async (role: string, capabilities: string[]): Promise<RoleRow> =>
  requestJson<RoleRow>(`/api/settings/roles/${role}`, {
    method: 'PUT',
    headers: writeHeaders(),
    // The vocabulary lets the server refuse an old cached bundle instead of
    // reading a missing capability as a revocation (D8 client_outdated).
    body: JSON.stringify({ capabilities, vocabulary: [...CAPABILITIES] }),
  });

const TASK_EVENT_TYPES = [
  'task.created',
  'task.moved',
  'task.updated',
  'task.dependency_added',
  'task.dependency_changed',
  'task.dependency_removed',
  'task.commented',
  'task.deleted',
] as const;

/** Every task.* frame means the board may be stale; the caller refetches.
 *  Returns the EventSource so the caller closes it on unmount. */
export const subscribeTaskEvents = (onEvent: () => void): EventSource => {
  const es = new EventSource(`${API_BASE}/api/events`);
  for (const type of TASK_EVENT_TYPES) es.addEventListener(type, () => onEvent());
  return es;
};
