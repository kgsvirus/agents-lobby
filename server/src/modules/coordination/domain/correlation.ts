import { createHash } from 'node:crypto';
import type { Confidence, TransportState } from './delivery.js';

export type CorrelationEvidence = 'inbox_event' | 'session_row';

export type CorrelationState = 'unmatched' | 'matched' | 'ambiguous' | 'matched_normalized';

/**
 * A reconstructed row waits this long before backfill. A message younger than
 * two reconciliation sweeps may still be inside an active dispatch, so a pass
 * must not claim it. The age guard is a race reducer, not the correctness
 * mechanism: the send path also reuses an existing row on a unique conflict.
 */
export const RECONSTRUCTION_MIN_AGE_MS = 120_000;

/** Exact correlation key: sha256(session + "\n" + prompt text). */
export function correlationKey(sessionId: string, text: string): string {
  return createHash('sha256').update(`${sessionId}\n${text}`).digest('hex');
}

export function correlationConfidence(evidence: CorrelationEvidence): Confidence {
  return evidence === 'inbox_event' ? 'observed' : 'estimated';
}

/** Exactly one candidate advances; zero is unmatched; more than one is ambiguous. */
export function correlationDecision(candidateCount: number): CorrelationState {
  if (candidateCount === 0) return 'unmatched';
  if (candidateCount === 1) return 'matched';
  return 'ambiguous';
}

export function canCorrelate(state: TransportState): boolean {
  return state === 'accepted' || state === 'expired';
}

/**
 * Correlation window floor: the earlier of the delivery record time and the
 * message time. Reconstructed rows are stamped at reconcile time, so using the
 * record time alone would exclude the session row they exist to find.
 */
export function correlationWindowStart(recordedAt: string, messageTime: string | null): string {
  if (messageTime === null) return recordedAt;
  const recorded = Date.parse(recordedAt);
  const message = Date.parse(messageTime);
  if (Number.isNaN(recorded)) return messageTime;
  if (Number.isNaN(message)) return recordedAt;
  return message <= recorded ? messageTime : recordedAt;
}

/**
 * An inbox observation may only advance a delivery that existed before it, so a
 * replayed event cannot settle a newer delivery with identical prompt text. An
 * unusable timestamp fails closed.
 */
export function observationPrecedesDelivery(observedAt: string, floor: string): boolean {
  const observed = Date.parse(observedAt);
  const since = Date.parse(floor);
  if (Number.isNaN(observed) || Number.isNaN(since)) return false;
  return since <= observed;
}

/** Reconstructed transport state from the legacy message projection. */
export function reconstructedState(deliveryState: number, channel: 'session' | 'archive'): TransportState {
  if (channel === 'archive') return 'accepted';
  if (deliveryState === 1) return 'accepted';
  if (deliveryState === 2) return 'dead';
  return 'outcome_unknown';
}
