// Agents application - the agents.json mirror orchestration (decision 3).
//
// agents.json REMAINS the runtime registry; these tables are the read-only
// mirror used for queries/API. NO CRUD: the full-rewrite replace below is the
// only write path. Behavior equivalence with the bridge is the bar; methods
// cite their bridge source.
import type { Agent, AgentWire, RegistrySnapshot } from '../domain/agent.js';
import { toAgentWire } from '../domain/agent.js';
import type { AgentsDeps } from './ports.js';

export class AgentsService {
  readonly #registry: AgentsDeps['registry'];
  readonly #mirror: AgentsDeps['mirror'];
  readonly #sessions: AgentsDeps['sessions'];

  constructor(deps: AgentsDeps) {
    this.#registry = deps.registry;
    this.#mirror = deps.mirror;
    this.#sessions = deps.sessions;
  }

  /** Startup mirror sync (decision 3 - the bridge reads agents.json once at
   *  startup, bridge.mjs:14-19). A null snapshot (absent/unreadable/malformed
   *  registry at startup) leaves an EMPTY mirror - the documented graceful
   *  fresh-clone default; per-request reads re-sync it. */
  syncStartup(snapshot: RegistrySnapshot | null): void {
    this.#mirror.replaceAll(snapshot === null ? [] : snapshot.agents);
  }

  /** Per-request re-read + mirror refresh (bridge.mjs:45-49 re-reads the file
   *  per request; the Phase 2 ruling mirrors it into the db each read).
   *  Returns the rows just mirrored - they still carry `role`, which the
   *  mirror table does not store. */
  async sync(): Promise<readonly Agent[]> {
    const agents = (await this.#registry.read()).agents;
    this.#mirror.replaceAll(agents);
    return agents;
  }

  /** GET /api/agents source (bridge.mjs:255-264): re-read per request, then
   *  serve the {name, project, role?, agent?} projection in registry file order.
   *  The session agent file is resolved from the live probe; an absent or
   *  failing probe leaves it omitted so callers fall back to the registry role. */
  async listAgents(): Promise<AgentWire[]> {
    const agents = await this.sync();
    const liveAgents = new Map<string, string>();
    if (this.#sessions !== undefined) {
      try {
        const window = await this.#sessions.listSessions();
        for (const session of window.sessions) {
          if (session.agent !== null) liveAgents.set(session.id, session.agent);
        }
      } catch {
        /* presence unavailable - fall back to the registry role */
      }
    }
    return agents.map((agent) => toAgentWire(agent, liveAgents.get(agent.session) ?? null));
  }
}
