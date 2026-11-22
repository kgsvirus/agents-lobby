// OpenCode integration - session-facing operations (integrations/opencode/sessions.ts).
//
// The session-handle -> domain-actor identity resolution the listener performs
// per event line (bridge.mjs:160-165).
import { z } from 'zod';
import type { SessionResolver } from './events.js';

// Registry snapshot shape the bridge actually reads (agents.json; example
// agents.example.json; consumed at bridge.mjs:160-165). Extra fields are kept
// (loose) â€” the bridge never restricts the entry shape.
const registrySnapshotSchema = z.object({
  boss: z.looseObject({ session: z.string().min(1) }),
  agents: z.array(z.looseObject({ name: z.string().min(1), session: z.string().min(1) })),
});

/** Maps session handles to domain actor names, exactly as the bridge resolves
 *  sessions in its listener (bridge.mjs:160-165): the boss session wins first
 *  (name fixed to "boss" â€” the bridge uses the literal, not the registry entry),
 *  then agent sessions by their `session` id; anything else is unknown â†’ null
 *  (the bridge skips such events, bridge.mjs:165). A registry load/parse failure
 *  â†’ null for that event (the next event retries â€” matches the bridge, where a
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
