// Reporting application - read-only project Scrum reports.
import { AppError } from '../../../shared/errors/index.js';
import type { Capability } from '../../tasks/domain/capabilities.js';
import { requireCapability, requireProjectAccess, type Caller } from '../../tasks/application/caller.js';
import type { ScrumsReport } from '../domain/report.js';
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

  #require(caller: Caller, capability: Capability): void {
    requireCapability(caller, this.#store.roles(), capability);
  }
}
