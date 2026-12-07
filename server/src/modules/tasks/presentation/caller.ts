// Tasks presentation - caller resolution (modules/tasks/presentation).
//
// Mirrors chat's three auth modes: identity (bearer principal or browser
// cookie, mandatory), shared-token (the configured token is the human) and
// open (no principal: the local operator is the human). The credentials are
// checked by the existing middleware; this file only maps the result to the
// task-domain Caller, taking an agent's role from the registry.
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Principal } from '../../../infrastructure/config/index.js';
import { bearerCheck } from '../../../api/middleware/auth.js';
import { requireCredential } from '../../../api/middleware/peer-auth.js';
import type { SessionStore } from '../../../api/middleware/session.js';
import type { Caller } from '../application/caller.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by callerHook before any tasks route handler runs. */
    caller?: Caller;
  }
}

export interface CallerHookOptions {
  /** Token -> principal map. Undefined = the server is not in identity mode. */
  readonly principals?: ReadonlyMap<string, Principal>;
  /** Required alongside `principals`; without it identity mode would fail open. */
  readonly sessions?: SessionStore;
  /** The shared token. Undefined = the server is not in shared-token mode. */
  readonly authToken?: string;
  /** Agent role from the registry (first entry with that name). */
  readonly roleOf: (name: string) => string | null;
}

function toCaller(principal: Principal, roleOf: (name: string) => string | null): Caller {
  return {
    name: principal.name,
    kind: principal.kind,
    role: principal.kind === 'agent' ? roleOf(principal.name) : principal.name,
  };
}

export function callerHook(
  opts: CallerHookOptions,
): (request: FastifyRequest, reply: FastifyReply) => Promise<void> {
  if (opts.principals !== undefined) {
    const sessions = opts.sessions;
    if (sessions === undefined) {
      // Refuse to build instead of running every task route without a caller.
      throw new Error('callerHook: sessions are required when principals are configured');
    }
    const credential = requireCredential(opts.principals, sessions);
    return async (request, reply) => {
      await credential(request, reply);
      request.caller = toCaller(request.principal as Principal, opts.roleOf);
    };
  }
  if (opts.authToken !== undefined) {
    const sharedToken = bearerCheck(opts.authToken);
    return async (request, reply) => {
      await sharedToken(request, reply);
      request.caller = { name: 'human', kind: 'human', role: 'human' };
    };
  }
  return async (request) => {
    request.caller = { name: 'local', kind: 'human', role: 'human' };
  };
}
