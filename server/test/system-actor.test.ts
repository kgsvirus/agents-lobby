import { describe, expect, it } from 'vitest';
import {
  capabilitiesOf,
  requireCapability,
  requireProjectAccess,
  roleOfCaller,
  type Caller,
} from '../src/modules/tasks/application/caller.js';

const matrix = {
  system: ['read', 'comment'],
  human: ['read', 'comment', 'create', 'update', 'assign', 'move'],
} as const;

const system: Caller = { name: 'system', kind: 'system', role: 'system', projects: null };

describe('system actor', () => {
  it('resolves through the system role', () => {
    expect(roleOfCaller(system)).toBe('system');
    expect([...capabilitiesOf(system, matrix)].sort()).toEqual(['comment', 'read']);
  });

  it('is global for project access but keeps the capability limits', () => {
    expect(() => requireProjectAccess(system, 'AnyProject')).not.toThrow();
    expect(() => requireCapability(system, matrix, 'read')).not.toThrow();
    expect(() => requireCapability(system, matrix, 'comment')).not.toThrow();
    expect(() => requireCapability(system, matrix, 'assign')).toThrow();
    expect(() => requireCapability(system, matrix, 'move')).toThrow();
    expect(() => requireCapability(system, matrix, 'create')).toThrow();
  });
});
