// Sprint client: the Projects module's data source for sprints and their
// memberships. Mirrors lib/backlog.ts (requestJson + typed responses).
import { requestJson, withReconnect, writeHeaders } from './api';

export interface Sprint {
  id: number;
  project: string;
  number: number;
  name: string;
  goal: string | null;
  start_date: string | null;
  end_date: string | null;
  status: string;
  started_at: string | null;
  ended_at: string | null;
  carryover_to_sprint_id: number | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  item_count: number;
  outcomes: { completed: number; carried: number; dropped: number };
}

export interface SprintItem {
  id: number;
  backlog_item_id: number;
  number: number;
  title: string;
  status: string;
  outcome: string | null;
  added_at: string;
  added_by: string;
  removed_at: string | null;
  removed_by: string | null;
  removed_reason: string | null;
  outcome_at: string | null;
  linked_tasks: number;
  linked_tasks_done: number;
}

export interface SprintDetail extends Sprint {
  items: SprintItem[];
}

export type SprintSort = 'newest' | 'oldest';
export type SprintStatusFilter = 'planned' | 'active' | 'completed' | 'cancelled';
export type SprintOutcomeFilter = 'clean' | 'carried' | 'dropped';

export interface SprintQuery {
  status?: SprintStatusFilter;
  outcome?: SprintOutcomeFilter;
  search?: string;
  sort?: SprintSort;
  limit?: number;
  /** The created_at half of the (created_at, id) cursor; paired with afterId. */
  afterCreatedAt?: string;
  afterId?: number;
}

export const fetchSprints = async (
  project: string,
  query: SprintQuery = {},
): Promise<Sprint[]> => {
  const params = new URLSearchParams({ project });
  // Only the parameters the caller set are sent: the no-argument read stays the
  // unchanged request and the unchanged response.
  if (query.status !== undefined) params.set('status', query.status);
  if (query.outcome !== undefined) params.set('outcome', query.outcome);
  if (query.search !== undefined) params.set('search', query.search);
  if (query.sort !== undefined) params.set('sort', query.sort);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.afterCreatedAt !== undefined) params.set('after_created_at', query.afterCreatedAt);
  if (query.afterId !== undefined) params.set('after_id', String(query.afterId));
  return withReconnect(() =>
    requestJson<Sprint[]>(`/api/sprints?${params}`, { headers: writeHeaders() }),
  );
};

export const fetchSprint = async (id: number): Promise<SprintDetail> =>
  withReconnect(() => requestJson<SprintDetail>(`/api/sprints/${id}`, { headers: writeHeaders() }));

const post = async (path: string, body: unknown): Promise<SprintDetail> =>
  requestJson<SprintDetail>(path, {
    method: 'POST',
    headers: writeHeaders(),
    body: JSON.stringify(body),
  });

export const createSprint = async (input: {
  project: string;
  name: string;
  goal?: string;
  start_date?: string;
  end_date?: string;
}): Promise<SprintDetail> => post('/api/sprints', input);

export const updateSprint = async (
  id: number,
  patch: { name?: string; goal?: string | null; start_date?: string | null; end_date?: string | null },
): Promise<SprintDetail> =>
  requestJson<SprintDetail>(`/api/sprints/${id}`, {
    method: 'PATCH',
    headers: writeHeaders(),
    body: JSON.stringify(patch),
  });

export const startSprint = (id: number): Promise<SprintDetail> =>
  post(`/api/sprints/${id}/start`, {});

export const completeSprint = (id: number, carryoverToSprintId: number | null): Promise<SprintDetail> =>
  post(`/api/sprints/${id}/complete`, { carryover_to_sprint_id: carryoverToSprintId });

export const cancelSprint = (id: number): Promise<SprintDetail> => post(`/api/sprints/${id}/cancel`, {});

export const addSprintItem = (id: number, backlogItemId: number): Promise<SprintDetail> =>
  post(`/api/sprints/${id}/items`, { backlog_item_id: backlogItemId });

export const removeSprintItem = async (id: number, itemId: number): Promise<SprintDetail> =>
  requestJson<SprintDetail>(`/api/sprints/${id}/items/${itemId}`, {
    method: 'DELETE',
    headers: writeHeaders(),
  });

// --- Review and retrospective ----------------------------------------------

export interface SprintReview {
  id: number;
  sprint_id: number;
  outcome: string;
  completed_summary: string;
  incomplete_summary: string;
  stakeholder_feedback: string | null;
  review_date: string;
  participants: string[];
  author: string;
  created_at: string;
}

export interface SprintRetro {
  id: number;
  sprint_id: number;
  went_well: string;
  did_not_go_well: string;
  author: string;
  created_at: string;
}

export const RETRO_ACTION_STATUSES = ['open', 'in_progress', 'done', 'dropped'] as const;

export interface RetroAction {
  id: number;
  sprint_id: number;
  text: string;
  owner: string;
  status: string;
  backlog_item_id: number | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export const fetchReview = async (sprintId: number): Promise<SprintReview | null> =>
  withReconnect(() =>
    requestJson<SprintReview | null>(`/api/sprints/${sprintId}/review`, { headers: writeHeaders() }),
  );

export const createReview = async (
  sprintId: number,
  input: {
    outcome: string;
    completed_summary: string;
    incomplete_summary: string;
    stakeholder_feedback?: string | null;
    review_date: string;
    participants: string[];
  },
): Promise<SprintReview> =>
  requestJson<SprintReview>(`/api/sprints/${sprintId}/review`, {
    method: 'POST',
    headers: writeHeaders(),
    body: JSON.stringify(input),
  });

export const fetchRetro = async (
  sprintId: number,
): Promise<{ retro: SprintRetro | null; actions: RetroAction[] }> =>
  withReconnect(() =>
    requestJson<{ retro: SprintRetro | null; actions: RetroAction[] }>(
      `/api/sprints/${sprintId}/retro`,
      { headers: writeHeaders() },
    ),
  );

export const createRetro = async (
  sprintId: number,
  input: { went_well: string; did_not_go_well: string },
): Promise<SprintRetro> =>
  requestJson<SprintRetro>(`/api/sprints/${sprintId}/retro`, {
    method: 'POST',
    headers: writeHeaders(),
    body: JSON.stringify(input),
  });

export const createRetroAction = async (
  sprintId: number,
  input: { text: string; owner: string },
): Promise<RetroAction> =>
  requestJson<RetroAction>(`/api/sprints/${sprintId}/retro/actions`, {
    method: 'POST',
    headers: writeHeaders(),
    body: JSON.stringify(input),
  });

export const updateRetroAction = async (
  sprintId: number,
  actionId: number,
  status: string,
): Promise<RetroAction> =>
  requestJson<RetroAction>(`/api/sprints/${sprintId}/retro/actions/${actionId}`, {
    method: 'PATCH',
    headers: writeHeaders(),
    body: JSON.stringify({ status }),
  });

export const linkRetroAction = async (
  sprintId: number,
  actionId: number,
): Promise<{ action: RetroAction; item: { id: number; number: number; title: string } }> =>
  requestJson<{ action: RetroAction; item: { id: number; number: number; title: string } }>(
    `/api/sprints/${sprintId}/retro/actions/${actionId}/backlog`,
    { method: 'POST', headers: writeHeaders(), body: JSON.stringify({}) },
  );
