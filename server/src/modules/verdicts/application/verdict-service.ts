// Verdicts application (modules/verdicts/application). A verdict is bound to
// the task's current pair; a fail rejects in one transaction: verdict row,
// rejected approval, ticket move to On-going (last owner) with the verdict as
// the handoff note.
import type { EventBus } from '../../../infrastructure/events/bus.js';
import { AppError } from '../../../shared/errors/index.js';
import {
  requireCapability,
  requireProjectAccess,
  type Caller,
} from '../../tasks/application/caller.js';
import type { TaskStore } from '../../tasks/application/ports.js';
import type { TaskService } from '../../tasks/application/task-service.js';
import type { ApprovalStore } from '../../approvals/application/ports.js';
import type {
  VerdictCriterion,
  VerdictDecision,
  VerdictRecord,
} from '../domain/verdict.js';
import type { VerdictStore } from './ports.js';

export interface CreateVerdictInput {
  decision: VerdictDecision;
  revision: number;
  implementationRef?: string | null;
  criteria: VerdictCriterion[];
  notes?: string | null;
}

export interface VerdictServiceDeps {
  readonly store: VerdictStore;
  readonly tasks: TaskStore;
  readonly taskService: TaskService;
  readonly approvals: ApprovalStore;
  readonly bus: EventBus;
}

function verdictNote(notes: string | null, criteria: VerdictCriterion[]): string {
  if (notes !== null && notes !== '') return notes;
  const summary = criteria
    .map((entry) => `${entry.passed ? 'PASS' : 'FAIL'} ${entry.criterion}: ${entry.evidence}`)
    .join('; ');
  return summary === '' ? 'fail verdict' : summary;
}

export class VerdictService {
  readonly #store: VerdictStore;
  readonly #tasks: TaskStore;
  readonly #taskService: TaskService;
  readonly #approvals: ApprovalStore;
  readonly #bus: EventBus;

  constructor(deps: VerdictServiceDeps) {
    this.#store = deps.store;
    this.#tasks = deps.tasks;
    this.#taskService = deps.taskService;
    this.#approvals = deps.approvals;
    this.#bus = deps.bus;
  }

  async create(caller: Caller, taskId: number, input: CreateVerdictInput): Promise<VerdictRecord> {
    // D47: recording a verdict is an audit write on the Testing stage, not an
    // approval - the `update` capability (QA keeps it); approving stays
    // approve-gated for the human/Boss in the approvals service.
    requireCapability(caller, this.#tasks.roles(), 'update');
    const task = this.#taskOr404(taskId);
    requireProjectAccess(caller, task.project);
    const implementationRef =
      input.implementationRef === undefined ? task.implementationRef : input.implementationRef;
    if (implementationRef !== null && implementationRef.trim() === '') {
      throw new AppError(400, 'validation_error', 'implementation_ref must not be empty');
    }
    const implementationRefNorm = implementationRef ?? '';
    if (input.revision !== task.revision || implementationRefNorm !== task.implementationRefNorm) {
      throw new AppError(409, 'revision_conflict', 'the verdict does not match the current pair');
    }
    const notes = input.notes?.trim() ? input.notes.trim() : null;
    const criteriaConsistent =
      input.decision === 'pass'
        ? input.criteria.every((entry) => entry.passed)
        : input.criteria.some((entry) => !entry.passed);
    if (!criteriaConsistent) {
      throw new AppError(
        409,
        'verdict_criteria_mismatch',
        'the verdict decision contradicts its criteria results',
      );
    }

    try {
      return this.#bus.transaction((persist) => {
        // Re-read inside the transaction so the verdict binds the pair at write time.
        const current = this.#taskOr404(taskId);
        requireProjectAccess(caller, current.project);
        if (
          input.revision !== current.revision ||
          implementationRefNorm !== current.implementationRefNorm
        ) {
          throw new AppError(409, 'revision_conflict', 'the task pair changed');
        }
        const verdict = this.#store.insert({
          taskId,
          revision: current.revision,
          implementationRef,
          implementationRefNorm,
          decision: input.decision,
          criteria: input.criteria,
          notes,
          actor: caller.name,
          actorKind: caller.kind,
        });
        if (input.decision === 'fail') {
          const note = verdictNote(notes, input.criteria);
          this.#approvals.insertApproval({
            taskId,
            revision: current.revision,
            implementationRef,
            implementationRefNorm,
            decision: 'rejected',
            bypassKind: null,
            bypassAuthorizationId: null,
            humanAuthorizer: null,
            bossActor: null,
            overriddenApprovalId: null,
            verdictId: verdict.id,
            actor: caller.name,
            actorKind: caller.kind,
            body: note,
          });
          this.#taskService.moveTaskInTransaction(
            persist,
            caller,
            taskId,
            'On-going',
            current.status,
            note,
          );
        }
        return verdict;
      });
    } catch (err) {
      if (isDuplicateVerdict(err)) {
        throw new AppError(409, 'verdict_exists', 'this verdict already exists for the pair');
      }
      throw err;
    }
  }

  #taskOr404(id: number) {
    const task = this.#tasks.findById(id);
    if (task === null) throw new AppError(404, 'task_not_found', `task ${id} not found`);
    return task;
  }
}

function isDuplicateVerdict(err: unknown): boolean {
  const code = (err as { code?: string }).code;
  const message = err instanceof Error ? err.message : '';
  return code === 'SQLITE_CONSTRAINT_UNIQUE' && message.includes('task_verdicts');
}
