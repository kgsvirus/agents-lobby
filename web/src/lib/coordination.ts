// Coordination client: agent presence/workload, blockers, history and task
// delivery for one project. Mirrors lib/reporting.ts: reads go through
// withReconnect (the identity cookie can be minted after first render), writes
// carry the bearer token plus a JSON body.
import { requestJson, withReconnect, writeHeaders } from './api';

export type PresenceState = 'thinking' | 'typing' | 'working' | 'idle' | 'offline' | 'unknown';

export interface CoordinationAgent {
  name: string;
  project: string;
  role: string | null;
  /** Live session agent file, null when offline/unknown/probe failed. */
  agent?: string | null;
  capabilities: string[];
  presence: {
    state: PresenceState;
    lastActivityAt: string | null;
    detail: string | null;
  };
  workload: { openTasks: number; activeTasks: number };
  lastSeenAt: string | null;
}

export interface Blocker {
  id: number;
  taskId: number;
  project: string;
  reason: string;
  severity: string;
  responsible: string | null;
  status: string;
  resolution: string | null;
  createdAt: string;
  resolvedAt: string | null;
  /** Present on portfolio rows only; the list endpoint derives none. */
  ageHours?: number;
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
  project: string;
  toAgent: string;
  session: string | null;
  state: string;
  effectiveState: string;
  error: string | null;
  latencyMs: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  ackedAt: string | null;
  processedAt: string | null;
}

/** The presence read: agent rows plus whether the session window was cut short. */
export interface CoordinationAgentsPayload {
  agents: CoordinationAgent[];
  sessionWindow: { truncated: boolean | null; limit: number | null };
}

export const fetchCoordinationAgents = async (): Promise<CoordinationAgentsPayload> =>
  withReconnect(() =>
    requestJson<CoordinationAgentsPayload>('/api/coordination/agents', {
      headers: writeHeaders(),
    }),
  );

export interface CoordinationPortfolioHandoff {
  id: number;
  taskId: number;
  project: string;
  fromAgent: string;
  toAgent: string;
  note: string;
  state: string;
  createdBy: string;
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  ageHours: number;
}

export interface CoordinationPortfolio {
  projects: Array<{
    name: string;
    tasks: { open: number; active: number; blocked: number };
    agents: Array<{ name: string; openTasks: number; activeTasks: number; blocked: number }>;
  }>;
  openBlockers: Array<Blocker & { ageHours: number }>;
  pendingHandoffs: CoordinationPortfolioHandoff[];
  deliveries: Record<string, number>;
  conflicts: Array<{ agent: string; projects: string[] }>;
}

export const fetchCoordinationPortfolio = async (): Promise<CoordinationPortfolio> =>
  withReconnect(() =>
    requestJson<CoordinationPortfolio>('/api/coordination/portfolio', {
      headers: writeHeaders(),
    }),
  );

export const fetchBlockers = async (project: string, status?: string): Promise<Blocker[]> => {
  const params = new URLSearchParams({ project });
  if (status !== undefined) params.set('status', status);
  return withReconnect(() =>
    requestJson<Blocker[]>(`/api/coordination/blockers?${params}`, {
      headers: writeHeaders(),
    }),
  );
};

export const resolveBlocker = async (id: number, resolution: string): Promise<Blocker> =>
  requestJson<Blocker>(`/api/coordination/blockers/${id}/resolve`, {
    method: 'POST',
    headers: writeHeaders(),
    body: JSON.stringify({ resolution }),
  });

export const escalateBlocker = async (id: number, to: EscalationTarget): Promise<Blocker> => {
  const body = await requestJson<{ blocker: Blocker; escalation: unknown }>(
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
  offset = 0,
): Promise<CoordinationHistoryEntry[]> => {
  const params = new URLSearchParams({ project, limit: String(limit) });
  if (offset > 0) params.set('offset', String(offset));
  return withReconnect(() =>
    requestJson<CoordinationHistoryEntry[]>(`/api/coordination/history?${params}`, {
      headers: writeHeaders(),
    }),
  );
};

export const deliverTask = async (taskId: number): Promise<TaskDelivery> =>
  requestJson<TaskDelivery>(`/api/tasks/${taskId}/deliver`, {
    method: 'POST',
    headers: writeHeaders(),
    body: JSON.stringify({}),
  });
