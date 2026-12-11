// Approvals client: revision-bound decisions and Boss bypass authorisations.
import { requestJson, withReconnect, writeHeaders } from './api';

export interface Approval {
  id: number;
  task_id: number;
  revision: number;
  implementation_ref: string | null;
  implementation_ref_norm: string;
  decision: 'approved' | 'rejected' | 'bypass';
  bypass_kind: string | null;
  bypass_authorization_id: number | null;
  human_authorizer: string | null;
  boss_actor: string | null;
  overridden_approval_id: number | null;
  actor: string;
  actor_kind: string;
  body: string | null;
  ts: string;
}

export interface Authorization {
  id: number;
  task_id: number;
  revision: number;
  implementation_ref: string | null;
  implementation_ref_norm: string;
  authorized_boss: string;
  reason: string;
  authorized_by: string;
  authorized_at: string;
  expires_at: string;
  terminal_kind: string | null;
  terminal_at: string | null;
  consumed_approval_id: number | null;
  revoked_by: string | null;
  state: string;
}

export interface ApprovalView {
  task_id: number;
  revision: number;
  implementation_ref: string | null;
  implementation_ref_norm: string;
  caller_kind: string;
  latest_for_pair: Approval | null;
  latest_overall: Approval | null;
  approvals: Approval[];
  authorizations: Authorization[];
}

export const fetchApprovals = async (taskId: number): Promise<ApprovalView> =>
  withReconnect(() =>
    requestJson<ApprovalView>(`/api/tasks/${taskId}/approvals`, { headers: writeHeaders() }),
  );

const post = async <T>(path: string, body: unknown): Promise<T> =>
  requestJson<T>(path, {
    method: 'POST',
    headers: writeHeaders(),
    body: JSON.stringify(body),
  });

export const recordDecision = (taskId: number, decision: 'approved' | 'rejected', body?: string) =>
  post<Approval>(`/api/tasks/${taskId}/approvals`, {
    decision,
    ...(body === undefined ? {} : { body }),
  });

export const createAuthorization = (
  taskId: number,
  input: { authorized_boss: string; reason: string; ttl_hours?: number },
) => post<Authorization>(`/api/tasks/${taskId}/approvals/bypass-authorizations`, input);

export const revokeAuthorization = (taskId: number, authorizationId: number) =>
  post<Authorization>(
    `/api/tasks/${taskId}/approvals/bypass-authorizations/${authorizationId}/revoke`,
    {},
  );

export const consumeAuthorization = (taskId: number, authorizationId: number) =>
  post<Approval>(`/api/tasks/${taskId}/approvals`, {
    decision: 'bypass',
    bypass_authorization_id: authorizationId,
  });
