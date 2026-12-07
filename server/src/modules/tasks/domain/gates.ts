import { statusIndex, type Status } from './statuses.js';

export interface Gate {
  dependsOnTaskId: number;
  gateStatus: Status;
  parentStatus: Status;
}

// shortcut: assumes statuses stay one ordered line; replace with explicit transition rules when statuses become parallel lanes.
export function gateSatisfied(parentStatus: Status, gateStatus: Status): boolean {
  return statusIndex(parentStatus) >= statusIndex(gateStatus);
}

export function unsatisfiedGates(gates: readonly Gate[]): Gate[] {
  return gates.filter((gate) => !gateSatisfied(gate.parentStatus, gate.gateStatus));
}

export function isForwardMove(from: Status, to: Status): boolean {
  return statusIndex(to) > statusIndex(from);
}

export function createsCycle(
  taskId: number,
  newParentId: number,
  parentsOf: (id: number) => readonly number[],
): boolean {
  const queue = [newParentId];
  const visited = new Set<number>();

  for (let i = 0; i < queue.length; i++) {
    const current = queue[i]!;
    if (current === taskId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    queue.push(...parentsOf(current));
  }

  return false;
}
