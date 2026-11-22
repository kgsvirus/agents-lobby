// OpenCode integration â€” prompt sending (integrations/opencode/prompts.ts).
//
// Port of the bridge's prompt transports: the /send fan-out target call and the
// /prompt to-boss call are the SAME upstream operation (bridge.mjs:86-92) â€”
// POST /api/session/{id}/prompt with `delivery: "queue"`. The delivery choice is
// adapter-internal: the port takes ONLY (sessionId, text); no `delivery` option
// or other OpenCode request option crosses the boundary (assessment Â§6).
//
// lastPromptFrom split (adjudication, keep visible): the who-prompted-whom map
// is APPLICATION state owned by Phase 4's chat module â€” it cannot live behind
// a stateless transport. This adapter contributes the ACK SIGNALS chat needs:
// prompt() RESOLVING = delivered (chat records lastPromptFrom[name] BEFORE
// awaiting, bridge.mjs:416 â€” a reply may race the send), REJECTING = skipped
// (the bridge's Promise.allSettled fan-out accounting, bridge.mjs:414-424, is
// Phase 4's orchestration over these signals).
import type { OpenCodeHttpClient } from './client.js';
import { toPortError } from './errors.js';

export interface OpenCodePromptPort {
  /** POST /api/session/{sessionId}/prompt (bridge.mjs:86-92). Resolves = the
   *  upstream accepted the queued prompt (ack); rejects with the NEUTRAL
   *  PortError = not delivered (fan-out "skipped" â€” Phase 4 branches on
   *  `code`, details are logged inside the adapter). */
  prompt(sessionId: string, text: string): Promise<void>;
  /** Neutral availability check (bridge.mjs:99-100, 372-373, 399-400): TRUE
   *  only when an effective server URL was resolved at creation (discovery or
   *  fallback). No URL/transport detail crosses â€” just the boolean the bridge's
   *  `!SERVER_URL` checks produce. False = the upstream was never configured;
   *  callers fail fast with the bridge's semantics instead of attempting
   *  prompts that can only fail. (Coordinator ruling, Phase 4 review round:
   *  deliberately extends the pinned port shape.) */
  isAvailable(): boolean;
}

export function createPromptPort(client: OpenCodeHttpClient): OpenCodePromptPort {
  return {
    isAvailable: () => client.serverUrl !== null,
    async prompt(sessionId, text) {
      try {
        await client.request(`/api/session/${encodeURIComponent(sessionId)}/prompt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, delivery: 'queue' }),
        });
        // Response body intentionally discarded, like the bridge (bridge.mjs:86-92).
      } catch (err) {
        throw toPortError(`prompt delivery to ${sessionId}`, err);
      }
    },
  };
}
