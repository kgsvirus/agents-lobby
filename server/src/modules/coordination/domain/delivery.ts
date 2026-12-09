export const TRANSPORT_STATES = [
  'created',
  'sending',
  'accepted',
  'inbox',
  'failed',
  'outcome_unknown',
  'expired',
  'cancelled',
  'superseded',
  'dead',
] as const;

export type TransportState = (typeof TRANSPORT_STATES)[number];

export const CONFIDENCES = ['observed', 'estimated', 'reported'] as const;
export type Confidence = (typeof CONFIDENCES)[number];

export const CHANNELS = ['session', 'notice', 'archive'] as const;
export type Channel = (typeof CHANNELS)[number];

export const RESOLUTIONS = ['accepted', 'failed', 'dead', 'unknown'] as const;
export type Resolution = (typeof RESOLUTIONS)[number];

export const EVIDENCE_SOURCES = [
  'inbox_event',
  'session_row',
  'port_refusal',
  'human_investigation',
  'no_evidence',
] as const;
export type EvidenceSource = (typeof EVIDENCE_SOURCES)[number];

export const DEAD_CAUSES = ['attempt_cap', 'human_no_evidence'] as const;
export type DeadCause = (typeof DEAD_CAUSES)[number];

/** One delivery per message and prompted session; archive has no session. */
export function deliveryKey(messageId: number, recipientSession: string | null): string {
  return recipientSession === null ? `${messageId}:archive` : `${messageId}:${recipientSession}`;
}

const TRANSITIONS: Readonly<Record<TransportState, readonly TransportState[]>> = {
  created: ['sending', 'cancelled', 'superseded'],
  sending: ['accepted', 'failed', 'outcome_unknown', 'cancelled', 'superseded'],
  accepted: ['inbox', 'expired', 'cancelled', 'superseded'],
  inbox: ['cancelled', 'superseded'],
  failed: ['created', 'dead'],
  outcome_unknown: ['inbox', 'accepted', 'failed', 'dead', 'created'],
  expired: ['inbox', 'created'],
  cancelled: [],
  superseded: [],
  dead: ['created'],
};

/** Throws when a transition would hide an uncertain or accepted prompt. */
export function assertTransition(from: TransportState, to: TransportState): void {
  if (!TRANSITIONS[from].includes(to)) {
    throw new Error(`invalid delivery transition: ${from} -> ${to}`);
  }
}

const SUCCESS = new Set<TransportState>(['accepted', 'inbox', 'expired']);
const NON_SUCCESS = new Set<TransportState>(['failed', 'dead', 'cancelled', 'superseded']);
const PENDING = new Set<TransportState>(['created', 'sending', 'outcome_unknown']);

/**
 * Compatibility projection. The per-recipient rows are authoritative; this is
 * only the message summary. `1` is sticky: once every intended delivery was
 * accepted, later observation/bookkeeping never demotes it.
 */
export function projectDeliveryState(
  states: readonly TransportState[],
  previous?: number,
): 0 | 1 | 2 | 3 {
  if (previous === 1) return 1;
  if (states.length === 0) return 2;
  if (states.some((state) => PENDING.has(state))) return 0;
  const success = states.filter((state) => SUCCESS.has(state)).length;
  const nonSuccess = states.filter((state) => NON_SUCCESS.has(state)).length;
  if (success === states.length) return 1;
  if (nonSuccess === states.length) return 2;
  return 3;
}

export interface ResolutionOutcome {
  readonly state: TransportState;
  readonly confidence: Confidence;
}

/** The six allowed (resolution, evidence) pairs; every other pair is invalid. */
export function resolutionOutcome(
  resolution: Resolution,
  evidence: EvidenceSource,
): ResolutionOutcome | null {
  if (resolution === 'accepted' && evidence === 'inbox_event') {
    return { state: 'inbox', confidence: 'observed' };
  }
  if (resolution === 'accepted' && evidence === 'session_row') {
    return { state: 'accepted', confidence: 'estimated' };
  }
  if (resolution === 'failed' && evidence === 'port_refusal') {
    return { state: 'failed', confidence: 'observed' };
  }
  if (resolution === 'dead' && evidence === 'no_evidence') {
    return { state: 'dead', confidence: 'estimated' };
  }
  if (
    resolution === 'unknown' &&
    (evidence === 'human_investigation' || evidence === 'no_evidence')
  ) {
    return { state: 'outcome_unknown', confidence: 'estimated' };
  }
  return null;
}

export function requiresReason(resolution: Resolution): boolean {
  return resolution === 'dead' || resolution === 'unknown';
}

export type ResolutionAuthorization = 'human' | 'human_or_automatic';

/** Human-only pairs are the manual session-row, dead and unknown resolutions. */
export function resolutionAuthorization(
  resolution: Resolution,
  evidence: EvidenceSource,
): ResolutionAuthorization | null {
  if (resolutionOutcome(resolution, evidence) === null) return null;
  if (
    (resolution === 'accepted' && evidence === 'session_row') ||
    resolution === 'dead' ||
    resolution === 'unknown'
  ) {
    return 'human';
  }
  return 'human_or_automatic';
}
