import { describe, expect, it } from 'vitest';
import { STATUSES, isStatus, statusIndex } from '../src/modules/tasks/domain/statuses.js';
import { PHASES, isPhase } from '../src/modules/tasks/domain/phases.js';
import { CAPABILITIES } from '../src/modules/tasks/domain/capabilities.js';
import {
  createsCycle, gateSatisfied, isForwardMove, unsatisfiedGates,
} from '../src/modules/tasks/domain/gates.js';
import { capabilitiesOf } from '../src/modules/tasks/application/caller.js';

describe('task domain vocabulary', () => {
  it('orders the six statuses and rejects unknown ones', () => {
    expect(STATUSES).toEqual(['To do', 'On-going', 'Ready for testing', 'Testing', 'For approval', 'Done']);
    expect(statusIndex('Testing')).toBe(3);
    expect(isStatus('Done')).toBe(true);
    expect(isStatus('done')).toBe(false);
  });

  it('has eight phases and bounds the index', () => {
    expect(PHASES).toHaveLength(8);
    expect(PHASES[7]).toBe('Maintenance');
    expect(isPhase(0)).toBe(true);
    expect(isPhase(8)).toBe(false);
    expect(isPhase(-1)).toBe(false);
  });

  it('lists the nine capabilities', () => {
    expect(CAPABILITIES).toEqual([
      'read',
      'create',
      'update',
      'assign',
      'claim',
      'move',
      'comment',
      'plan',
      'approve',
    ]);
  });
});

describe('task dependency gates', () => {
  it('is satisfied at or past the gate status', () => {
    expect(gateSatisfied('Testing', 'Testing')).toBe(true);
    expect(gateSatisfied('For approval', 'Testing')).toBe(true);
    expect(gateSatisfied('Done', 'Testing')).toBe(true);
    expect(gateSatisfied('On-going', 'Testing')).toBe(false);
  });

  it('reports every unsatisfied gate', () => {
    const gates = [
      { dependsOnTaskId: 1, gateStatus: 'Testing' as const, parentStatus: 'On-going' as const },
      { dependsOnTaskId: 2, gateStatus: 'Done' as const, parentStatus: 'Done' as const },
      { dependsOnTaskId: 3, gateStatus: 'For approval' as const, parentStatus: 'Testing' as const },
    ];
    expect(unsatisfiedGates(gates).map((g) => g.dependsOnTaskId)).toEqual([1, 3]);
  });

  it('gates forward moves only', () => {
    expect(isForwardMove('On-going', 'Testing')).toBe(true);
    expect(isForwardMove('Testing', 'Testing')).toBe(false);
    expect(isForwardMove('Testing', 'To do')).toBe(false);
  });

  it('detects a cycle when the new parent already depends on the task', () => {
    const graph: Record<number, number[]> = { 1: [], 2: [1], 3: [2] };
    const parentsOf = (id: number) => graph[id] ?? [];
    expect(createsCycle(1, 3, parentsOf)).toBe(true); // 3 -> 2 -> 1
    expect(createsCycle(1, 2, parentsOf)).toBe(true); // 2 -> 1
    expect(createsCycle(3, 1, parentsOf)).toBe(false); // 1 has no parents
    expect(createsCycle(1, 1, parentsOf)).toBe(true); // self
  });
});

describe('capability resolution', () => {
  const matrix = { developer: ['read', 'move'] } as const;

  it('fails closed for an agent with no role', () => {
    expect(
      capabilitiesOf({ name: 'dev', kind: 'agent', role: null }, matrix).size,
    ).toBe(0);
  });

  it('fails closed for an agent with an unknown role', () => {
    expect(
      capabilitiesOf({ name: 'dev', kind: 'agent', role: 'ghost' }, matrix).size,
    ).toBe(0);
    expect(
      capabilitiesOf({ name: 'dev', kind: 'agent', role: 'toString' }, matrix).size,
    ).toBe(0);
  });
});
