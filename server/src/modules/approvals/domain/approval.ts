// Approvals domain - decision, bypass kind and authorisation vocabulary
// (modules/approvals/domain). The pair is (revision, implementation_ref_norm).
export const DECISIONS = ['approved', 'rejected', 'bypass'] as const;
export type Decision = (typeof DECISIONS)[number];

export const BYPASS_KINDS = [
  'missing',
  'rejected',
  'stale',
  'ref_mismatch',
  'self_approval',
] as const;
export type BypassKind = (typeof BYPASS_KINDS)[number];

export const TERMINAL_KINDS = ['consumed', 'revoked', 'superseded'] as const;
export type TerminalKind = (typeof TERMINAL_KINDS)[number];

export interface ApprovalRecord {
  id: number;
  taskId: number;
  revision: number;
  implementationRef: string | null;
  implementationRefNorm: string;
  decision: Decision;
  bypassKind: BypassKind | null;
  bypassAuthorizationId: number | null;
  humanAuthorizer: string | null;
  bossActor: string | null;
  overriddenApprovalId: number | null;
  verdictId: number | null;
  actor: string;
  actorKind: string;
  body: string | null;
  ts: string;
}

export interface AuthorizationRecord {
  id: number;
  taskId: number;
  revision: number;
  implementationRef: string | null;
  implementationRefNorm: string;
  authorizedBoss: string;
  reason: string;
  authorizedBy: string;
  authorizedAt: string;
  expiresAt: string;
  terminalKind: TerminalKind | null;
  terminalAt: string | null;
  consumedApprovalId: number | null;
  revokedBy: string | null;
}

export type AuthorizationState = 'live' | 'expired' | 'consumed' | 'revoked' | 'superseded';

export interface AuthorizationView extends AuthorizationRecord {
  state: AuthorizationState;
}

export interface ApprovalTask {
  id: number;
  projectId: number;
  project: string;
  revision: number;
  implementationRef: string | null;
  implementationRefNorm: string;
  assignee: string | null;
  createdBy: string | null;
  status: string;
}

/** The minimal view the Done gate reads. A structural match for the approval
 *  repository keeps the tasks module free of an approvals import. */
export interface GateDecision {
  id: number;
  decision: Decision;
  revision: number;
  implementationRefNorm: string;
}

export function satisfiesGate(decision: Decision): boolean {
  return decision === 'approved' || decision === 'bypass';
}

export function authorizationState(
  record: AuthorizationRecord,
  now: string,
): AuthorizationState {
  if (record.terminalKind !== null) return record.terminalKind;
  return record.expiresAt > now ? 'live' : 'expired';
}
