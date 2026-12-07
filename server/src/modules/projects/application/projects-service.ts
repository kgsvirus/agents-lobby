// Projects application service - the registry the board reads and the human
// curates (modules/projects/application). The legacy machine-local listing
// (listLocalProjects) stays for the decision-2 compatibility route.
import { basename, join } from 'node:path';
import { AppError } from '../../../shared/errors/index.js';
import { requireHuman, type Caller } from '../../tasks/application/caller.js';
import type { ProjectRegistryRepository } from '../infrastructure/project-registry-repository.js';
import type { ProjectCandidate, RegisteredProject } from './ports.js';

export interface ProjectsServiceOptions {
  /** Root of the machine-local projects workspace (config.projectsDir). */
  readonly rootDir: string;
  /** The lobby repository root, offered as a candidate like any folder. */
  readonly lobbyRoot: string;
  /** Injected fs port (infrastructure owns readdir; tests inject fakes). */
  readonly reader: (dir: string) => Promise<string[]>;
  readonly registry: ProjectRegistryRepository;
  /** Tasks a project name holds; a non-zero count blocks removal. */
  readonly taskCount: (project: string) => number;
}

export class ProjectsService {
  readonly #rootDir: string;
  readonly #lobbyRoot: string;
  readonly #reader: (dir: string) => Promise<string[]>;
  readonly #registry: ProjectRegistryRepository;
  readonly #taskCount: (project: string) => number;

  constructor(opts: ProjectsServiceOptions) {
    this.#rootDir = opts.rootDir;
    this.#lobbyRoot = opts.lobbyRoot;
    this.#reader = opts.reader;
    this.#registry = opts.registry;
    this.#taskCount = opts.taskCount;
  }

  /** Subdirectories of the projects workspace; dot-entries and files excluded. */
  async listLocalProjects(): Promise<string[]> {
    return this.#reader(this.#rootDir);
  }

  /** The registered projects, ordered by name. */
  list(): RegisteredProject[] {
    return this.#registry.all();
  }

  names(): string[] {
    return this.#registry.names();
  }

  /** Folders a human can add: the projects-dir children plus the lobby root,
   *  minus anything the registry already holds by name or path. */
  async available(): Promise<ProjectCandidate[]> {
    const registered = this.#registry.all();
    const registeredNames = new Set(registered.map((project) => project.name));
    const registeredPaths = new Set(registered.map((project) => project.path));
    const candidates: ProjectCandidate[] = [
      ...(await this.#reader(this.#rootDir)).map((name) => ({
        name,
        path: join(this.#rootDir, name),
      })),
      { name: basename(this.#lobbyRoot), path: this.#lobbyRoot },
    ];
    return candidates
      .filter(
        (candidate) =>
          !registeredNames.has(candidate.name) && !registeredPaths.has(candidate.path),
      )
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  async register(caller: Caller, input: ProjectCandidate): Promise<RegisteredProject> {
    requireHuman(caller);
    // One check covers a path outside the offered set and a folder that
    // vanished between the listing and this request.
    const offered = await this.available();
    // A registered row drops out of the offered list, so an exact re-add (or a
    // name/path clash) must answer "already there" before the 404 below.
    const exists = this.#registry.byName(input.name) ?? this.#registry.byPath(input.path);
    if (exists !== null) {
      throw new AppError(409, 'duplicate_project', `project ${input.name} is already registered`);
    }
    const isOffered = offered.some(
      (candidate) => candidate.name === input.name && candidate.path === input.path,
    );
    if (!isOffered) {
      throw new AppError(
        404,
        'project_not_found',
        `project ${input.name} is not an available folder`,
      );
    }
    const id = this.#registry.insert({
      name: input.name,
      path: input.path,
      createdBy: caller.name,
      createdAt: new Date().toISOString(),
    });
    return { id, name: input.name, path: input.path };
  }

  remove(caller: Caller, id: number): void {
    requireHuman(caller);
    const project = this.#registry.byId(id);
    if (project === null) {
      throw new AppError(404, 'project_not_found', `project ${id} not found`);
    }
    const tasks = this.#taskCount(project.name);
    if (tasks > 0) {
      throw new AppError(
        409,
        'project_has_tasks',
        `project ${project.name} still holds ${tasks} task(s)`,
        { tasks },
      );
    }
    this.#registry.remove(id);
  }
}
