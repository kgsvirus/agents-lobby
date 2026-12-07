// Tasks application - the task service (modules/tasks/application).
//
// Owns every business rule: capability checks, project/phase/title validation,
// dependency validation, the unique external_ref mapping and the transaction
// that commits the task row, its task_events rows and its bus event together.
// The store only moves rows; the routes only parse and delegate.
import type { EventBus } from '../../../infrastructure/events/bus.js';
import { AppError } from '../../../shared/errors/index.js';
import type { Capability } from '../domain/capabilities.js';
import { gateSatisfied, isForwardMove, unsatisfiedGates } from '../domain/gates.js';
import { isPhase } from '../domain/phases.js';
import type { Status } from '../domain/statuses.js';
import type { TaskFilter, TaskRecord, Tag } from '../domain/task.js';
import type { TaskStore } from './ports.js';
import { requireCapability, type Caller } from './caller.js';

export interface BlockedBy {
  id: number;
  status: Status;
  gate_status: Status;
}

export interface TaskListItem {
  id: number;
  project: string;
  phase: number;
  title: string;
  description: string | null;
  assignee: string | null;
  status: Status;
  tag: Tag | null;
  created_at: string;
  updated_at: string;
  blocked_by: BlockedBy[];
}

export interface TaskDependency {
  id: number;
  gate_status: Status;
  status: Status;
}

export interface TaskEvent {
  id: number;
  ts: string;
  actor: string;
  actor_kind: string;
  kind: string;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
  body: string | null;
}

export interface TaskDetail extends TaskListItem {
  dependencies: TaskDependency[];
  events: TaskEvent[];
}

export interface NewDependency {
  dependsOnTaskId: number;
  gateStatus?: Status;
}

export interface CreateTaskInput {
  project: string;
  phase: number;
  title: string;
  description?: string | null;
  assignee?: string | null;
  tagId?: number | null;
  externalRef?: string | null;
  dependencies?: readonly NewDependency[];
}

export interface TaskServiceDeps {
  readonly store: TaskStore;
  readonly bus: EventBus;
  readonly listProjects: () => Promise<string[]>;
}

export class TaskService {
  readonly #store: TaskStore;
  readonly #bus: EventBus;
  readonly #listProjects: () => Promise<string[]>;

  constructor(deps: TaskServiceDeps) {
    this.#store = deps.store;
    this.#bus = deps.bus;
    this.#listProjects = deps.listProjects;
  }

  async listTasks(caller: Caller, filter: TaskFilter): Promise<TaskListItem[]> {
    this.#require(caller, 'read');
    const tags = this.#tagsById();
    return this.#store.list(filter).map((task) => this.#toListItem(task, tags));
  }

  async getTask(caller: Caller, id: number): Promise<TaskDetail> {
    this.#require(caller, 'read');
    const task = this.#store.findById(id);
    if (task === null) {
      throw new AppError(404, 'task_not_found', `task ${id} not found`);
    }
    return {
      ...this.#toListItem(task, this.#tagsById()),
      dependencies: this.#store.dependenciesOf(id).map((dep) => ({
        id: dep.dependsOnTaskId,
        gate_status: dep.gateStatus,
        status: dep.parentStatus,
      })),
      events: this.#store.eventsOf(id).map((event) => ({
        id: event.id,
        ts: event.ts,
        actor: event.actor,
        actor_kind: event.actorKind,
        kind: event.kind,
        field: event.field ?? null,
        old_value: event.oldValue ?? null,
        new_value: event.newValue ?? null,
        body: event.body ?? null,
      })),
    };
  }

  async moveTask(
    caller: Caller,
    id: number,
    to: Status,
    expected: Status,
  ): Promise<TaskListItem> {
    this.#require(caller, 'move');
    const task = this.#store.findById(id);
    if (task === null) {
      throw new AppError(404, 'task_not_found', `task ${id} not found`);
    }
    if (task.status !== expected) {
      throw new AppError(409, 'status_conflict', 'the task is no longer at the expected status', {
        status: task.status,
      });
    }
    const from = task.status;
    if (isForwardMove(from, to)) {
      const blockers = unsatisfiedGates(this.#store.dependenciesOf(id));
      if (blockers.length > 0) {
        throw new AppError(
          409,
          'blocked_by_dependency',
          'an unsatisfied dependency gate blocks this move',
          {
            blockers: blockers.map((dep) => ({
              task_id: dep.dependsOnTaskId,
              status: dep.parentStatus,
              gate_status: dep.gateStatus,
            })),
          },
        );
      }
    }

    this.#bus.transaction((persist) => {
      this.#store.move(id, to);
      this.#store.insertEvent({
        taskId: id,
        actor: caller.name,
        actorKind: caller.kind,
        kind: 'moved',
        oldValue: from,
        newValue: to,
      });
      persist('task.moved', { taskId: id, from, to, actor: caller.name });
    });

    return this.#toListItem(this.#store.findById(id)!, this.#tagsById());
  }

  async createTask(caller: Caller, input: CreateTaskInput): Promise<TaskListItem> {
    this.#require(caller, 'create');
    if (input.assignee !== undefined && input.assignee !== null) {
      this.#require(caller, 'assign');
    }
    const projects = await this.#listProjects();
    if (!projects.includes(input.project)) {
      throw new AppError(404, 'project_not_found', `project ${input.project} not found`);
    }
    if (!isPhase(input.phase)) {
      throw new AppError(400, 'validation_error', 'phase must be an integer from 0 to 7');
    }
    if (input.title.length < 1 || input.title.length > 200) {
      throw new AppError(400, 'validation_error', 'title must be 1 to 200 characters');
    }
    const dependencies = this.#validatedDependencies(input.project, input.dependencies ?? []);

    let task: TaskRecord;
    try {
      task = this.#bus.transaction((persist) => {
        const created = this.#store.insert({
          project: input.project,
          phase: input.phase,
          title: input.title,
          description: input.description ?? null,
          assignee: input.assignee ?? null,
          tagId: input.tagId ?? null,
          externalRef: input.externalRef ?? null,
        });
        this.#store.insertEvent({
          taskId: created.id,
          actor: caller.name,
          actorKind: caller.kind,
          kind: 'created',
        });
        persist('task.created', {
          taskId: created.id,
          project: created.project,
          phase: created.phase,
          status: created.status,
          actor: caller.name,
        });
        // A brand-new task has no dependents yet, so its dependencies cannot
        // close a cycle; Task 6 checks cycles when a dependency is added.
        for (const dependency of dependencies) {
          this.#store.addDependency(created.id, dependency.taskId, dependency.gateStatus);
          this.#store.insertEvent({
            taskId: created.id,
            actor: caller.name,
            actorKind: caller.kind,
            kind: 'dependency_added',
            field: 'depends_on_task_id',
            newValue: String(dependency.taskId),
          });
          persist('task.dependency_added', {
            taskId: created.id,
            dependsOnTaskId: dependency.taskId,
            gateStatus: dependency.gateStatus,
            actor: caller.name,
          });
        }
        return created;
      });
    } catch (err) {
      const existing = this.#duplicateRef(err, input.project, input.externalRef);
      if (existing !== null) {
        throw new AppError(409, 'duplicate_ref', 'external_ref already exists in this project', {
          taskId: existing.id,
        });
      }
      throw err;
    }

    return this.#toListItem(task, this.#tagsById());
  }

  #require(caller: Caller, capability: Capability): void {
    requireCapability(caller, this.#store.roles(), capability);
  }

  #validatedDependencies(
    project: string,
    dependencies: readonly NewDependency[],
  ): Array<{ taskId: number; gateStatus: Status }> {
    return dependencies.map((dependency) => {
      const parent = this.#store.findById(dependency.dependsOnTaskId);
      if (parent === null) {
        throw new AppError(404, 'task_not_found', `task ${dependency.dependsOnTaskId} not found`);
      }
      if (parent.project !== project) {
        throw new AppError(
          409,
          'dependency_project_mismatch',
          'a dependency must be in the same project as the task',
        );
      }
      return { taskId: parent.id, gateStatus: dependency.gateStatus ?? 'Done' };
    });
  }

  /** A unique (project, external_ref) violation maps to the existing row. */
  #duplicateRef(
    err: unknown,
    project: string,
    externalRef: string | null | undefined,
  ): TaskRecord | null {
    if (externalRef === null || externalRef === undefined) return null;
    if ((err as { code?: string }).code !== 'SQLITE_CONSTRAINT_UNIQUE') return null;
    const message = err instanceof Error ? err.message : '';
    if (!message.includes('tasks.external_ref')) return null;
    return this.#store.list({ project }).find((task) => task.externalRef === externalRef) ?? null;
  }

  #tagsById(): Map<number, Tag> {
    return new Map(this.#store.tags().map((tag) => [tag.id, tag]));
  }

  #toListItem(task: TaskRecord, tags: ReadonlyMap<number, Tag>): TaskListItem {
    return {
      id: task.id,
      project: task.project,
      phase: task.phase,
      title: task.title,
      description: task.description,
      assignee: task.assignee,
      status: task.status,
      tag: task.tagId === null ? null : tags.get(task.tagId) ?? null,
      created_at: task.createdAt,
      updated_at: task.updatedAt,
      blocked_by: this.#store
        .dependenciesOf(task.id)
        .filter((dep) => !gateSatisfied(dep.parentStatus, dep.gateStatus))
        .map((dep) => ({
          id: dep.dependsOnTaskId,
          status: dep.parentStatus,
          gate_status: dep.gateStatus,
        })),
    };
  }
}
