// Tasks application - caller capabilities (modules/tasks/application).
//
// A caller's role comes from its identity: the human and the boss resolve by
// name through the seeded matrix, an agent through the role the registry gave
// it. An unknown role or a role-less agent resolves to no capabilities at all
// (fail closed).
import { AppError } from '../../../shared/errors/index.js';
import type { Capability } from '../domain/capabilities.js';

export interface Caller {
  name: string;
  kind: 'human' | 'boss' | 'agent';
  role: string | null;
}

/** The matrix row a caller resolves through. Agents resolve only through the
 *  registry role (a role-less agent gets null, so it fails closed); humans and
 *  the boss carry their role on the identity (the open caller is named
 *  `local` but acts as the seeded `human` role). */
export function roleOfCaller(caller: Caller): string | null {
  return caller.kind === 'agent' ? caller.role : caller.role ?? caller.name;
}

export function capabilitiesOf(
  caller: Caller,
  matrix: Readonly<Record<string, readonly Capability[]>>,
): Set<Capability> {
  const role = roleOfCaller(caller);
  if (role === null || !Object.hasOwn(matrix, role)) return new Set();
  return new Set(matrix[role]);
}

export function requireCapability(
  caller: Caller,
  matrix: Readonly<Record<string, readonly Capability[]>>,
  needed: Capability,
): void {
  if (!capabilitiesOf(caller, matrix).has(needed)) {
    throw new AppError(403, 'missing_capability', `the ${needed} capability is required`, {
      capability: needed,
    });
  }
}

/** Settings are human-only: boss and agent callers never reach them. */
export function requireHuman(caller: Caller): void {
  if (caller.kind !== 'human') {
    throw new AppError(403, 'human_only', 'only the human may change settings');
  }
}
