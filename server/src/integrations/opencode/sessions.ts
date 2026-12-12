// OpenCode integration - session-facing operations (integrations/opencode/sessions.ts).
//
// The session-handle -> domain-actor identity resolution the listener performs
// per event line (bridge.mjs:160-165).
import { z } from 'zod';
import type { OpenCodeHttpClient } from './client.js';
import { toPortError } from './errors.js';
import type { SessionResolver } from './events.js';

/** One live OpenCode session: the id plus the upstream's last update time.
 *  `updatedAt` is null when the upstream did not carry a usable timestamp. */
export interface OpenCodeSessionSummary {
  readonly id: string;
  readonly updatedAt: string | null;
}

/** Presence probe port (ACM). It never invents liveness: a rejected call is a
 *  probe error the caller renders as "unknown", not as offline or online. */
export interface OpenCodeSessionsPort {
  listSessions(): Promise<readonly OpenCodeSessionSummary[]>;
}

// GET /api/session shape at the trust boundary. Extra fields are ignored; a
// row without an id is not a usable session and fails the whole parse (the
// caller then reports "unknown" rather than guessing).
const sessionListSchema = z.array(
  z.looseObject({
    id: z.string().min(1),
    updatedAt: z.string().optional(),
    time: z.looseObject({ updated: z.number().optional() }).optional(),
  }),
);

export function createSessionsPort(client: OpenCodeHttpClient): OpenCodeSessionsPort {
  return {
    async listSessions() {
      try {
        const raw = await client.request('/api/session');
        const parsed = sessionListSchema.safeParse(raw);
        if (!parsed.success) throw new Error('session list response failed validation');
        return parsed.data.map((session) => ({
          id: session.id,
          updatedAt:
            session.updatedAt ??
            (session.time?.updated === undefined
              ? null
              : new Date(session.time.updated).toISOString()),
        }));
      } catch (err) {
        throw toPortError('session list', err);
      }
    },
  };
}

// Registry snapshot shape the bridge actually reads (agents.json; example
// agents.example.json; consumed at bridge.mjs:160-165). Extra fields are kept
// (loose) - the bridge never restricts the entry shape.
const registrySnapshotSchema = z.object({
  boss: z.looseObject({ session: z.string().min(1) }),
  agents: z.array(z.looseObject({ name: z.string().min(1), session: z.string().min(1) })),
});

/** Maps session handles to domain actor names, exactly as the bridge resolves
 *  sessions in its listener (bridge.mjs:160-165): the boss session wins first
 *  (name fixed to "boss" - the bridge uses the literal, not the registry entry),
 *  then agent sessions by their `session` id; anything else is unknown -> null
 *  (the bridge skips such events, bridge.mjs:165). A registry load/parse failure
 *  -> null for that event (the next event retries - matches the bridge, where a
 *  failed per-line registry read aborts the line and the stream reconnects). */
export function createSessionResolver(loadRegistry: () => unknown): SessionResolver {
  return (sessionId) => {
    let raw: unknown;
    try {
      raw = loadRegistry();
    } catch {
      return null;
    }
    const parsed = registrySnapshotSchema.safeParse(raw);
    if (!parsed.success) return null;
    if (sessionId === parsed.data.boss.session) return { name: 'boss', role: 'boss' };
    const agent = parsed.data.agents.find((a) => a.session === sessionId);
    return agent ? { name: agent.name, role: 'agent' } : null;
  };
}
