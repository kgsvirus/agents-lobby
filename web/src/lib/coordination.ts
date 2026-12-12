// Coordination client: agent presence/workload, blockers, history and task
// delivery for one project. Mirrors lib/reporting.ts: reads go through
// withReconnect (the identity cookie can be minted after first render), writes
// carry the bearer token plus a JSON body.
import { requestJson, withReconnect, writeHeaders } from './api';

export type PresenceState = 'live' | 'unavailable' | 'unknown';

export interface CoordinationAgent {
  name: string;
  project: string;
  role: string | null;
  capabilities: string[];
  presence: {
    state: PresenceState;
    lastActivityAt: string | null;
    detail: string | null;
  };
  workload: { openTasks: number; activeTasks: number; blocked: number };
  lastSeenAt: string | null;
}

export interface Blocker {
  id: number;
  taskId: number;
  project: string;
  reason: string;
  severity: string;
  responsible: string;
  status: string;
  resolution: string | null;
  createdAt: string;
  resolvedAt: string | null;
  ageHours: number;
  escalatedTo: string | null;
  escalatedAt: string | null;
}

export type EscalationTarget = 'project-head' | 'boss';

export interface CoordinationHistoryEntry {
  type: string;
  at: string;
  actor: string;
  taskId: number | null;
  summary: string;
}

export interface TaskDelivery {
  id: number;
  taskId: number;
  toAgent: string;
  state: string;
  error: string | null;
  latencyMs: number | null;
  createdAt: string;
}

export const fetchCoordinationAgents = async (): Promise<CoordinationAgent[]> => {
  const body = await withReconnect(() =>
    requestJson<{ agents: CoordinationAgent[] }>('/api/coordination/agents', {
      headers: writeHeaders(),
    }),
  );
  return body.agents;
};

export const fetchBlockers = async (project: string, status?: string): Promise<Blocker[]> => {
  const params = new URLSearchParams({ project });
  if (status !== undefined) params.set('status', status);
  const body = await withReconnect(() =>
    requestJson<{ blockers: Blocker[] }>(`/api/coordination/blockers?${params}`, {
      headers: writeHeaders(),
    }),
  );
  return body.blockers;
};

export const resolveBlocker = async (id: number, resolution: string): Promise<Blocker> => {
  const body = await requestJson<{ blocker: Blocker }>(
    `/api/coordination/blockers/${id}/resolve`,
    {
      method: 'POST',
      headers: writeHeaders(),
      body: JSON.stringify({ resolution }),
    },
  );
  return body.blocker;
};

export const escalateBlocker = async (id: number, to: EscalationTarget): Promise<Blocker> => {
  const body = await requestJson<{ blocker: Blocker }>(
    `/api/coordination/blockers/${id}/escalate`,
    {
      method: 'POST',
      headers: writeHeaders(),
      body: JSON.stringify({ to }),
    },
  );
  return body.blocker;
};

export const fetchCoordinationHistory = async (
  project: string,
  limit = 20,
): Promise<CoordinationHistoryEntry[]> => {
  const params = new URLSearchParams({ project, limit: String(limit) });
  const body = await withReconnect(() =>
    requestJson<{ entries: CoordinationHistoryEntry[] }>(`/api/coordination/history?${params}`, {
      headers: writeHeaders(),
    }),
  );
  return body.entries;
};

export const deliverTask = async (taskId: number): Promise<TaskDelivery> => {
  const body = await requestJson<{ delivery: TaskDelivery }>(`/api/tasks/${taskId}/deliver`, {
    method: 'POST',
    headers: writeHeaders(),
    body: JSON.stringify({}),
  });
  return body.delivery;
};
