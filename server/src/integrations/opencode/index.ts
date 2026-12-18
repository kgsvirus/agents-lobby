// OpenCode integration - the stable internal agent interface (integrations/opencode/index.ts).
//
// Phase 4's composition root imports ONLY this module. Its public surface is
// the factory, the protocol-neutral port interfaces, the neutral event/session
// types, the neutral config/integration types, the documented split point
// (createSessionResolver - assessment A6), and the neutral error type
// (PortError). There are NO star exports: the client (effective
// serverUrl, raw request/stream), discovery and its override, client-backed
// factories, and the rich OpenCodeRequestError stay INTERNAL - reachable only
// by module path (the test seam in client.ts), never from this entry point.
// Errors from the ports are NEUTRAL (PortError.code + safe message); rich
// transport details are logged inside the adapter and never cross out.
// No Fastify, no drizzle, no routes.
import { createOpenCodeClient } from './client.js';
import { createEventStream, type OpenCodeEventStream } from './events.js';
import { createPromptPort, type OpenCodePromptPort } from './prompts.js';
import { createSessionsPort, type OpenCodeSessionsPort } from './sessions.js';
import { createUsagePort, type OpenCodeUsagePort } from './usage.js';

// Neutral event/session contract types (Phase 4 implements resolvers with these).
export type { NormalizedEvent, SessionResolution, SessionResolver, SessionRole } from './events.js';
// The port interfaces.
export type { OpenCodeEventStream } from './events.js';
export type { OpenCodePromptPort } from './prompts.js';
export type { OpenCodeSessionSummary, OpenCodeSessionsPort } from './sessions.js';
// Usage audit port types (metrics; the full-paging read, not presence).
export type {
  OpenCodeMessageUsage,
  OpenCodeModelRates,
  OpenCodeTokenCounts,
  OpenCodeUsagePort,
  OpenCodeUsageSession,
  OpenCodeUsageSessionWindow,
} from './usage.js';
// The adapter's DOCUMENTED SPLIT POINT (assessment A6), exported consciously so
// the composition root and the chat application consume ONLY this entry surface
// (no module-path reach-ins): createSessionResolver wires the per-event-line
// session→domain-actor mapping. The AST surface guard's whitelist
// (test/opencode-client.test.ts) was reduced to this name; nothing
// protocol-specific crosses with it.
export { createSessionResolver } from './sessions.js';
// Neutral error contract (see errors.ts): code + safe message only.
export { PortError } from './errors.js';
export type { PortErrorCode } from './errors.js';

/** Plain config the caller may inject (assessment §6): ONLY the fallback URL
 *  and timeout - the effective server-URL discovery and all transport options
 *  stay inside the adapter. Validated by client.ts's zod schema at the seam. */
export interface OpenCodeIntegrationConfig {
  /** Optional fallback OpenCode server URL (a plain configured value, e.g.
   *  `LOBBY_OPENCODE_SERVER_URL` / `agents.json` `serverUrl`). */
  readonly fallbackServerUrl?: string | null;
  /** Upstream request timeout in ms (decision 4). Default 30 000. */
  readonly timeoutMs?: number;
}

export interface OpenCodeIntegration {
  readonly events: OpenCodeEventStream;
  readonly prompts: OpenCodePromptPort;
  /** Presence probe (ACM). Optional so a test double that predates it stays
   *  constructible; an absent port is reported as presence "unknown". */
  readonly sessions?: OpenCodeSessionsPort;
  /** Usage audit port (metrics). Optional so a test double that predates it
   *  stays constructible. */
  readonly usage?: OpenCodeUsagePort;
}

/** Composition for Phase 4: resolves the effective server URL once (discovery
 *  + fallback, both internal to client.ts), then exposes ONLY the protocol-
 *  neutral ports over it. The sink is wired by the caller via
 *  `events.subscribe(handler, resolveSession)` - a plain injectable callback,
 *  NOT a route. The single `config` parameter (arity 1) is deliberate: no
 *  options object, no discovery override. */
export function createOpenCodeIntegration(config: OpenCodeIntegrationConfig): OpenCodeIntegration {
  const client = createOpenCodeClient(config);
  return {
    events: createEventStream(client),
    prompts: createPromptPort(client),
    sessions: createSessionsPort(client),
    usage: createUsagePort(client),
  };
}


