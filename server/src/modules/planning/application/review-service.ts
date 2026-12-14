// Review/retrospective service (modules/planning/application).
//
// Reviews and retrospectives exist only for terminal sprints and are written
// once (T6/T8 enforce immutability). Actions may change after the sprint ends
// and may become a backlog item exactly once, in one transaction.
import { AppError } from '../../../shared/errors/index.js';
import type { EventBus } from '../../../infrastructure/events/bus.js';
import type { Capability } from '../../tasks/domain/capabilities.js';
import {
  requireCapability,
  requireProjectAccess,
  type Caller,
} from '../../tasks/application/caller.js';
import type { BacklogItemRecord } from '../domain/backlog.js';
import type { SprintRecord } from '../domain/sprint.js';
import {
  RETRO_ACTION_STATUSES,
  type RetroActionRecord,
  type RetroActionStatus,
  type SprintRetrospectiveRecord,
  type SprintReviewRecord,
} from '../domain/review.js';
import type { NewBacklogItem } from './ports.js';
import type { ReviewStore } from './review-ports.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TITLE_LIMIT = 200;

export interface CreateReviewInput {
  outcome: string;
  completedSummary: string;
  incompleteSummary: string;
  stakeholderFeedback?: string | null;
  reviewDate: string;
  participants: readonly string[];
}

export interface ReviewServiceDeps {
  readonly store: ReviewStore;
  readonly sprints: { findById(id: number): SprintRecord | null };
  /** The backlog creator joins this module's transaction. */
  readonly backlog: { create(input: NewBacklogItem): BacklogItemRecord };
  readonly isKnownPrincipal: (name: string) => boolean;
  /** #8: a deleted action is audited by an event, not by the row. */
  readonly bus: Pick<EventBus, 'transaction'>;
}

export class ReviewService {
  readonly #store: ReviewStore;
  readonly #sprints: ReviewServiceDeps['sprints'];
  readonly #backlog: ReviewServiceDeps['backlog'];
  readonly #isKnownPrincipal: ReviewServiceDeps['isKnownPrincipal'];
  readonly #bus: ReviewServiceDeps['bus'];

  constructor(deps: ReviewServiceDeps) {
    this.#store = deps.store;
    this.#sprints = deps.sprints;
    this.#backlog = deps.backlog;
    this.#isKnownPrincipal = deps.isKnownPrincipal;
    this.#bus = deps.bus;
  }

  async getReview(caller: Caller, sprintId: number): Promise<SprintReviewRecord | null> {
    this.#require(caller, 'read');
    const sprint = this.#sprintOr404(sprintId);
    requireProjectAccess(caller, sprint.project);
    return this.#store.findReview(sprintId);
  }

  async createReview(
    caller: Caller,
    sprintId: number,
    input: CreateReviewInput,
  ): Promise<SprintReviewRecord> {
    this.#require(caller, 'plan');
    const sprint = this.#sprintOr404(sprintId);
    requireProjectAccess(caller, sprint.project);
    this.#assertTerminal(sprint);
    this.#validateReview(input);
    return this.#write(() =>
      this.#store.transaction(() => {
        const current = this.#sprintOr404(sprintId);
        this.#assertTerminal(current);
        if (this.#store.findReview(sprintId) !== null) {
          throw new AppError(409, 'review_exists', 'a review already exists for this sprint');
        }
        return this.#store.insertReview({
          sprintId,
          outcome: input.outcome,
          completedSummary: input.completedSummary,
          incompleteSummary: input.incompleteSummary,
          stakeholderFeedback: input.stakeholderFeedback ?? null,
          reviewDate: input.reviewDate,
          participantsJson: JSON.stringify(input.participants),
          author: caller.name,
          createdAt: new Date().toISOString(),
        });
      }),
    );
  }

  async getRetro(
    caller: Caller,
    sprintId: number,
  ): Promise<{ retro: SprintRetrospectiveRecord | null; actions: RetroActionRecord[] }> {
    this.#require(caller, 'read');
    const sprint = this.#sprintOr404(sprintId);
    requireProjectAccess(caller, sprint.project);
    return {
      retro: this.#store.findRetro(sprintId),
      actions: this.#store.actionsOf(sprintId),
    };
  }

  async createRetro(
    caller: Caller,
    sprintId: number,
    input: { wentWell: string; didNotGoWell: string },
  ): Promise<SprintRetrospectiveRecord> {
    this.#require(caller, 'plan');
    const sprint = this.#sprintOr404(sprintId);
    requireProjectAccess(caller, sprint.project);
    this.#assertTerminal(sprint);
    if (input.wentWell.trim() === '' || input.didNotGoWell.trim() === '') {
      throw new AppError(400, 'validation_error', 'both retrospective summaries are required');
    }
    return this.#write(() =>
      this.#store.transaction(() => {
        const current = this.#sprintOr404(sprintId);
        this.#assertTerminal(current);
        if (this.#store.findRetro(sprintId) !== null) {
          throw new AppError(409, 'retro_exists', 'a retrospective already exists for this sprint');
        }
        return this.#store.insertRetro({
          sprintId,
          wentWell: input.wentWell,
          didNotGoWell: input.didNotGoWell,
          author: caller.name,
          createdAt: new Date().toISOString(),
        });
      }),
    );
  }

  async createAction(
    caller: Caller,
    sprintId: number,
    input: { text: string; owner: string },
  ): Promise<RetroActionRecord> {
    this.#require(caller, 'plan');
    const sprint = this.#sprintOr404(sprintId);
    requireProjectAccess(caller, sprint.project);
    this.#assertTerminal(sprint);
    if (input.text.trim() === '') {
      throw new AppError(400, 'validation_error', 'action text is required');
    }
    if (input.owner.trim() === '' || !this.#isKnownPrincipal(input.owner)) {
      throw new AppError(400, 'validation_error', `${input.owner} is not a known principal`);
    }
    const now = new Date().toISOString();
    return this.#write(() =>
      this.#store.transaction(() =>
        this.#store.insertAction({
          sprintId,
          text: input.text,
          owner: input.owner,
          createdBy: caller.name,
          createdAt: now,
          updatedAt: now,
        }),
      ),
    );
  }

  async setActionStatus(
    caller: Caller,
    sprintId: number,
    actionId: number,
    status: RetroActionStatus,
  ): Promise<RetroActionRecord> {
    this.#require(caller, 'plan');
    const sprint = this.#sprintOr404(sprintId);
    requireProjectAccess(caller, sprint.project);
    if (!RETRO_ACTION_STATUSES.includes(status)) {
      throw new AppError(400, 'validation_error', 'unknown retrospective action status');
    }
    if (this.#store.findAction(sprintId, actionId) === null) {
      throw new AppError(404, 'action_not_found', `action ${actionId} not found`);
    }
    this.#store.setActionStatus(sprintId, actionId, status);
    return this.#store.findAction(sprintId, actionId)!;
  }

  /** #8: the row goes, the deletion stays auditable as an event. Guarded
   *  exactly like the other action writes (plan + membership). */
  async deleteAction(caller: Caller, sprintId: number, actionId: number): Promise<void> {
    this.#require(caller, 'plan');
    const sprint = this.#sprintOr404(sprintId);
    requireProjectAccess(caller, sprint.project);
    if (this.#store.findAction(sprintId, actionId) === null) {
      throw new AppError(404, 'action_not_found', `action ${actionId} not found`);
    }
    this.#write(() =>
      this.#bus.transaction((persist) => {
        if (!this.#store.deleteAction(sprintId, actionId)) {
          throw new AppError(404, 'action_not_found', `action ${actionId} not found`);
        }
        persist('sprint.retro_action.deleted', {
          sprintId,
          actionId,
          project: sprint.project,
          actor: caller.name,
        });
      }),
    );
  }

  /** Create the backlog item and link it in one transaction; only once. */
  async linkActionToBacklog(
    caller: Caller,
    sprintId: number,
    actionId: number,
  ): Promise<{ action: RetroActionRecord; item: BacklogItemRecord }> {
    this.#require(caller, 'plan');
    const sprint = this.#sprintOr404(sprintId);
    requireProjectAccess(caller, sprint.project);
    this.#assertTerminal(sprint);
    return this.#write(() =>
      this.#store.transaction(() => {
        const action = this.#store.findAction(sprintId, actionId);
        if (action === null) {
          throw new AppError(404, 'action_not_found', `action ${actionId} not found`);
        }
        if (action.backlogItemId !== null) {
          throw new AppError(409, 'action_already_linked', 'the action already has a backlog item');
        }
        if (action.text.length > TITLE_LIMIT) {
          throw new AppError(400, 'validation_error', `action text exceeds ${TITLE_LIMIT} characters`);
        }
        const item = this.#backlog.create({
          projectId: sprint.projectId,
          title: action.text,
          description: null,
          acceptanceCriteria: null,
          type: 'feature',
          estimate: null,
          createdBy: caller.name,
          createdByKind: caller.kind,
        });
        this.#store.linkAction(sprintId, actionId, item.id);
        return { action: this.#store.findAction(sprintId, actionId)!, item };
      }),
    );
  }

  #validateReview(input: CreateReviewInput): void {
    if (
      input.outcome.trim() === '' ||
      input.completedSummary.trim() === '' ||
      input.incompleteSummary.trim() === ''
    ) {
      throw new AppError(400, 'validation_error', 'outcome and both summaries are required');
    }
    if (!validDate(input.reviewDate)) {
      throw new AppError(400, 'validation_error', 'review_date must be a real YYYY-MM-DD date');
    }
    if (!Array.isArray(input.participants)) {
      throw new AppError(400, 'validation_error', 'participants must be an array');
    }
    for (const participant of input.participants) {
      if (typeof participant !== 'string' || participant.trim() === '') {
        throw new AppError(400, 'validation_error', 'participants must be non-empty names');
      }
      if (!this.#isKnownPrincipal(participant)) {
        throw new AppError(400, 'validation_error', `${participant} is not a known principal`);
      }
    }
  }

  #assertTerminal(sprint: SprintRecord): void {
    if (sprint.status !== 'completed' && sprint.status !== 'cancelled') {
      throw new AppError(409, 'sprint_not_terminal', 'the sprint is not terminal');
    }
  }

  #sprintOr404(id: number): SprintRecord {
    const sprint = this.#sprints.findById(id);
    if (sprint === null) throw new AppError(404, 'sprint_not_found', `sprint ${id} not found`);
    return sprint;
  }

  #require(caller: Caller, capability: Capability): void {
    requireCapability(caller, this.#store.roles(), capability);
  }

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
