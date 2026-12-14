// Approvals application - the approval/bypass service (modules/approvals).
//
// Settlement and the Done gate use the current pair's latest decision; the
// overall latest only classifies a bypass kind. Consume inserts the approval
// FIRST, then conditionally consumes the authorisation in one IMMEDIATE
// transaction, so FK 1 / FK 2 and T17 all hold at every step.
import { AppError } from '../../../shared/errors/index.js';
import type { Capability } from '../../tasks/domain/capabilities.js';
import {
  requireCapability,
  requireHuman,
  requireProjectAccess,
  type Caller,
} from '../../tasks/application/caller.js';
import {
  authorizationState,
  satisfiesGate,
  type ApprovalRecord,
  type ApprovalTask,
  type AuthorizationRecord,
  type AuthorizationView,
  type BypassKind,
} from '../domain/approval.js';
import type { ApprovalStore, ApprovalVerdicts } from './ports.js';

const TTL_DEFAULT_HOURS = 24;
const TTL_MAX_HOURS = 168;

export interface ApprovalServiceDeps {
  readonly store: ApprovalStore;
  readonly isBoss: (name: string) => boolean;
  readonly verdicts?: ApprovalVerdicts;
}

export interface CreateAuthorizationInput {
  authorizedBoss: string;
  reason: string;
  ttlHours?: number;
  revision?: number;
  implementationRef?: string | null;
}

export interface ApprovalListView {
  taskId: number;
  revision: number;
  implementationRef: string | null;
  implementationRefNorm: string;
  callerKind: Caller['kind'];
  latestForPair: ApprovalRecord | null;
  latestOverall: ApprovalRecord | null;
  approvals: ApprovalRecord[];
  authorizations: AuthorizationView[];
}

export class ApprovalService {
  readonly #store: ApprovalStore;
  readonly #isBoss: (name: string) => boolean;
  readonly #verdicts: ApprovalVerdicts;

  constructor(deps: ApprovalServiceDeps) {
    this.#store = deps.store;
    this.#isBoss = deps.isBoss;
    this.#verdicts = deps.verdicts ?? {
      findById: () => null,
      hasFailedVerdict: () => false,
    };
  }

  async list(caller: Caller, taskId: number): Promise<ApprovalListView> {
    this.#require(caller, 'read');
    const task = this.#taskOr404(taskId);
    requireProjectAccess(caller, task.project);
    const now = this.#store.now();
    const order = { live: 0, expired: 1, consumed: 2, revoked: 3, superseded: 4 } as const;
    const authorizations = this.#store
      .authorizationsOf(taskId)
      .map((record) => ({ ...record, state: authorizationState(record, now) }))
      .sort((a, b) => order[a.state] - order[b.state] || a.id - b.id);
    return {
      taskId,
      revision: task.revision,
      implementationRef: task.implementationRef,
      implementationRefNorm: task.implementationRefNorm,
      callerKind: caller.kind,
      latestForPair: this.#store.latestForPair(taskId, task.revision, task.implementationRefNorm),
      latestOverall: this.#store.latestOverall(taskId),
      approvals: this.#store.approvalsOf(taskId),
      authorizations,
    };
  }

  async recordDecision(
    caller: Caller,
    taskId: number,
    decision: 'approved' | 'rejected',
    body?: string | null,
    verdictId?: number,
  ): Promise<ApprovalRecord> {
    this.#require(caller, 'approve');
    const task = this.#taskOr404(taskId);
    requireProjectAccess(caller, task.project);
    return this.#write(() =>
      this.#store.transaction(() => {
        // Bind to the CURRENT pair, re-read inside the transaction.
        const current = this.#taskOr404(taskId);
        if (decision === 'approved' && this.#isSelfApproval(caller.name, current)) {
          throw new AppError(409, 'self_approval', 'a task cannot be self-approved');
        }
        const latest = this.#store.latestForPair(
          taskId,
          current.revision,
          current.implementationRefNorm,
        );
        if (decision === 'approved') {
          if (latest !== null && satisfiesGate(latest.decision)) {
            throw new AppError(409, 'approval_exists', 'the current pair is already settled');
          }
          if (latest !== null && latest.decision === 'rejected') {
            throw new AppError(409, 'approval_rejected', 'the current pair was rejected');
          }
          if (
            this.#verdicts.hasFailedVerdict(
              taskId,
              current.revision,
              current.implementationRefNorm,
            )
          ) {
            throw new AppError(409, 'approval_rejected', 'the current pair has a failed verdict');
          }
          if (verdictId === undefined) {
            throw new AppError(409, 'verdict_required', 'an approval must cite a verdict');
          }
          const cited = this.#verdicts.findById(verdictId);
          if (
            cited === null ||
            cited.taskId !== taskId ||
            cited.revision !== current.revision ||
            cited.implementationRefNorm !== current.implementationRefNorm
          ) {
            throw new AppError(409, 'verdict_mismatch', 'the verdict is bound to another pair');
          }
          if (cited.decision !== 'pass') {
            throw new AppError(409, 'approval_rejected', 'the cited verdict failed');
          }
          return this.#store.insertApproval({
            taskId,
            revision: current.revision,
            implementationRef: current.implementationRef,
            implementationRefNorm: current.implementationRefNorm,
            decision,
            bypassKind: null,
            bypassAuthorizationId: null,
            humanAuthorizer: null,
            bossActor: null,
            overriddenApprovalId: null,
            verdictId: cited.id,
            actor: caller.name,
            actorKind: caller.kind,
            body: body ?? null,
          });
        }
        return this.#store.insertApproval({
          taskId,
          revision: current.revision,
          implementationRef: current.implementationRef,
          implementationRefNorm: current.implementationRefNorm,
          decision,
          bypassKind: null,
          bypassAuthorizationId: null,
          humanAuthorizer: null,
          bossActor: null,
          overriddenApprovalId: null,
          verdictId: null,
          actor: caller.name,
          actorKind: caller.kind,
          body: body ?? null,
        });
      }),
    );
  }

  async createAuthorization(
    caller: Caller,
    taskId: number,
    input: CreateAuthorizationInput,
  ): Promise<AuthorizationView> {
    requireHuman(caller);
    const task = this.#taskOr404(taskId);
    requireProjectAccess(caller, task.project);
    if (!this.#isBoss(input.authorizedBoss)) {
      throw new AppError(400, 'invalid_boss', `${input.authorizedBoss} is not a boss principal`);
    }
    if (input.reason.trim() === '') {
      throw new AppError(400, 'validation_error', 'a bypass reason is required');
    }
    const ttl = input.ttlHours ?? TTL_DEFAULT_HOURS;
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > TTL_MAX_HOURS) {
      throw new AppError(400, 'validation_error', `ttl_hours must be an integer from 1 to ${TTL_MAX_HOURS}`);
    }
    const binding = this.#resolveBinding(task, input);
    return this.#write(() =>
      this.#store.transaction(() => {
        const current = this.#taskOr404(taskId);
        const pair = this.#assertCurrentBinding(current, binding);
        const settled = this.#store.latestForPair(taskId, pair.revision, pair.implementationRefNorm);
        if (settled !== null && satisfiesGate(settled.decision)) {
          throw new AppError(409, 'approval_exists', 'the current pair is already settled');
        }
        const live = this.#store.latestLiveAuthorization(
          taskId,
          pair.revision,
          pair.implementationRefNorm,
        );
        if (live !== null) {
          // The DB clock decides expiry inside the T7-bounded supersede. A
          // zero-row result means it is still live (not expired), not an error.
          const changes = this.#store.supersede(live.id);
          if (changes === 0) {
            const after = this.#store.findAuthorization(live.id);
            if (after !== null && after.terminalKind === null) {
              throw new AppError(
                409,
                'bypass_authorization_exists',
                'a live bypass authorisation already exists for this pair',
              );
            }
          }
        }
        const authorizedAt = this.#store.now();
        const expiresAt = new Date(
          Date.parse(authorizedAt) + ttl * 60 * 60 * 1000,
        ).toISOString();
        return this.#authorizationView(
          this.#store.insertAuthorization({
            taskId,
            revision: pair.revision,
            implementationRef: pair.implementationRef,
            implementationRefNorm: pair.implementationRefNorm,
            authorizedBoss: input.authorizedBoss,
            reason: input.reason,
            authorizedBy: caller.name,
            authorizedAt,
            expiresAt,
          }),
          this.#store.now(),
        );
      }),
    );
  }

  async revoke(caller: Caller, taskId: number, authorizationId: number): Promise<AuthorizationView> {
    requireHuman(caller);
    const task = this.#taskOr404(taskId);
    requireProjectAccess(caller, task.project);
    return this.#write(() =>
      this.#store.transaction(() => {
        const auth = this.#authorizationOr404(authorizationId);
        if (auth.taskId !== taskId) {
          throw new AppError(403, 'bypass_unauthorized', 'the authorisation belongs to another task');
        }
        this.#assertNotTerminal(auth);
        const changes = this.#store.revokeAuthorization({
          id: auth.id,
          taskId,
          revokedBy: caller.name,
        });
        if (changes === 0) {
          this.#terminalRefusal(auth.id);
        }
        return this.#authorizationView(this.#authorizationOr404(auth.id), this.#store.now());
      }),
    );
  }

  /** Boss-only consumption of the caller's own authorisation. */
  async consume(caller: Caller, taskId: number, authorizationId: number): Promise<ApprovalRecord> {
    if (caller.kind !== 'boss') {
      throw new AppError(403, 'boss_only', 'only the boss may consume a bypass authorisation');
    }
    const task = this.#taskOr404(taskId);
    requireProjectAccess(caller, task.project);
    const run = (): ApprovalRecord =>
      this.#write(() =>
        this.#store.transaction(() => {
          const auth = this.#authorizationOr404(authorizationId);
          if (auth.taskId !== taskId) {
            throw new AppError(403, 'bypass_unauthorized', 'the authorisation belongs to another task');
          }
          if (auth.authorizedBoss !== caller.name) {
            throw new AppError(403, 'bypass_wrong_actor', 'only the named boss may consume this authorisation');
          }
          this.#assertNotTerminal(auth);
          if (auth.expiresAt <= this.#store.now()) {
            throw new AppError(409, 'bypass_expired', 'the authorisation has expired');
          }
          const current = this.#taskOr404(taskId);
          if (
            auth.revision !== current.revision ||
            auth.implementationRefNorm !== current.implementationRefNorm
          ) {
            throw new AppError(409, 'bypass_stale', 'the authorisation is bound to a stale pair');
          }
          const latestPair = this.#store.latestForPair(
            taskId,
            auth.revision,
            auth.implementationRefNorm,
          );
          if (latestPair !== null && satisfiesGate(latestPair.decision)) {
            throw new AppError(409, 'approval_exists', 'the current pair is already settled');
          }
          const { kind, overriddenApprovalId } = this.#classify(
            caller.name,
            current,
            auth.revision,
            auth.implementationRefNorm,
          );
          // Approval first: FK1 and T17 validate, then FK2 can name it.
          const approval = this.#store.insertApproval({
            taskId,
            revision: auth.revision,
            implementationRef: auth.implementationRef,
            implementationRefNorm: auth.implementationRefNorm,
            decision: 'bypass',
            bypassKind: kind,
            bypassAuthorizationId: auth.id,
            humanAuthorizer: auth.authorizedBy,
            bossActor: caller.name,
            overriddenApprovalId,
            verdictId: null,
            actor: caller.name,
            actorKind: 'boss',
            body: null,
          });
          const changes = this.#store.consumeAuthorization({
            id: auth.id,
            taskId,
            revision: auth.revision,
            implementationRefNorm: auth.implementationRefNorm,
            authorizedBoss: caller.name,
            approvalId: approval.id,
          });
          if (changes === 0) {
            // Roll the approval back with the zero-row consume (TX-01).
            const after = this.#store.findAuthorization(auth.id);
            if (after?.terminalKind === 'consumed') {
              throw new AppError(409, 'bypass_consumed', 'the authorisation was consumed concurrently');
            }
            if (after?.terminalKind === 'revoked') {
              throw new AppError(409, 'bypass_revoked', 'the authorisation was revoked concurrently');
            }
            if (after?.terminalKind === 'superseded') {
              throw new AppError(409, 'bypass_superseded', 'the authorisation was superseded concurrently');
            }
            throw new AppError(409, 'bypass_expired', 'the authorisation is no longer consumable');
          }
          return approval;
        }),
      );

    try {
      return run();
    } catch (err) {
      // T17 can still abort at the exact expiry boundary when the DB clock
      // advances between the pre-check and the INSERT. Map that to the contract
      // refusal; the transaction rolled the approval back.
      if (isTriggerAbort(err)) {
        const after = this.#store.findAuthorization(authorizationId);
        if (after?.terminalKind === 'consumed') {
          throw new AppError(409, 'bypass_consumed', 'the authorisation was consumed concurrently');
        }
        if (after?.terminalKind === 'revoked') {
          throw new AppError(409, 'bypass_revoked', 'the authorisation was revoked concurrently');
        }
        if (after?.terminalKind === 'superseded') {
          throw new AppError(409, 'bypass_superseded', 'the authorisation was superseded concurrently');
        }
        throw new AppError(409, 'bypass_expired', 'the authorisation is no longer consumable');
      }
      throw err;
    }
  }

  #resolveBinding(
    task: ApprovalTask,
    input: CreateAuthorizationInput,
  ): { revision: number; implementationRef: string | null; implementationRefNorm: string } {
    const revision = input.revision ?? task.revision;
    if (revision !== task.revision) {
      throw new AppError(409, 'revision_conflict', 'the revision does not match the task');
    }
    let implementationRef = task.implementationRef;
    if (input.implementationRef !== undefined) {
      if (input.implementationRef !== null && input.implementationRef.trim() === '') {
        throw new AppError(400, 'validation_error', 'implementation_ref must not be empty');
      }
      implementationRef = input.implementationRef;
    }
    const norm = implementationRef ?? '';
    if (norm !== task.implementationRefNorm) {
      throw new AppError(409, 'bypass_stale', 'the reference does not match the task');
    }
    return { revision, implementationRef, implementationRefNorm: norm };
  }

  #assertCurrentBinding(
    task: ApprovalTask,
    binding: { revision: number; implementationRef: string | null; implementationRefNorm: string },
  ): { revision: number; implementationRef: string | null; implementationRefNorm: string } {
    if (binding.revision !== task.revision) {
      throw new AppError(409, 'revision_conflict', 'the task revision changed');
    }
    if (binding.implementationRefNorm !== task.implementationRefNorm) {
      throw new AppError(409, 'bypass_stale', 'the task reference changed');
    }
    return binding;
  }

  #classify(
    boss: string,
    task: ApprovalTask,
    revision: number,
    implementationRefNorm: string,
  ): { kind: BypassKind; overriddenApprovalId: number | null } {
    const overall = this.#store.latestOverall(task.id);
    if (overall === null) {
      return {
        kind: this.#isSelfApproval(boss, task) ? 'self_approval' : 'missing',
        overriddenApprovalId: null,
      };
    }
    if (overall.revision === revision && overall.implementationRefNorm === implementationRefNorm) {
      // The pair's latest does not satisfy the gate, so it is a rejection.
      return { kind: 'rejected', overriddenApprovalId: overall.id };
    }
    if (overall.revision === revision) {
      return { kind: 'ref_mismatch', overriddenApprovalId: overall.id };
    }
    return { kind: 'stale', overriddenApprovalId: overall.id };
  }

  #isSelfApproval(actor: string, task: ApprovalTask): boolean {
    return (
      (task.assignee !== null && task.assignee === actor) ||
      (task.createdBy !== null && task.createdBy === actor)
    );
  }

  #terminalRefusal(authorizationId: number): never {
    const auth = this.#store.findAuthorization(authorizationId);
    this.#assertNotTerminal(auth);
    throw new AppError(409, 'approval_exists', 'the authorisation changed concurrently');
  }

  #assertNotTerminal(auth: AuthorizationRecord | null): void {
    if (auth === null) {
      throw new AppError(404, 'bypass_authorization_not_found', 'the authorisation was not found');
    }
    if (auth.terminalKind === 'consumed') {
      throw new AppError(409, 'bypass_consumed', 'the authorisation is already consumed');
    }
    if (auth.terminalKind === 'revoked') {
      throw new AppError(409, 'bypass_revoked', 'the authorisation is already revoked');
    }
    if (auth.terminalKind === 'superseded') {
      throw new AppError(409, 'bypass_superseded', 'the authorisation is already superseded');
    }
  }

  #authorizationOr404(id: number): AuthorizationRecord {
    const auth = this.#store.findAuthorization(id);
    if (auth === null) {
      throw new AppError(404, 'bypass_authorization_not_found', `authorisation ${id} not found`);
    }
    return auth;
  }

  #authorizationView(auth: AuthorizationRecord, now: string): AuthorizationView {
    return { ...auth, state: authorizationState(auth, now) };
  }

  #taskOr404(id: number): ApprovalTask {
    const task = this.#store.task(id);
    if (task === null) throw new AppError(404, 'task_not_found', `task ${id} not found`);
    return task;
  }

  #require(caller: Caller, capability: Capability): void {
    requireCapability(caller, this.#store.roles(), capability);
  }

  /** A lost write (the whole SQLITE_BUSY_ family) is retryable; every other
   *  failure is the contract's. */
  #write<T>(fn: () => T): T {
    try {
      return fn();
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (typeof code === 'string' && code.startsWith('SQLITE_BUSY')) {
        throw new AppError(503, 'database_busy', 'the database is busy; retry the request');
      }
      throw err;
    }
  }
}

function isTriggerAbort(err: unknown): boolean {
  const code = (err as { code?: string }).code;
  const message = err instanceof Error ? err.message : '';
  return code === 'SQLITE_CONSTRAINT_TRIGGER' && message.includes('bypass needs a live matching authorization');
}
