// Reporting application - read-only project Scrum reports.
import { AppError } from '../../../shared/errors/index.js';
import type { Capability } from '../../tasks/domain/capabilities.js';
import { requireCapability, requireProjectAccess, type Caller } from '../../tasks/application/caller.js';
import type {
  MetricsReport,
  PortfolioReport,
  ScrumsReport,
} from '../domain/report.js';
import type { ReportStore } from './ports.js';

export interface ReportingServiceDeps {
  readonly store: ReportStore;
  readonly listProjects: () => Promise<ReadonlyArray<{ id: number; name: string }>>;
}

export class ReportingService {
  readonly #store: ReportStore;
  readonly #listProjects: ReportingServiceDeps['listProjects'];

  constructor(deps: ReportingServiceDeps) {
    this.#store = deps.store;
    this.#listProjects = deps.listProjects;
  }

  async scrums(caller: Caller, project: string): Promise<ScrumsReport> {
    this.#require(caller, 'read');
    requireProjectAccess(caller, project);
    const projects = await this.#listProjects();
    if (!projects.some((entry) => entry.name === project)) {
      throw new AppError(404, 'project_not_found', `project ${project} not found`);
    }
    return this.#store.scrums(project);
  }

  /**
   * Portfolio: the same per-project report, reduced to the fields a portfolio
   * reader needs. Visibility is the caller's project membership - a human or
   * boss sees every registered project, an agent sees only its own. Built from
   * the project report, so the numbers cannot drift from the project view.
   *
   * shortcut: one full project report per visible project. Fine for a handful
   * of projects; add a compact aggregate query if the project count grows.
   */
  async portfolio(caller: Caller): Promise<PortfolioReport> {
    this.#require(caller, 'read');
    const all = await this.#listProjects();
    // Agents are scoped by membership; an agent with no membership sees nothing.
    // Human/boss/system are unrestricted. Deciding on `kind` (not on a null
    // `projects`) keeps a malformed agent caller from reading everything.
    const visible =
      caller.kind !== 'agent'
        ? all
        : all.filter((entry) => (caller.projects ?? []).includes(entry.name));
    const projects = visible.map((entry) => {
      const report = this.#store.scrums(entry.name);
      return {
        project: entry.name,
        backlog: report.backlog,
        active_sprint: report.active_sprint
          ? { number: report.active_sprint.number, name: report.active_sprint.name }
          : null,
        tasks: report.operations.tasks,
        blocked: report.operations.blocked.length,
        review_queue: report.operations.review_queue.length,
        approvals: report.approvals.length,
        last_activity: report.activity[0]?.ts ?? null,
      };
    });
    return {
      generated_at: new Date().toISOString(),
      projects,
      gaps: [
        'Portfolio rows are built from each project report; a very large project count makes this one query set per project.',
        'last_activity is the newest recorded activity (bounded feed), not a heartbeat.',
        'Agent availability is not repeated here: each project Coordination panel shows presence from live OpenCode sessions.',
      ],
    };
  }

  /**
   * Historical metrics pooled across a list of registered projects (the
   * metrics module's delivery-health read). No capability or project check
   * here: the metrics service enforces the caller's access before calling.
   * An empty list is zero samples, never an error.
   */
  metricsFor(projects: readonly string[]): MetricsReport {
    return this.#store.metricsFor(projects);
  }

  #require(caller: Caller, capability: Capability): void {
    requireCapability(caller, this.#store.roles(), capability);
  }
}
