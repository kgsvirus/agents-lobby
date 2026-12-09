import { describe, expect, it } from 'vitest';
import {
  canCorrelate,
  correlationConfidence,
  correlationDecision,
  correlationKey,
  reconstructedState,
} from '../src/modules/coordination/domain/correlation.js';

describe('coordination correlation domain', () => {
  it('builds an exact session and prompt key', () => {
    const a = correlationKey('ses_a', 'Boss: hello');
    const b = correlationKey('ses_a', 'Boss: hello');
    const c = correlationKey('ses_b', 'Boss: hello');
    const d = correlationKey('ses_a', 'Boss: different');
    expect(a).toBe(b);
    expect(a).toHaveLength(64);
    expect(a).not.toBe(c);
    expect(a).not.toBe(d);
  });

  it('classifies zero, one and many candidates', () => {
    expect(correlationDecision(0)).toBe('unmatched');
    expect(correlationDecision(1)).toBe('matched');
    expect(correlationDecision(2)).toBe('ambiguous');
    expect(correlationDecision(5)).toBe('ambiguous');
  });

  it('marks inbox evidence observed and session-row evidence estimated', () => {
    expect(correlationConfidence('inbox_event')).toBe('observed');
    expect(correlationConfidence('session_row')).toBe('estimated');
  });

  it('only correlates accepted or expired deliveries', () => {
    expect(canCorrelate('accepted')).toBe(true);
    expect(canCorrelate('expired')).toBe(true);
    expect(canCorrelate('created')).toBe(false);
    expect(canCorrelate('sending')).toBe(false);
    expect(canCorrelate('inbox')).toBe(false);
    expect(canCorrelate('failed')).toBe(false);
    expect(canCorrelate('dead')).toBe(false);
  });

  it('reconstructs the legacy message state conservatively', () => {
    expect(reconstructedState(1, 'session')).toBe('accepted');
    expect(reconstructedState(2, 'session')).toBe('dead');
    expect(reconstructedState(3, 'session')).toBe('outcome_unknown');
    expect(reconstructedState(0, 'session')).toBe('outcome_unknown');
    expect(reconstructedState(0, 'archive')).toBe('accepted');
    expect(reconstructedState(2, 'archive')).toBe('accepted');
  });
});
