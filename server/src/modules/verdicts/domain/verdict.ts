// Verdicts domain (modules/verdicts/domain). A verdict is append-only and
// bound to the exact task pair (revision, implementation_ref_norm).

export const VERDICT_DECISIONS = ['pass', 'fail'] as const;
export type VerdictDecision = (typeof VERDICT_DECISIONS)[number];

export interface VerdictCriterion {
  criterion: string;
  passed: boolean;
  evidence: string;
}

export interface VerdictRecord {
  id: number;
  taskId: number;
  revision: number;
  implementationRef: string | null;
  implementationRefNorm: string;
  decision: VerdictDecision;
  criteria: VerdictCriterion[];
  notes: string | null;
  actor: string;
  actorKind: string;
  ts: string;
}

export interface NewVerdict {
  taskId: number;
  revision: number;
  implementationRef: string | null;
  implementationRefNorm: string;
  decision: VerdictDecision;
  criteria: VerdictCriterion[];
  notes: string | null;
  actor: string;
  actorKind: string;
}
