// Backlog client: the Projects module's data source for planning items.
// Mirrors lib/tasks.ts (requestJson + typed responses + withReconnect reads).
import { requestJson, withReconnect, writeHeaders } from './api';

export interface BacklogItem {
  id: number;
  project: string;
  number: number;
  position: number;
  title: string;
  description: string | null;
  acceptance_criteria: string | null;
  type: string;
  estimate: number | null;
  status: string;
  done_override_actor: string | null;
  done_override_reason: string | null;
  done_override_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  dropped_at: string | null;
  linked_tasks: number;
  linked_tasks_done: number;
  failed_verdicts?: number;
  sprint: { id: number; number: number; name: string; status: string } | null;
}

export interface PlanningMeta {
  types: string[];
  statuses: string[];
  capabilities: string[];
  caller_kind: string;
}

export const ITEM_TYPES = ['feature', 'bug', 'chore', 'research', 'deploy'] as const;

export type BacklogSort = 'newest' | 'oldest';
/** 'active' is the Open work queue: status open + ready. */
export type BacklogStatusFilter = 'open' | 'ready' | 'done' | 'dropped' | 'active';

export interface BacklogQuery {
  limit?: number;
  afterPosition?: number;
  afterId?: number;
  sort?: BacklogSort;
  status?: BacklogStatusFilter;
  type?: string;
  /** The created_at half of the (created_at, id) cursor; paired with afterId. */
  afterCreatedAt?: string;
}

export const fetchBacklog = async (
  project: string,
  query: BacklogQuery = {},
): Promise<BacklogItem[]> => {
  const params = new URLSearchParams({ project });
  // Only the parameters the caller actually set are sent, so the default read
  // stays the unchanged no-argument request.
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.afterPosition !== undefined) params.set('after_position', String(query.afterPosition));
  if (query.afterId !== undefined) params.set('after_id', String(query.afterId));
  if (query.sort !== undefined) params.set('sort', query.sort);
  if (query.status !== undefined) params.set('status', query.status);
  if (query.type !== undefined) params.set('type', query.type);
  if (query.afterCreatedAt !== undefined) params.set('after_created_at', query.afterCreatedAt);
  return withReconnect(() =>
    requestJson<BacklogItem[]>(`/api/backlog?${params}`, { headers: writeHeaders() }),
  );
};

export const fetchPlanningMeta = async (): Promise<PlanningMeta> =>
  withReconnect(() => requestJson<PlanningMeta>('/api/planning/meta', { headers: writeHeaders() }));

const post = async (path: string, body: unknown): Promise<BacklogItem> =>
  requestJson<BacklogItem>(path, {
    method: 'POST',
    headers: writeHeaders(),
    body: JSON.stringify(body),
  });

export const createBacklogItem = async (input: {
  project: string;
  title: string;
  type: string;
  acceptance_criteria?: string | null;
}): Promise<BacklogItem> => post('/api/backlog', input);

export const updateBacklogItem = async (
  id: number,
  patch: { title?: string; acceptance_criteria?: string | null; type?: string },
): Promise<BacklogItem> =>
  requestJson<BacklogItem>(`/api/backlog/${id}`, {
    method: 'PATCH',
    headers: writeHeaders(),
    body: JSON.stringify(patch),
  });

export const moveBacklogItem = (id: number, afterId: number | null): Promise<BacklogItem> =>
  post(`/api/backlog/${id}/move`, { after_id: afterId });

export const readyBacklogItem = (id: number): Promise<BacklogItem> =>
  post(`/api/backlog/${id}/ready`, {});

export const dropBacklogItem = (id: number): Promise<BacklogItem> =>
  post(`/api/backlog/${id}/drop`, {});

export const doneBacklogItem = (id: number, overrideReason?: string): Promise<BacklogItem> =>
  post(`/api/backlog/${id}/done`, overrideReason === undefined ? {} : { override_reason: overrideReason });

export const reopenBacklogItem = (id: number): Promise<BacklogItem> =>
  post(`/api/backlog/${id}/reopen`, {});
