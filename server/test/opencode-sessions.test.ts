// OpenCode session resolver tests (bridge.mjs:160-165 port).
import { describe, expect, it } from 'vitest';
import { createSessionResolver } from '../src/integrations/opencode/sessions.js';

describe('createSessionResolver (bridge.mjs:160-165 port)', () => {
  const registry = {
    serverUrl: 'http://irrelevant',
    boss: { name: 'Boss', project: 'lobby', session: 'ses_boss' },
    agents: [
      { name: 'devx', project: 'p1', session: 'ses_dev' },
      { name: 'qa', project: 'p1', session: 'ses_qa' },
    ],
  };

  it('resolves the boss session to the fixed domain name "boss" (bridge.mjs:162,187)', () => {
    expect(createSessionResolver(() => registry)('ses_boss')).toEqual({ name: 'boss', role: 'boss' });
  });

  it('resolves agent sessions to their registry name', () => {
    expect(createSessionResolver(() => registry)('ses_dev')).toEqual({ name: 'devx', role: 'agent' });
    expect(createSessionResolver(() => registry)('ses_qa')).toEqual({ name: 'qa', role: 'agent' });
  });

  it('returns null for unknown sessions, invalid registries, and loader failures', () => {
    expect(createSessionResolver(() => registry)('ses_other')).toBeNull();
    expect(createSessionResolver(() => ({ boss: {}, agents: 'no' }))('ses_boss')).toBeNull();
    expect(createSessionResolver(() => { throw new Error('file gone'); })('ses_boss')).toBeNull();
  });

  it('boss wins when an agent entry carries the boss session id (bridge checks isBoss first)', () => {
    const shadowed = { boss: { session: 'ses_boss' }, agents: [{ name: 'imposter', session: 'ses_boss' }] };
    expect(createSessionResolver(() => shadowed)('ses_boss')).toEqual({ name: 'boss', role: 'boss' });
  });
});
