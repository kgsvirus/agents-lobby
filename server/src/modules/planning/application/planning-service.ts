// Planning application - the backlog service (modules/planning/application).
//
// Owns the business rules: capability (`read`/`plan`) and membership gates,
// payload validation, numbering/append ordering, the resequencing algorithm and
// the item lifecycle. Writes run inside an immediate transaction so a second
// connection can never allocate the same number or position.
import { AppError } from '../../../shared/errors/index.js';
import { CAPABILITIES, type Capability } from '../../tasks/domain/capabilities.js';
import {
  capabilitiesOf,
  requireCapability,
  requireProjectAccess,
  type Caller,
} from '../../tasks/application/caller.js';
import {
  ITEM_STATUSES,
  ITEM_TYPES,
  type BacklogItemRecord,
  type ItemStatusFilter,
  type ItemType,
} from '../domain/backlog.js';
import type { BacklogPatch, BacklogStore } from './ports.js';

const TITLE_LIMIT = 200;
const DEFAULT_LIMIT = 25;

export interface CreateBacklogItemInput {
  project: string;
  title: string;
  type: ItemType;
  description?: string | null;
  acceptanceCriteria?: string | null;
  estimate?: number | null;
}

export interface BacklogListFilter {
  project: string;
  status?: ItemStatusFilter;
  type?: ItemType;
  afterPosition?: number;
  afterId?: number;
  limit?: number;
  /** Created-at order (newest/oldest). Absent keeps position ASC + the old cursor. */
  sort?: 'newest' | 'oldest';
  /** The created-at half of the (created_at, id) cursor; paired with afterId. */
  afterCreatedAt?: string;
}

export interface PlanningMeta {
  types: string[];
  statuses: string[];
  capabilities: Capability[];
  /** The caller's identity kind: Done/reopen are human/boss only. */
  callerKind: Caller['kind'];
}

export interface PlanningServiceDeps {
  readonly store: BacklogStore;
  readonly listProjects: () => Promise<ReadonlyArray<{ id: number; name: string }>>;
  /** Tasks linked to the item (0014 `tasks.backlog_item_id`). Read inside the
   *  done() write transaction so the gate uses the current task state. */
  readonly linkedTasksOf: (itemId: number) => ReadonlyArray<{ status: string }>;
  /** Sprint memberships for the item; an open one (`removedAt` null) blocks
   *  the drop and reopen transitions. */
  readonly membershipsOf: (itemId: number) => ReadonlyArray<{ removedAt: string | null }>;
}

export class PlanningService {
  readonly #store: BacklogStore;
  readonly #listProjects: () => Promise<ReadonlyArray<{ id: number; name: string }>>;
  readonly #linkedTasksOf: PlanningServiceDeps['linkedTasksOf'];
  readonly #membershipsOf: PlanningServiceDeps['membershipsOf'];

  constructor(deps: PlanningServiceDeps) {
    this.#store = deps.store;
    this.#listProjects = deps.listProjects;
    this.#linkedTasksOf = deps.linkedTasksOf;
    this.#membershipsOf = deps.membershipsOf;
  }

  async meta(caller: Caller): Promise<PlanningMeta> {
    this.#require(caller, 'read');
    const capabilities = capabilitiesOf(caller, this.#store.roles());
    return {
      types: [...ITEM_TYPES],
      statuses: [...ITEM_STATUSES],
      capabilities: CAPABILITIES.filter((capability) => capabilities.has(capability)),
      callerKind: caller.kind,
    };
  }

  async list(caller: Caller, filter: BacklogListFilter): Promise<BacklogItemRecord[]> {
    this.#require(caller, 'read');
    this.#requireAccess(caller, filter.project);
    const project = await this.#projectByName(filter.project);
    const limit = filter.limit ?? DEFAULT_LIMIT;

    // Created-at order: the cursor is the (created_at, id) pair in the sort
    // direction. Absent sort keeps the position ASC path byte-for-byte below.
    if (filter.sort !== undefined) {
      if ((filter.afterCreatedAt === undefined) !== (filter.afterId === undefined)) {
        throw new AppError(
          400,
          'validation_error',
          'after_created_at and after_id must be sent together',
        );
      }
      if (filter.afterPosition !== undefined) {
        throw new AppError(400, 'validation_error', 'after_position is only valid without sort');
      }
      if (filter.afterId !== undefined) {
        const anchor = this.#store.findById(filter.afterId);
        if (anchor === null || anchor.projectId !== project.id) {
          throw new AppError(404, 'item_not_found', `backlog item ${filter.afterId} not found`);
        }
      }
      return this.#store.listByCreated({
        project: project.name,
        ...(filter.status === undefined ? {} : { status: filter.status }),
        ...(filter.type === undefined ? {} : { type: filter.type }),
        ...(filter.afterCreatedAt === undefined ? {} : { afterCreatedAt: filter.afterCreatedAt }),
        ...(filter.afterId === undefined ? {} : { afterId: filter.afterId }),
        order: filter.sort,
        limit,
      });
    }

    let afterPosition = filter.afterPosition;
    if (filter.afterId !== undefined) {
      const anchor = this.#store.findById(filter.afterId);
      if (anchor === null || anchor.projectId !== project.id) {
        throw new AppError(404, 'item_not_found', `backlog item ${filter.afterId} not found`);
      }
      afterPosition ??= anchor.position;
    }
    const query: Parameters<BacklogStore['list']>[0] = {
      project: project.name,
      limit,
    };
    if (filter.status !== undefined) query.status = filter.status;
    if (filter.type !== undefined) query.type = filter.type;
    if (afterPosition !== undefined) query.afterPosition = afterPosition;
    return this.#store.list(query);
  }

  async create(caller: Caller, input: CreateBacklogItemInput): Promise<BacklogItemRecord> {
    this.#require(caller, 'plan');
    this.#requireAccess(caller, input.project);
    const project = await this.#projectByName(input.project);
    this.#validateTitle(input.title);
    this.#validateEstimate(input.estimate);
    this.#validateType(input.type);
    return this.#write(() =>
      this.#store.transaction(() =>
        this.#store.create({
          projectId: project.id,
          title: input.title,
          description: input.description ?? null,
          acceptanceCriteria: input.acceptanceCriteria ?? null,
          type: input.type,
          estimate: input.estimate ?? null,
          createdBy: caller.name,
          createdByKind: caller.kind,
        }),
      ),
    );
  }

  async update(caller: Caller, id: number, patch: BacklogPatch): Promise<BacklogItemRecord> {
    this.#require(caller, 'plan');
    const item = this.#itemOr404(id);
    this.#requireAccess(caller, item.project);
    if (patch.title !== undefined) this.#validateTitle(patch.title);
    if (patch.estimate !== undefined) this.#validateEstimate(patch.estimate);
    if (patch.type !== undefined) this.#validateType(patch.type);
    // The ready-AC CHECK must hold for the POST-patch row. Validating before
    // writing keeps the refusal a 400 instead of a constraint failure halfway
    // through a multi-field update.
    const acceptance =
      patch.acceptanceCriteria !== undefined ? patch.acceptanceCriteria : item.acceptanceCriteria;
    if (item.status === 'ready' && (acceptance === null || acceptance.trim() === '')) {
      throw new AppError(
        400,
        'validation_error',
        'ready requires a non-empty acceptance criterion',
      );
    }
    const applied = Object.values(patch).some((value) => value !== undefined);
    if (applied) {
      // One immediate transaction: a multi-field update is all-or-nothing. The
      // status is re-read here because another request may have marked the item
      // ready after the pre-read; validating the stale row would let the write
      // hit the ready-AC CHECK and surface as HTTP 500 (NEW-02).
      this.#write(() =>
        this.#store.transaction(() => {
          const current = this.#itemOr404(id);
          const currentAcceptance =
            patch.acceptanceCriteria !== undefined
              ? patch.acceptanceCriteria
              : current.acceptanceCriteria;
          if (
            current.status === 'ready' &&
            (currentAcceptance === null || currentAcceptance.trim() === '')
          ) {
            throw new AppError(
              400,
              'validation_error',
              'ready requires a non-empty acceptance criterion',
            );
          }
          this.#store.update(id, patch);
        }),
      );
    }
    return this.#itemOr404(id);
  }

  /** Places the item immediately after `afterId` (front for null) and rewrites
   *  positions 1..N in one transaction. A self-move is a no-op. */
  async move(caller: Caller, id: number, afterId: number | null): Promise<BacklogItemRecord> {
    this.#require(caller, 'plan');
    const item = this.#itemOr404(id);
    this.#requireAccess(caller, item.project);
    if (afterId === id) return item;
    const anchor = afterId === null ? null : this.#store.findById(afterId);
    if (afterId !== null && (anchor === null || anchor.projectId !== item.projectId)) {
      throw new AppError(404, 'item_not_found', `backlog item ${afterId} not found`);
    }
    if (item.status === 'dropped') {
      throw new AppError(409, 'item_dropped', 'a dropped item cannot be reordered');
    }

    return this.#write(() =>
      this.#store.transaction(() => {
        const current = this.#itemOr404(id);
        if (current.status === 'dropped') {
          throw new AppError(409, 'item_dropped', 'a dropped item cannot be reordered');
        }
        // SQLite treats a negative LIMIT as "no limit": resequencing must see
        // every sibling, not a page.
        const siblings = this.#store.list({ project: current.project, limit: -1 });
        const without = siblings.filter((sibling) => sibling.id !== id);
        let index = 0;
        if (afterId !== null) {
          index = without.findIndex((sibling) => sibling.id === afterId);
          if (index < 0) throw new AppError(404, 'item_not_found', `backlog item ${afterId} not found`);
          index += 1;
        }
        const order = [...without.slice(0, index), current, ...without.slice(index)];
        const unchanged =
          order.length === siblings.length &&
          order.every((entry, position) => entry.id === siblings[position]?.id);
        if (!unchanged) {
          this.#store.applyPositions(current.projectId, order.map((entry) => entry.id));
        }
        return this.#itemOr404(id);
      }),
    );
  }

  async ready(caller: Caller, id: number): Promise<BacklogItemRecord> {
    this.#require(caller, 'plan');
    const item = this.#itemOr404(id);
    this.#requireAccess(caller, item.project);
    return this.#write(() =>
      this.#store.transaction(() => {
        const current = this.#itemOr404(id);
        // Status precedence first: a terminal item is refused by state, not by
        // the acceptance-criterion gate.
        if (current.status === 'dropped') {
          throw new AppError(409, 'item_dropped', 'a dropped item cannot become ready');
        }
        if (current.status === 'done') {
          throw new AppError(409, 'status_conflict', 'a done item cannot become ready');
        }
        // The type is NOT NULL by construction; the criterion is the AC block.
        if (current.acceptanceCriteria === null || current.acceptanceCriteria.trim() === '') {
          throw new AppError(400, 'validation_error', 'ready requires a non-empty acceptance criterion');
        }
        if (current.status === 'open') this.#store.setReady(id);
        return this.#itemOr404(id);
      }),
    );
  }

  async drop(caller: Caller, id: number, reasonInput?: string): Promise<BacklogItemRecord> {
    this.#require(caller, 'plan');
    const item = this.#itemOr404(id);
    this.#requireAccess(caller, item.project);
    // A blank reason is no reason; the column stays null for a reasonless drop.
    const reason = reasonInput === undefined || reasonInput.trim() === '' ? null : reasonInput.trim();
    return this.#write(() =>
      this.#store.transaction(() => {
        const current = this.#itemOr404(id);
        if (current.status === 'dropped') return current;
        if (current.status === 'done') {
          throw new AppError(409, 'status_conflict', 'a done item cannot be dropped');
        }
        if (this.#membershipsOf(id).some((membership) => membership.removedAt === null)) {
          throw new AppError(409, 'item_scheduled', 'a scheduled item cannot be dropped');
        }
        this.#store.setDropped(id, reason);
        return this.#itemOr404(id);
      }),
    );
  }

  async done(
    caller: Caller,
    id: number,
    overrideReason?: string,
  ): Promise<BacklogItemRecord> {
    this.#require(caller, 'plan');
    const item = this.#itemOr404(id);
    this.#requireAccess(caller, item.project);
    // The status precedence and the linked-task gate both run inside the write
    // transaction. Reading the tasks outside it (the Stage 1/2 shape) let a
    // task transition between the pre-read and the write decide on stale data.
    return this.#write(() =>
      this.#store.transaction(() => {
        const current = this.#itemOr404(id);
        if (current.status === 'dropped') {
          throw new AppError(409, 'item_dropped', 'a dropped item cannot be completed');
        }
        if (current.status === 'done') return current;
        if (current.status === 'open') {
          throw new AppError(409, 'item_not_ready', 'only a ready item can be completed');
        }
        const linked = this.#linkedTasksOf(id);
        const allDone = linked.length > 0 && linked.every((task) => task.status === 'Done');
        let override: { actor: string; reason: string } | null = null;
        if (!allDone) {
          if (overrideReason === undefined || overrideReason.trim() === '') {
            throw new AppError(409, 'item_not_completable', 'the linked tasks are not all Done', {
              reason: linked.length === 0 ? 'no_linked_tasks' : 'open_tasks',
            });
          }
          if (caller.kind !== 'human' && caller.kind !== 'boss') {
            throw new AppError(403, 'override_forbidden', 'only the human or the boss may override');
          }
          override = { actor: caller.name, reason: overrideReason };
        }
        this.#store.setDone(id, override);
        return this.#itemOr404(id);
      }),
    );
  }

  /** done/dropped -> open, clearing the override trio and dropped_at. */
  async reopen(caller: Caller, id: number): Promise<BacklogItemRecord> {
    this.#require(caller, 'plan');
    if (caller.kind !== 'human' && caller.kind !== 'boss') {
      throw new AppError(403, 'human_only', 'only the human or the boss may reopen an item');
    }
    const item = this.#itemOr404(id);
    this.#requireAccess(caller, item.project);
    return this.#write(() =>
      this.#store.transaction(() => {
        const current = this.#itemOr404(id);
        if (current.status === 'open') return current;
        if (current.status === 'ready') {
          throw new AppError(409, 'status_conflict', 'a ready item is not terminal');
        }
        if (this.#membershipsOf(id).some((membership) => membership.removedAt === null)) {
          throw new AppError(409, 'item_scheduled', 'a scheduled item cannot be reopened');
        }
        this.#store.setOpen(id);
        return this.#itemOr404(id);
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

  #itemOr404(id: number): BacklogItemRecord {
    const item = this.#store.findById(id);
    if (item === null) throw new AppError(404, 'item_not_found', `backlog item ${id} not found`);
    return item;
  }

  #validateTitle(title: string): void {
    if (title.length < 1 || title.length > TITLE_LIMIT) {
      throw new AppError(400, 'validation_error', `title must be 1 to ${TITLE_LIMIT} characters`);
    }
  }

  #validateEstimate(estimate: number | null | undefined): void {
    if (estimate === null || estimate === undefined) return;
    if (!Number.isInteger(estimate) || estimate < 1 || estimate > 13) {
      throw new AppError(400, 'validation_error', 'estimate must be an integer from 1 to 13');
    }
  }

  #validateType(type: ItemType | undefined): void {
    if (type !== undefined && !ITEM_TYPES.includes(type)) {
      throw new AppError(400, 'validation_error', `type ${type} is not a backlog type`);
    }
  }

  /** A second writer's lock is a retryable condition, not a server fault. */
  #write<T>(fn: () => T): T {
    try {
      return fn();
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'SQLITE_BUSY' || code === 'SQLITE_BUSY_SNAPSHOT') {
        throw new AppError(503, 'database_busy', 'the database is busy; retry the request');
      }
      throw err;
    }
  }
}
