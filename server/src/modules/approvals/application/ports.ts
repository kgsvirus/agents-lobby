// Approvals application - persistence port (modules/approvals/application).
// The service owns the transaction order, classification and refusal mapping;
// the store only moves rows. `transaction` begins IMMEDIATE.
import type { Capability } from '../../tasks/domain/capabilities.js';
import type {
  ApprovalRecord,
  ApprovalTask,
  AuthorizationRecord,
  BypassKind,
  Decision,
} from '../domain/approval.js';

export interface NewApproval {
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
}

/** The verdict fields the approval citation reads (Workflow 1:1 T4). */
export interface VerdictCitation {
  id: number;
  taskId: number;
  revision: number;
  implementationRefNorm: string;
  decision: 'pass' | 'fail';
}

export interface ApprovalVerdicts {
  findById(id: number): VerdictCitation | null;
  hasFailedVerdict(taskId: number, revision: number, implementationRefNorm: string): boolean;
}

export interface NewAuthorization {
  taskId: number;
  revision: number;
  implementationRef: string | null;
  implementationRefNorm: string;
  authorizedBoss: string;
  reason: string;
  authorizedBy: string;
  authorizedAt: string;
  expiresAt: string;
}

export interface ApprovalStore {
  transaction<T>(fn: () => T): T;
  /** The database clock; every persisted terminal/expiry decision uses it. */
  now(): string;
  task(id: number): ApprovalTask | null;
  latestForPair(taskId: number, revision: number, implementationRefNorm: string): ApprovalRecord | null;
  latestOverall(taskId: number): ApprovalRecord | null;
  approvalsOf(taskId: number): ApprovalRecord[];
  authorizationsOf(taskId: number): AuthorizationRecord[];
  findAuthorization(id: number): AuthorizationRecord | null;
  /** The pair's live (terminal_kind NULL) row, expired or not. */
  latestLiveAuthorization(
    taskId: number,
    revision: number,
    implementationRefNorm: string,
  ): AuthorizationRecord | null;
  insertApproval(input: NewApproval): ApprovalRecord;
  insertAuthorization(input: NewAuthorization): AuthorizationRecord;
  /** T7 clock-bound supersession of an expired live row (DB clock). */
  supersede(id: number): number;
  /** Conditional consume (DB clock); returns the number of changed rows. */
  consumeAuthorization(input: {
    id: number;
    taskId: number;
    revision: number;
    implementationRefNorm: string;
    authorizedBoss: string;
    approvalId: number;
  }): number;
  /** Conditional revoke (DB clock); returns the number of changed rows. */
  revokeAuthorization(input: { id: number; taskId: number; revokedBy: string }): number;
  roles(): Record<string, readonly Capability[]>;
}
