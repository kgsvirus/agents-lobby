import { describe, expect, it } from 'vitest';
import {
  assertTransition,
  deliveryKey,
  projectDeliveryState,
  resolutionAuthorization,
  resolutionOutcome,
  requiresReason,
  type Resolution,
  type TransportState,
} from '../src/modules/coordination/domain/delivery.js';

describe('coordination delivery domain', () => {
  it('builds a per-session key and an archive key', () => {
    expect(deliveryKey(42, 'ses_abc')).toBe('42:ses_abc');
    expect(deliveryKey(42, null)).toBe('42:archive');
  });

  it('accepts the approved transitions', () => {
    const allowed: Array<[TransportState, TransportState]> = [
      ['created', 'sending'],
      ['created', 'cancelled'],
      ['created', 'superseded'],
      ['sending', 'accepted'],
      ['sending', 'failed'],
      ['sending', 'outcome_unknown'],
      ['failed', 'created'],
      ['failed', 'dead'],
      ['accepted', 'inbox'],
      ['accepted', 'expired'],
      ['expired', 'inbox'],
      ['expired', 'created'],
      ['outcome_unknown', 'inbox'],
      ['outcome_unknown', 'accepted'],
      ['outcome_unknown', 'failed'],
      ['outcome_unknown', 'dead'],
      ['outcome_unknown', 'created'],
      ['dead', 'created'],
      ['accepted', 'cancelled'],
      ['inbox', 'cancelled'],
      ['inbox', 'superseded'],
    ];
    for (const [from, to] of allowed) expect(() => assertTransition(from, to)).not.toThrow();
  });

  it('rejects transitions that would hide an uncertain or accepted prompt', () => {
    const denied: Array<[TransportState, TransportState]> = [
      ['sending', 'created'],
      ['outcome_unknown', 'sending'],
      ['accepted', 'created'],
      ['inbox', 'failed'],
      ['dead', 'accepted'],
      ['expired', 'failed'],
      ['cancelled', 'created'],
      ['superseded', 'created'],
      // Archive rows are inserted directly as accepted; created -> accepted is
      // not a general transition.
      ['created', 'accepted'],
    ];
    for (const [from, to] of denied) expect(() => assertTransition(from, to)).toThrow();
  });

  it('projects all success to 1, all non-success to 2, mixed to 3, pending to 0', () => {
    expect(projectDeliveryState(['accepted', 'inbox', 'expired'])).toBe(1);
    expect(projectDeliveryState(['failed', 'dead', 'cancelled', 'superseded'])).toBe(2);
    expect(projectDeliveryState(['accepted', 'failed'])).toBe(3);
    expect(projectDeliveryState(['accepted', 'created'])).toBe(0);
    expect(projectDeliveryState(['sending'])).toBe(0);
    expect(projectDeliveryState(['outcome_unknown'])).toBe(0);
    expect(projectDeliveryState([])).toBe(2);
  });

  it('keeps the 1 projection sticky when a later delivery expires', () => {
    expect(projectDeliveryState(['accepted', 'expired'], 1)).toBe(1);
    expect(projectDeliveryState(['accepted', 'dead'], 1)).toBe(1);
    expect(projectDeliveryState(['accepted', 'dead'], 3)).toBe(3);
  });

  it('maps the allowed resolution matrix and rejects every other pair', () => {
    expect(resolutionOutcome('accepted', 'inbox_event')).toEqual({ state: 'inbox', confidence: 'observed' });
    expect(resolutionOutcome('accepted', 'session_row')).toEqual({ state: 'accepted', confidence: 'estimated' });
    expect(resolutionOutcome('failed', 'port_refusal')).toEqual({ state: 'failed', confidence: 'observed' });
    expect(resolutionOutcome('dead', 'no_evidence')).toEqual({ state: 'dead', confidence: 'estimated' });
    expect(resolutionOutcome('unknown', 'human_investigation')).toEqual({ state: 'outcome_unknown', confidence: 'estimated' });
    expect(resolutionOutcome('unknown', 'no_evidence')).toEqual({ state: 'outcome_unknown', confidence: 'estimated' });

    const invalid: Array<[Resolution, string]> = [
      ['accepted', 'port_refusal'],
      ['accepted', 'human_investigation'],
      ['accepted', 'no_evidence'],
      ['failed', 'inbox_event'],
      ['failed', 'session_row'],
      ['failed', 'human_investigation'],
      ['failed', 'no_evidence'],
      ['dead', 'inbox_event'],
      ['dead', 'session_row'],
      ['dead', 'port_refusal'],
      ['dead', 'human_investigation'],
      ['unknown', 'inbox_event'],
      ['unknown', 'session_row'],
      ['unknown', 'port_refusal'],
    ];
    for (const [resolution, evidence] of invalid) expect(resolutionOutcome(resolution, evidence)).toBeNull();
  });

  it('requires a reason only for dead and unknown resolutions', () => {
    expect(requiresReason('dead')).toBe(true);
    expect(requiresReason('unknown')).toBe(true);
    expect(requiresReason('accepted')).toBe(false);
    expect(requiresReason('failed')).toBe(false);
  });

  it('separates human-only pairs from human-or-automatic pairs', () => {
    expect(resolutionAuthorization('accepted', 'inbox_event')).toBe('human_or_automatic');
    expect(resolutionAuthorization('failed', 'port_refusal')).toBe('human_or_automatic');
    expect(resolutionAuthorization('accepted', 'session_row')).toBe('human');
    expect(resolutionAuthorization('dead', 'no_evidence')).toBe('human');
    expect(resolutionAuthorization('unknown', 'human_investigation')).toBe('human');
    expect(resolutionAuthorization('unknown', 'no_evidence')).toBe('human');
    expect(resolutionAuthorization('accepted', 'no_evidence')).toBeNull();
  });
});
