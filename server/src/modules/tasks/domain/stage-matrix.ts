// Workflow 1:1 - the transition matrix as data (spec section 6/7).
//
// ONE typed table is the only place a transition is declared. The move gate,
// the meta export and the board read it; nothing else may hard-code a
// transition. The table is keyed on (phase, type): today no profile narrows by
// phase, so every phase shares its profile's set - the lookup exists so a later
// narrowing is data, not code.
import { PHASES } from './phases.js';
import { STATUSES, statusIndex, type Status } from './statuses.js';

export type ProfileName = 'code' | 'docs' | 'ops';

/** The owning role a stage names; null where the stage has no single owner. */
export type StageRole =
  | 'scrum-master'
  | 'developer'
  | 'qa-reviewer'
  | 'product-architect'
  | 'devops-maintainer'
  | null;

/** A role that can hold a stage (the non-null half of StageRole). */
export type Role = Exclude<StageRole, null>;

/** What a transition must leave behind (spec 6). */
export type EvidenceKind =
  | 'implementation_ref'
  | 'verification_output'
  | 'deploy_evidence'
  | 'verdict'
  | 'approval';

export type StageRefusal = 'stage_skipped' | 'stage_not_allowed';

/** Item type -> profile. Every type planning meta can emit, plus the declared
 *  future ones, so adding a type to the vocabulary never needs code here. */
export const PROFILES: Readonly<Record<string, ProfileName>> = {
  feature: 'code',
  bug: 'code',
  chore: 'code',
  research: 'docs',
  docs: 'docs',
  planning: 'docs',
  ops: 'ops',
  deploy: 'ops',
};

/** TEMPORARY (plan T6): a task carries no item type before the merge, so the gate
 *  uses this profile for every task. T6 replaces it with the merged item's type.
 *  Until then docs/planning tasks walk Ready for testing and Testing too. */
export const TASK_PROFILE_PENDING_T6: ProfileName = 'code';

/** The role that implements each profile (spec 6). The drift test derives every
 *  handoff direction from this table; no hand-declared pair list is allowed. */
export const IMPLEMENTING_ROLES: Readonly<Record<ProfileName, Role>> = {
  code: 'developer',
  docs: 'product-architect',
  ops: 'devops-maintainer',
};

/** null for an unknown type: the caller refuses, never guesses a profile. */
export function profileFor(type: string): ProfileName | null {
  return PROFILES[type] ?? null;
}

interface Transition {
  readonly from: Status;
  readonly to: Status;
  readonly ownerRole: StageRole;
  readonly evidence: readonly EvidenceKind[];
  /** The resulting phase, or omitted when the transition keeps the phase. */
  readonly phase?: number;
}

/** The declared transitions per profile. Forward edges follow spec 6. Backward
 *  edges are the ones the product already has: a rejection (For approval ->
 *  On-going), a failed test (Testing -> On-going), the scrum-master's
 *  unschedule (any pre-Done stage -> To do) and the reopen of a Done item. */
const TRANSITIONS: Readonly<Record<ProfileName, readonly Transition[]>> = {
  code: [
    { from: 'To do', to: 'On-going', ownerRole: null, evidence: [] },
    // Declared so the approval gate decides: task #59 keeps To do -> Done on
    // approval_required, so the matrix must not pre-empt it with stage_skipped.
    { from: 'To do', to: 'Done', ownerRole: null, evidence: ['approval'] },
    // The existing reopen flow: a Done item can be reopened to On-going (the
    // reporting reopen-wait metric depends on it).
    { from: 'Done', to: 'On-going', ownerRole: null, evidence: [] },
    {
      from: 'On-going',
      to: 'Ready for testing',
      ownerRole: 'qa-reviewer',
      evidence: ['implementation_ref', 'verification_output'],
      phase: 5,
    },
    { from: 'Ready for testing', to: 'Testing', ownerRole: 'qa-reviewer', evidence: [] },
    { from: 'Testing', to: 'For approval', ownerRole: null, evidence: ['verdict'] },
    { from: 'For approval', to: 'Done', ownerRole: null, evidence: ['approval'] },
    // The two backward forms the spec names.
    { from: 'Testing', to: 'On-going', ownerRole: null, evidence: ['verdict'] },
    { from: 'For approval', to: 'On-going', ownerRole: null, evidence: ['verdict'] },
    { from: 'On-going', to: 'To do', ownerRole: 'scrum-master', evidence: [] },
    { from: 'Ready for testing', to: 'To do', ownerRole: 'scrum-master', evidence: [] },
    { from: 'Testing', to: 'To do', ownerRole: 'scrum-master', evidence: [] },
    { from: 'For approval', to: 'To do', ownerRole: 'scrum-master', evidence: [] },
  ],
  docs: [
    { from: 'To do', to: 'On-going', ownerRole: null, evidence: [] },
    { from: 'To do', to: 'Done', ownerRole: null, evidence: ['approval'] },
    // The existing reopen flow: a Done item can be reopened to On-going (the
    // reporting reopen-wait metric depends on it).
    { from: 'Done', to: 'On-going', ownerRole: null, evidence: [] },
    {
      from: 'On-going',
      to: 'For approval',
      ownerRole: null,
      evidence: ['implementation_ref'],
    },
    { from: 'For approval', to: 'Done', ownerRole: null, evidence: ['approval'] },
    { from: 'For approval', to: 'On-going', ownerRole: null, evidence: ['verdict'] },
    { from: 'On-going', to: 'To do', ownerRole: 'scrum-master', evidence: [] },
    { from: 'For approval', to: 'To do', ownerRole: 'scrum-master', evidence: [] },
  ],
  ops: [
    { from: 'To do', to: 'On-going', ownerRole: null, evidence: [] },
    { from: 'To do', to: 'Done', ownerRole: null, evidence: ['approval'] },
    // The existing reopen flow: a Done item can be reopened to On-going (the
    // reporting reopen-wait metric depends on it).
    { from: 'Done', to: 'On-going', ownerRole: null, evidence: [] },
    {
      from: 'On-going',
      to: 'Ready for testing',
      ownerRole: 'qa-reviewer',
      evidence: ['implementation_ref', 'deploy_evidence'],
      phase: 5,
    },
    { from: 'Ready for testing', to: 'Testing', ownerRole: 'qa-reviewer', evidence: [] },
    { from: 'Testing', to: 'For approval', ownerRole: null, evidence: ['verdict'] },
    { from: 'For approval', to: 'Done', ownerRole: null, evidence: ['approval'] },
    { from: 'Testing', to: 'On-going', ownerRole: null, evidence: ['verdict'] },
    { from: 'For approval', to: 'On-going', ownerRole: null, evidence: ['verdict'] },
    { from: 'On-going', to: 'To do', ownerRole: 'scrum-master', evidence: [] },
    { from: 'Ready for testing', to: 'To do', ownerRole: 'scrum-master', evidence: [] },
    { from: 'Testing', to: 'To do', ownerRole: 'scrum-master', evidence: [] },
    { from: 'For approval', to: 'To do', ownerRole: 'scrum-master', evidence: [] },
  ],
};

/** The stages a profile declares, in walk order. A stage missing here does not
 *  exist for the profile (it is not merely skipped). */
const STAGES: Readonly<Record<ProfileName, readonly Status[]>> = {
  code: ['To do', 'On-going', 'Ready for testing', 'Testing', 'For approval', 'Done'],
  docs: ['To do', 'On-going', 'For approval', 'Done'],
  ops: ['To do', 'On-going', 'Ready for testing', 'Testing', 'For approval', 'Done'],
};

function transitionOf(
  profile: ProfileName,
  from: Status,
  to: Status,
): Transition | undefined {
  return TRANSITIONS[profile].find((entry) => entry.from === from && entry.to === to);
}

/** Why a move is refused, or null when it is allowed. Same-status moves are
 *  never refused here. An unknown profile is not allowed at all. */
export function refusalFor(
  profile: ProfileName | null,
  phase: number,
  from: Status,
  to: Status,
): StageRefusal | null {
  void phase; // part of the key; no profile narrows by phase yet
  if (profile === null) return 'stage_not_allowed';
  if (from === to) return null;
  const stages = STAGES[profile];
  if (!stages.includes(from) || !stages.includes(to)) return 'stage_not_allowed';
  if (transitionOf(profile, from, to) !== undefined) return null;
  // Both stages exist and the edge is not declared: a forward jump skips one.
  const forward = statusIndex(to) > statusIndex(from);
  return forward ? 'stage_skipped' : 'stage_not_allowed';
}

export function allowedTransitions(
  profile: ProfileName | null,
  phase: number,
  from: Status,
  to: Status,
): boolean {
  return refusalFor(profile, phase, from, to) === null;
}

/** The role that owns a stage. On-going is "whoever is doing the work now" and
 *  For approval is an unowned gate, so both answer null. */
export function ownerRoleFor(profile: ProfileName, status: Status): StageRole {
  void profile;
  if (status === 'Ready for testing' || status === 'Testing') return 'qa-reviewer';
  if (status === 'To do') return 'scrum-master';
  return null;
}

export function stageEvidence(
  profile: ProfileName,
  from: Status,
  to: Status,
): readonly EvidenceKind[] {
  return transitionOf(profile, from, to)?.evidence ?? [];
}

/** The phase a declared transition leaves the item in, or null when unchanged. */
export function nextPhase(
  profile: ProfileName,
  from: Status,
  to: Status,
): number | null {
  return transitionOf(profile, from, to)?.phase ?? null;
}

/** The role that holds a stage while the item is there, for message handoffs.
 *  For approval is unowned (spec 5) but read by QA, so it is the QA handoff
 *  target; Done keeps no new owner. */
function stageHolder(profile: ProfileName, status: Status): Role | null {
  if (status === 'On-going') return IMPLEMENTING_ROLES[profile];
  if (status === 'For approval') return 'qa-reviewer';
  return ownerRoleFor(profile, status);
}

/** Every role-to-role handoff the MATRIX implies, derived from the implementing
 *  role per profile and the declared transitions (never a pair list). */
export function handoffPairs(): ReadonlyArray<readonly [Role, Role]> {
  const pairs: Array<readonly [Role, Role]> = [];
  const seen = new Set<string>();
  const add = (from: Role | null, to: Role | null): void => {
    if (from === null || to === null || from === to) return;
    const key = `${from}|${to}`;
    if (seen.has(key)) return;
    seen.add(key);
    pairs.push([from, to]);
  };
  for (const profile of Object.keys(IMPLEMENTING_ROLES) as ProfileName[]) {
    for (const transition of TRANSITIONS[profile]) {
      add(
        stageHolder(profile, transition.from),
        transition.ownerRole ?? stageHolder(profile, transition.to),
      );
    }
  }
  return pairs;
}

export interface StageTableEntry {
  type: string;
  profile: ProfileName;
  phase: number;
  transitions: Array<{
    from: Status;
    to: Status;
    ownerRole: StageRole;
    evidence: EvidenceKind[];
  }>;
}

/** One entry per (type, phase) for GET /api/tasks/meta. */
export function stageTable(): StageTableEntry[] {
  const table: StageTableEntry[] = [];
  for (const [type, profile] of Object.entries(PROFILES)) {
    for (const phase of PHASES.map((_, index) => index)) {
      table.push({
        type,
        profile,
        phase,
        transitions: TRANSITIONS[profile].map((entry) => ({
          from: entry.from,
          to: entry.to,
          ownerRole: entry.ownerRole,
          evidence: [...entry.evidence],
        })),
      });
    }
  }
  return table;
}

/** Every status the vocabulary knows, for callers that iterate stages. */
export const MATRIX_STATUSES: readonly Status[] = STATUSES;
