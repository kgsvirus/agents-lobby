// Agents application - port interfaces (modules/agents/application).
//
// The application orchestrates in domain terms only. The agents.json file and
// persistence (drizzle) live behind these interfaces; the composition root
// (app.ts) injects the concrete adapters. No Fastify, no drizzle here.
import type { Agent, RegistrySnapshot } from '../domain/agent.js';

/** Registry read port - per-request re-read semantics (decision 3, Phase 2
 *  ruling: the FILE stays the runtime source of truth). Structurally
 *  satisfied by the shared Phase 4 JsonRegistryReader
 *  (infrastructure/registry/reader.ts). Chat reads the registry directly
 *  through its own port; the agents module owns the db mirror (agents +
 *  projects) and refreshes it from this snapshot. */
export interface RegistrySource {
  read(): Promise<RegistrySnapshot>;
}

/** Mirror persistence port - the read-only db projection of agents.json
 *  (decision 3). Full-rewrite replace on every sync (the registry FILE is the
 *  state; no incremental merge, no CRUD). */
export interface AgentMirrorStore {
  replaceAll(agents: readonly Agent[]): void;
}

/** Minimal live-session read the agents list uses for the session agent file. */
export interface AgentSessionSource {
  listSessions(): Promise<{
    sessions: readonly { id: string; agent: string | null }[];
  }>;
}

export interface AgentsDeps {
  readonly registry: RegistrySource;
  readonly mirror: AgentMirrorStore;
  /** Optional presence probe: absent or failing means no agent field (fallback role). */
  readonly sessions?: AgentSessionSource;
}
