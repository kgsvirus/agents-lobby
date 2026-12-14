// Planning application - the sprint service (modules/planning/application).
//
// Owns the sprint lifecycle: validation, numbering, the one-active-per-project
// guard, membership scheduling and the completion/carryover transaction. Every
// write runs inside an immediate transaction; memberships are closed before the
// sprint turns terminal (T2 aborts the reverse order).
import { AppError } from '../../../shared/errors/index.js';
import type { Capability } from '../../tasks/domain/capabilities.js';
import {
  requireCapability,
  requireProjectAccess,
  type Caller,
} from '../../tasks/application/caller.js';
import type { BacklogItemRecord } from '../domain/backlog.js';
import {
  isTerminal,
  type Outcome,
  type SprintDetail,
  type SprintListFilter,
  type SprintRecord,
  type SprintSummary,
} from '../domain/sprint.js';
import type { SprintPatch, SprintStore } from './ports.js';

const NAME_LIMIT = 200;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface CreateSprintInput {
  project: string;
  name: string;
  goal?: string | null;
  startDate?: string | null;
  endDate?: string | null;
}

export interface SprintServiceDeps {
  readonly store: SprintStore;
  /** Read-only lookup used for the readiness and project gates. */
  readonly backlog: { findById(id: number): BacklogItemRecord | null };
  readonly listProjects: () => Promise<ReadonlyArray<{ id: number; name: string }>>;
}

export class SprintService {
  readonly #store: SprintStore;
  readonly #backlog: SprintServiceDeps['backlog'];
  readonly #listProjects: SprintServiceDeps['listProjects'];

  constructor(deps: SprintServiceDeps) {
    this.#store = deps.store;
    this.#backlog = deps.backlog;
    this.#listProjects = deps.listProjects;
  }

  async list(
    caller: Caller,
    project: string,
    options: Omit<SprintListFilter, 'project'> = {},
  ): Promise<SprintSummary[]> {
    this.#require(caller, 'read');
    this.#requireAccess(caller, project);
    await this.#projectByName(project);
    // Additive: no sort keeps today's number ASC list; the created-at order
    // needs the (created_at, id) pair sent together.
    if (options.sort !== undefined) {
      if ((options.afterCreatedAt === undefined) !== (options.afterId === undefined)) {
        throw new AppError(
          400,
          'validation_error',
          'after_created_at and after_id must be sent together',
        );
      }
    }
    return this.#store.list({
      project,
      ...(options.status === undefined ? {} : { status: options.status }),
      ...(options.outcome === undefined ? {} : { outcome: options.outcome }),
      ...(options.search === undefined ? {} : { search: options.search }),
      ...(options.sort === undefined ? {} : { sort: options.sort }),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
      ...(options.afterCreatedAt === undefined
        ? {}
        : { afterCreatedAt: options.afterCreatedAt }),
      ...(options.afterId === undefined ? {} : { afterId: options.afterId }),
    });
  }

  async detail(caller: Caller, id: number): Promise<SprintDetail> {
    this.#require(caller, 'read');
    const sprint = this.#sprintOr404(id);
    this.#requireAccess(caller, sprint.project);
    return this.#detailOr404(id);
  }

  async create(caller: Caller, input: CreateSprintInput): Promise<SprintDetail> {
    this.#require(caller, 'plan');
    this.#requireAccess(caller, input.project);
    const project = await this.#projectByName(input.project);
    this.#validateName(input.name);
    this.#validateDates(input.startDate ?? null, input.endDate ?? null);
    return this.#write(() =>
      this.#store.transaction(() => {
        const sprint = this.#store.create({
          projectId: project.id,
          name: input.name,
          goal: input.goal ?? null,
          startDate: input.startDate ?? null,
          endDate: input.endDate ?? null,
          createdBy: caller.name,
        });
        return this.#detailOr404(sprint.id);
      }),
    );
  }

  async update(caller: Caller, id: number, patch: SprintPatch): Promise<SprintDetail> {
    this.#require(caller, 'plan');
    const sprint = this.#sprintOr404(id);
    this.#requireAccess(caller, sprint.project);
    return this.#write(() =>
      this.#store.transaction(() => {
        const current = this.#sprintOr404(id);
        // A planned sprint is the only editable state. Status precedence comes
        // first: any patch on a non-planned sprint is refused whole, even when
        // its payload is also invalid.
        if (current.status !== 'planned') {
          throw new AppError(409, 'sprint_conflict', 'only a planned sprint can be edited');
        }
        if (patch.name !== undefined) this.#validateName(patch.name);
        const startDate = patch.startDate !== undefined ? patch.startDate : current.startDate;
        const endDate = patch.endDate !== undefined ? patch.endDate : current.endDate;
        this.#validateDates(startDate, endDate);
        this.#store.update(id, patch);
        return this.#detailOr404(id);
      }),
    );
  }

  async start(caller: Caller, id: number): Promise<SprintDetail> {
    this.#require(caller, 'plan');
    const sprint = this.#sprintOr404(id);
    this.#requireAccess(caller, sprint.project);
    return this.#write(() =>
      this.#store.transaction(() => {
        const current = this.#sprintOr404(id);
        if (current.status !== 'planned') {
          throw new AppError(409, 'sprint_conflict', 'only a planned sprint can start');
        }
        if (current.goal === null || current.goal.trim() === '') {
          throw new AppError(409, 'sprint_not_ready', 'a sprint needs a goal to start');
        }
        const scheduled = this.#store.openItems(id);
        if (scheduled.length === 0) {
          throw new AppError(409, 'sprint_not_ready', 'a sprint needs at least one scheduled item to start');
        }
        // Readiness is rechecked: an item can close or open between scheduling
        // and the start, and a sprint must not start on one that did.
        const notReady = scheduled.filter((membership) => membership.itemStatus !== 'ready');
        if (notReady.length > 0) {
          throw new AppError(
            409,
            'sprint_items_not_ready',
            `schedule out these items that are no longer ready: ${notReady
              .map((membership) => `#${membership.itemNumber}`)
              .join(', ')}`,
            { item_numbers: notReady.map((membership) => membership.itemNumber).sort((a, b) => a - b) },
          );
        }
        if (this.#store.countActive(current.projectId) > 0) {
          throw new AppError(409, 'sprint_already_active', 'the project already has an active sprint');
        }
        this.#store.setStarted(id);
        return this.#detailOr404(id);
      }),
    );
  }

  async complete(
    caller: Caller,
    id: number,
    carryoverToSprintId: number | null | undefined,
  ): Promise<SprintDetail> {
    this.#require(caller, 'plan');
    const sprint = this.#sprintOr404(id);
    this.#requireAccess(caller, sprint.project);
    return this.#write(() =>
      this.#store.transaction(() => {
        const current = this.#sprintOr404(id);
        if (current.status !== 'active') {
          throw new AppError(409, 'sprint_conflict', 'only an active sprint can complete');
        }
        let successor: SprintRecord | null = null;
        if (carryoverToSprintId !== undefined && carryoverToSprintId !== null) {
          successor = this.#store.findById(carryoverToSprintId);
          if (successor === null) {
            throw new AppError(404, 'sprint_not_found', `sprint ${carryoverToSprintId} not found`);
          }
          if (successor.projectId !== current.projectId) {
            throw new AppError(409, 'project_mismatch', 'the carryover target belongs to another project');
          }
          if (successor.status !== 'planned') {
            throw new AppError(409, 'sprint_conflict', 'the carryover target must be a planned sprint');
          }
        }
        // N-15: close memberships first (T2 aborts them once the sprint is
        // terminal), then write the terminal state.
        const open = this.#store.openItems(id);
        // An item whose linked tasks are all Done is eligible for done; closing
        // the sprint with it still open/ready would record a false carry.
        const notDone = open
          .filter(
            (membership) =>
              (membership.itemStatus === 'open' || membership.itemStatus === 'ready') &&
              membership.linkedTaskCount > 0 &&
              membership.linkedTaskDoneCount === membership.linkedTaskCount,
          )
          .map((membership) => membership.itemNumber)
          .sort((a, b) => a - b);
        if (notDone.length > 0) {
          throw new AppError(
            409,
            'sprint_items_not_done',
            `mark these scheduled items done or dropped before completing: ${notDone
              .map((number) => `#${number}`)
              .join(', ')}`,
            { item_numbers: notDone },
          );
        }
        const outcomes = new Map<number, Outcome>();
        for (const membership of open) {
          // Classify by the item's stored state: done -> completed, dropped ->
          // dropped (never copied), otherwise (open/ready) -> carried.
          const outcome: Outcome =
            membership.itemStatus === 'done'
              ? 'completed'
              : membership.itemStatus === 'dropped'
                ? 'dropped'
                : 'carried';
          outcomes.set(membership.membershipId, outcome);
          this.#store.closeMembership(membership.membershipId, 'sprint_ended', outcome, caller.name);
        }
        if (successor !== null) {
          for (const membership of open) {
            if (outcomes.get(membership.membershipId) !== 'carried') continue;
            // A new open row; the old row is never mutated or deleted.
            this.#store.insertCarryover(successor.id, membership.backlogItemId, caller.name);
          }
        }
        this.#store.setCompleted(id, successor === null ? null : successor.id);
        return this.#detailOr404(id);
      }),
    );
  }

  async cancel(caller: Caller, id: number): Promise<SprintDetail> {
    this.#require(caller, 'plan');
    const sprint = this.#sprintOr404(id);
    this.#requireAccess(caller, sprint.project);
    return this.#write(() =>
      this.#store.transaction(() => {
        const current = this.#sprintOr404(id);
        if (isTerminal(current.status)) {
          throw new AppError(409, 'sprint_conflict', 'a terminal sprint cannot be cancelled');
        }
        // Close first, then the terminal write (the completion order rule).
        for (const membership of this.#store.openItems(id)) {
          this.#store.closeMembership(membership.membershipId, 'sprint_ended', 'dropped', caller.name);
        }
        this.#store.setCancelled(id);
        return this.#detailOr404(id);
      }),
    );
  }

  async addItem(caller: Caller, id: number, backlogItemId: number): Promise<SprintDetail> {
    this.#require(caller, 'plan');
    const sprint = this.#sprintOr404(id);
    this.#requireAccess(caller, sprint.project);
    return this.#write(() =>
      this.#store.transaction(() => {
        const current = this.#sprintOr404(id);
        if (isTerminal(current.status)) {
          throw new AppError(409, 'sprint_conflict', 'a terminal sprint cannot take memberships');
        }
        const item = this.#backlog.findById(backlogItemId);
        if (item === null) {
          throw new AppError(404, 'item_not_found', `backlog item ${backlogItemId} not found`);
        }
        if (item.projectId !== current.projectId) {
          throw new AppError(409, 'project_mismatch', 'the item belongs to another project');
        }
        if (item.status !== 'ready') {
          throw new AppError(409, 'item_not_ready', 'only a ready item can be scheduled');
        }
        // One open membership per item across the whole project, not just this
        // sprint: the partial unique index is item-global.
        if (this.#store.findOpenMembershipForItem(backlogItemId) !== null) {
          throw new AppError(409, 'item_already_scheduled', 'the item is already scheduled');
        }
        this.#store.addItem({ sprintId: id, backlogItemId, addedBy: caller.name });
        return this.#detailOr404(id);
      }),
    );
  }

  async removeItem(caller: Caller, id: number, backlogItemId: number): Promise<SprintDetail> {
    this.#require(caller, 'plan');
    const sprint = this.#sprintOr404(id);
    this.#requireAccess(caller, sprint.project);
    return this.#write(() =>
      this.#store.transaction(() => {
        const current = this.#sprintOr404(id);
        if (isTerminal(current.status)) {
          throw new AppError(409, 'sprint_conflict', 'a terminal sprint cannot change memberships');
        }
        const membership = this.#store.findOpenMembership(id, backlogItemId);
        if (membership === null) {
          // A never-added or already closed membership: nothing to unschedule.
          throw new AppError(404, 'item_not_found', `backlog item ${backlogItemId} is not scheduled`);
        }
        this.#store.closeMembership(membership.id, 'unscheduled', 'dropped', caller.name);
        return this.#detailOr404(id);
      }),
    );
  }

  #require(caller: Caller, capability: Capability): void {
    requireCapability(caller, this.#store.roles(), capability);
  }

  #requireAccess(caller: Caller, project: string): void {
    requireProjectAccess(caller, project);
  }

  async #projectByName(name: string): Promise<{ id: number; name: string }> {
    const projects = await this.#listProjects();
    const project = projects.find((entry) => entry.name === name);
    if (project === undefined) {
      throw new AppError(404, 'project_not_found', `project ${name} not found`);
    }
    return project;
  }

  #sprintOr404(id: number): SprintRecord {
    const sprint = this.#store.findById(id);
    if (sprint === null) throw new AppError(404, 'sprint_not_found', `sprint ${id} not found`);
    return sprint;
  }

  #detailOr404(id: number): SprintDetail {
    const detail = this.#store.detail(id);
    if (detail === null) throw new AppError(404, 'sprint_not_found', `sprint ${id} not found`);
    return detail;
  }

  #validateName(name: string): void {
    if (name.trim() === '' || name.length > NAME_LIMIT) {
      throw new AppError(400, 'validation_error', `name must be 1 to ${NAME_LIMIT} characters`);
    }
  }

  #validateDates(startDate: string | null, endDate: string | null): void {
    if (startDate === null && endDate === null) return;
    if (startDate === null || endDate === null) {
      throw new AppError(400, 'validation_error', 'start_date and end_date are both-or-neither');
    }
    if (!validDate(startDate) || !validDate(endDate)) {
      throw new AppError(400, 'validation_error', 'dates must be real YYYY-MM-DD calendar dates');
    }
    if (endDate < startDate) {
      throw new AppError(400, 'validation_error', 'end_date must be on or after start_date');
    }
  }

  /** A second writer's lock is retryable; a lost one-active/membership race maps
   *  to the same refusal the pre-check would have produced. */
  #write<T>(fn: () => T): T {
    try {
      return fn();
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'SQLITE_BUSY' || code === 'SQLITE_BUSY_SNAPSHOT') {
        throw new AppError(503, 'database_busy', 'the database is busy; retry the request');
      }
      // SQLite reports the violated COLUMNS, never the index name:
      // `UNIQUE constraint failed: sprint_items.backlog_item_id` and
      // `UNIQUE constraint failed: sprints.project_id`. The trailing `$` keeps
      // the number index (`sprints.project_id, sprints.number`) out of the
      // active-sprint mapping.
      const message = (err as { message?: string }).message ?? '';
      if (code === 'SQLITE_CONSTRAINT_UNIQUE') {
        if (/UNIQUE constraint failed: sprint_items\.backlog_item_id\b/.test(message)) {
          throw new AppError(409, 'item_already_scheduled', 'the item is already scheduled');
        }
        if (/UNIQUE constraint failed: sprints\.project_id$/.test(message)) {
          throw new AppError(409, 'sprint_already_active', 'the project already has an active sprint');
        }
      }
      throw err;
    }
  }
}

function validDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day!));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month! - 1 &&
    date.getUTCDate() === day
  );
}
