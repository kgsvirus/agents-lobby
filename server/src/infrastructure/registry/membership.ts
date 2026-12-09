// Project membership: which registered projects an agent may act in.
//
// Source of truth is agents.json (like the role): `project` is the home
// project, `projects` adds more. Membership is resolved from a fresh file read
// per request, so an edit takes effect on the next request with no restart.
//
// Separate from project-scoped RBAC: the role stays global for now, and this
// answers only "where", never "with which capabilities".
import type { RegistrySnapshot } from '../../modules/chat/application/ports.js';

export interface AgentAccess {
  readonly role: string | null;
  /** Effective membership: registered projects only, home project first. */
  readonly projects: readonly string[];
}

/** The synchronous read the resolver needs; JsonRegistryReader satisfies it. */
export interface SyncRegistry {
  readSync(): RegistrySnapshot;
}

export type Warn = (message: string) => void;

export class MembershipResolver {
  readonly #registry: SyncRegistry;
  readonly #knownProjects: () => readonly string[];
  readonly #warn: Warn;
  readonly #warned = new Set<string>();

  constructor(registry: SyncRegistry, knownProjects: () => readonly string[], warn: Warn = console.warn) {
    this.#registry = registry;
    this.#knownProjects = knownProjects;
    this.#warn = warn;
  }

  /** Null when the name is not an agent entry (fail closed by the caller). */
  resolve(name: string): AgentAccess | null {
    const snapshot = this.#registry.readSync();
    const entries = snapshot.agents.filter((entry) => entry.name === name);
    if (entries.length === 0) return null;

    // Duplicate entries are legal registry content for the bridge, but they
    // make identity ambiguous. Fail closed: no project is granted through a
    // duplicated name, and the issue is warned once. (Rejecting the file at
    // parse time is recorded as a follow-up: it would change the /api/agents
    // contract that serves every entry.)
    if (entries.length > 1) {
      this.#warnOnce(
        `duplicate|${name}`,
        `[membership] agent ${name} has ${entries.length} registry entries; membership is denied (duplicate identity)`,
      );
      return { role: entries[0]?.role ?? null, projects: [] };
    }

    const entry = entries[0]!;
    const known = new Set(this.#knownProjects());
    const projects: string[] = [];
    for (const raw of [entry.project, ...(entry.projects ?? [])]) {
      const project = raw.trim();
      if (projects.includes(project)) continue;
      if (known.has(project)) {
        projects.push(project);
      } else {
        this.#warnOnce(
          `project|${name}|${project}`,
          `[membership] agent ${name} lists unregistered project ${JSON.stringify(project)}; it grants nothing`,
        );
      }
    }
    return { role: entry.role ?? null, projects };
  }

  /** Startup scan: one warning per agent/project issue, before any request. */
  warnUnregistered(): void {
    const snapshot = this.#registry.readSync();
    for (const entry of snapshot.agents) {
      this.resolve(entry.name);
    }
  }

  #warnOnce(key: string, message: string): void {
    if (this.#warned.has(key)) return;
    this.#warned.add(key);
    this.#warn(message);
  }
}
