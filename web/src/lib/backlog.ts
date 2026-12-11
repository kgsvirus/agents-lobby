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
  sprint: { id: number; number: number; name: string; status: string } | null;
}

export interface PlanningMeta {
  types: string[];
  statuses: string[];
  capabilities: string[];
  caller_kind: string;
}

export const ITEM_TYPES = ['feature', 'bug', 'chore', 'research'] as const;

export const fetchBacklog = async (project: string): Promise<BacklogItem[]> => {
  const params = new URLSearchParams({ project });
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
