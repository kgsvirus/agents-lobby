// OpenCode integration - session-facing operations (integrations/opencode/sessions.ts).
//
// The session-handle -> domain-actor identity resolution the listener performs
// per event line (bridge.mjs:160-165).
import { z } from 'zod';
import type { OpenCodeHttpClient } from './client.js';
import { toPortError } from './errors.js';
import type { SessionResolver } from './events.js';

/** One live OpenCode session: the id, the upstream's last update time and the
 *  agent file the session is pinned to. `updatedAt`/`agent` are null when the
 *  upstream did not carry them. */
export interface OpenCodeSessionSummary {
  readonly id: string;
  readonly updatedAt: string | null;
  readonly agent: string | null;
}

/** Presence probe port (ACM). It never invents liveness: a rejected call is a
 *  probe error the caller renders as "unknown", not as offline or online. */
export interface OpenCodeSessionsPort {
  listSessions(): Promise<OpenCodeSessionWindow>;
}

/** What one presence read could see: the newest sessions, and whether the cap
 *  cut the list short (an agent outside a truncated window can only read
 *  `unavailable`, never `live`). */
export interface OpenCodeSessionWindow {
  readonly sessions: readonly OpenCodeSessionSummary[];
  readonly truncated: boolean;
  /** How many sessions the window holds at most. */
  readonly limit: number;
}

// GET /api/session returns an envelope: `{ data: Session.Info[], cursor: {...} }`.
// Session.Info carries `time: { updated }` (epoch ms), not `updatedAt`. Extra
// fields are ignored; a malformed page fails the whole parse so the caller
// reports "unknown" rather than guessing.
const sessionItemSchema = z.looseObject({
  id: z.string().min(1),
  agent: z.string().nullable().optional(),
  time: z.looseObject({ updated: z.number().optional() }).optional(),
});
const sessionPageSchema = z.looseObject({
  data: z.array(sessionItemSchema),
  cursor: z
    .looseObject({ next: z.string().nullable().optional() })
    .nullable()
    .optional(),
});

const PAGE_SIZE = 100;
/** A small cap: the presence read needs liveness, not a full audit export. */
const MAX_PAGES = 3;
const WINDOW_LIMIT = PAGE_SIZE * MAX_PAGES;

export function createSessionsPort(client: OpenCodeHttpClient): OpenCodeSessionsPort {
  return {
    async listSessions() {
      try {
        const sessions: OpenCodeSessionSummary[] = [];
        let cursor: string | null = null;
        let truncated = false;
        for (let page = 0; page < MAX_PAGES; page += 1) {
          const query =
            cursor === null
              ? `/api/session?limit=${PAGE_SIZE}`
              : `/api/session?limit=${PAGE_SIZE}&cursor=${encodeURIComponent(cursor)}`;
          const raw = await client.request(query);
          const parsed = sessionPageSchema.safeParse(raw);
          if (!parsed.success) throw new Error('session list response failed validation');
          for (const session of parsed.data.data) {
            sessions.push({
              id: session.id,
              updatedAt:
                session.time?.updated === undefined
                  ? null
                  : new Date(session.time.updated).toISOString(),
              agent:
                typeof session.agent === 'string' && session.agent.trim() !== ''
                  ? session.agent
                  : null,
            });
          }
          const next = parsed.data.cursor?.next ?? null;
          if (next === null || next === '') break;
          cursor = next;
          // The cap ended the read while the upstream still had pages.
          if (page + 1 === MAX_PAGES) truncated = true;
        }
        return { sessions, truncated, limit: WINDOW_LIMIT };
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
