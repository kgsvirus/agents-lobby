// Tasks application - the task service (modules/tasks/application).
//
// Owns every business rule: capability checks, project/phase/title validation,
// dependency validation, the unique external_ref mapping and the transaction
// that commits the task row, its task_events rows and its bus event together.
// The store only moves rows; the routes only parse and delegate.
import type { BusEventType, EventBus } from '../../../infrastructure/events/bus.js';
import type { LobbyEventMap } from '../../../shared/types/events.js';
import { AppError } from '../../../shared/errors/index.js';
import { CAPABILITIES, type Capability } from '../domain/capabilities.js';
import { createsCycle, gateSatisfied, isForwardMove, unsatisfiedGates } from '../domain/gates.js';
import { PHASES, isPhase } from '../domain/phases.js';
import {
  nextPhase,
  ownerRoleFor,
  profileFor,
  refusalFor,
  stageTable,
  type ProfileName,
} from '../domain/stage-matrix.js';
import { KNOWN_ROLES } from '../domain/roles.js';
import { STATUSES, type Status } from '../domain/statuses.js';
import type { TaskBacklogLink, TaskEventRecord, TaskFilter, TaskRecord, Tag } from '../domain/task.js';
import type { TaskApprovalGate, TaskCounts, TaskPatch, TaskStore } from './ports.js';
import { capabilitiesOf, requireCapability, requireHuman, requireProjectAccess, type Caller } from './caller.js';

export { BUMP_FIELDS } from '../domain/task.js';

/** Roles are persisted as-is, so only a safe slug is accepted: the pattern
 *  rejects __proto__, and Object.hasOwn rejects prototype keys such as
 *  constructor that the pattern would otherwise allow. */
export type TaskPersist = <K extends BusEventType>(
  type: K,
  payload: LobbyEventMap[K],
) => unknown;

const ROLE_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** Statuses a task must not jump to straight out of To do (#27). */
const SKIPS_START: ReadonlySet<Status> = new Set<Status>([
  'Ready for testing',
  'Testing',
  'For approval',
]);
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
  backlog_item_id: number | null;
  backlog_item: TaskBacklogLink | null;
  revision: number;
  implementation_ref: string | null;
  implementation_ref_norm: string;
  /** Derived read-only count of failed verdicts for this item; never a gate. */
  failed_verdicts: number;
  handoff_note: string | null;
  acceptance_criteria: string | null;
  type: string | null;
  assignee_role: string | null;
  /** Live session agent file of the assignee; null when unavailable. */
  assignee_agent: string | null;
  board_scope: 'active' | 'carried' | null;
  /** The current pair's latest decision; null when the pair is undecided. */
  approval: {
    revision: number;
    implementation_ref_norm: string;
    decision: 'approved' | 'rejected' | 'bypass' | null;
    bypass_kind: string | null;
  };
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

export interface RoleRow {
  role: string;
  capabilities: Capability[];
}

/** The constants and the caller's resolved capabilities the board needs. */
export interface TaskMeta {
  phases: string[];
  statuses: string[];
  tags: Tag[];
  capabilities: Capability[];
  /** Workflow 1:1: the declared transition matrix, keyed on (type, phase). */
  stages: ReturnType<typeof stageTable>;
}

interface FieldChange {
  kind: 'updated' | 'assigned';
  field: string;
  oldValue: string | null;
  newValue: string | null;
}

export interface CreateTaskInput {
  project: string;
  phase: number;
  title: string;
  description?: string | null;
  assignee?: string | null;
  tagId?: number | null;
  externalRef?: string | null;
  backlogItemId?: number | null;
  implementationRef?: string | null;
  dependencies?: readonly NewDependency[];
}

export interface TaskServiceDeps {
  readonly store: TaskStore;
  readonly bus: EventBus;
  /** The approvals module's pair/overall lookup for the Done gate. */
  readonly approvals: TaskApprovalGate;
  /** Registered projects, for name -> id resolution at create. */
  readonly listProjects: () => Promise<ReadonlyArray<{ id: number; name: string }>>;
  /** Unique non-empty roles the registry carries, so a new one can be granted. */
  readonly listAgentRoles: () => string[];
  /** The agent holding `role` in `project`, or null when there is none. */
  readonly agentByRole: (project: string, role: string) => string | null;
  /** T4: whether the pair has a pass verdict (Testing -> For approval gate). */
  readonly hasPassVerdict?: (taskId: number, revision: number, implementationRefNorm: string) => boolean;
  /** T5: the registry role of an assignee, null when there is none. */
  readonly agentRole?: (name: string, project: string) => string | null;
  /** Live session agent file per assignee name (project-scoped); absent = null. */
  readonly agentFiles?: (
    project: string,
    names: readonly string[],
  ) => Promise<ReadonlyMap<string, string>>;
  /** Acceptance wake: called ONCE after a successful Done move, outside the
   *  move transaction. The wiring delivers the prompt; a callback that throws
   *  or a delivery failure must never fail the move. */
  readonly notifyAcceptance?: (input: {
    caller: Caller;
    task: TaskRecord;
    approvalId: number | null;
  }) => void;
}

export class TaskService {
  readonly #store: TaskStore;
  readonly #bus: EventBus;
  readonly #approvals: TaskApprovalGate;
  readonly #listProjects: () => Promise<ReadonlyArray<{ id: number; name: string }>>;
  readonly #listAgentRoles: () => string[];
  readonly #agentByRole: (project: string, role: string) => string | null;
  readonly #hasPassVerdict: (taskId: number, revision: number, implementationRefNorm: string) => boolean;
  readonly #agentRole: (name: string, project: string) => string | null;
  readonly #agentFiles:
    | ((project: string, names: readonly string[]) => Promise<ReadonlyMap<string, string>>)
    | undefined;
  readonly #notifyAcceptance:
    | ((input: { caller: Caller; task: TaskRecord; approvalId: number | null }) => void)
    | undefined;

  constructor(deps: TaskServiceDeps) {
    this.#store = deps.store;
    this.#bus = deps.bus;
    this.#approvals = deps.approvals;
    this.#listProjects = deps.listProjects;
    this.#listAgentRoles = deps.listAgentRoles;
    this.#agentByRole = deps.agentByRole;
    this.#hasPassVerdict = deps.hasPassVerdict ?? (() => false);
    this.#agentRole = deps.agentRole ?? (() => null);
    this.#agentFiles = deps.agentFiles;
    this.#notifyAcceptance = deps.notifyAcceptance;
  }

  async listTasks(caller: Caller, filter: TaskFilter): Promise<TaskListItem[]> {
    this.#require(caller, 'read');
    requireProjectAccess(caller, filter.project);
    const tags = this.#tagsById();
    const rows = this.#store.list(filter);
    const agentFiles = await this.#resolveAgentFiles(filter.project, rows);
    return rows.map((task) => this.#toListItem(task, tags, agentFiles));
  }

  async counts(caller: Caller): Promise<TaskCounts> {
    this.#require(caller, 'read');
    const counts = this.#store.counts();
    if (caller.kind !== 'agent') return counts;
    // An agent sees its own membership only; the response shape is unchanged.
    // A membership project with no tasks still gets a zero entry, so the
    // client can tell "no work yet" from "not a member".
    const membership = new Set(caller.projects ?? []);
    const scoped = Object.create(null) as TaskCounts;
    for (const project of membership) {
      scoped[project] = counts[project] ?? {
        phases: PHASES.map(() => 0),
        statuses: Object.fromEntries(STATUSES.map((status) => [status, 0])) as Record<Status, number>,
      };
    }
    return scoped;
  }

  async meta(caller: Caller): Promise<TaskMeta> {
    this.#require(caller, 'read');
    const capabilities = capabilitiesOf(caller, this.#store.roles());
    return {
      phases: [...PHASES],
      statuses: [...STATUSES],
      tags: this.#store.tags(),
      capabilities: CAPABILITIES.filter((capability) => capabilities.has(capability)),
    stages: stageTable(),
    };
  }

  async listTags(caller: Caller): Promise<Tag[]> {
    requireHuman(caller);
    return this.#store.tags();
  }

  async createTag(caller: Caller, name: string): Promise<Tag> {
    requireHuman(caller);
    const trimmed = this.#tagName(name);
    if (this.#store.tags().some((tag) => tag.name === trimmed)) {
      throw new AppError(409, 'duplicate_tag', `tag ${trimmed} already exists`);
    }
    return this.#store.insertTag(trimmed);
  }

  async renameTag(caller: Caller, id: number, name: string): Promise<Tag> {
    requireHuman(caller);
    const trimmed = this.#tagName(name);
    this.#tagOr404(id);
    if (this.#store.tags().some((tag) => tag.id !== id && tag.name === trimmed)) {
      throw new AppError(409, 'duplicate_tag', `tag ${trimmed} already exists`);
    }
    this.#store.renameTag(id, trimmed);
    return { id, name: trimmed };
  }

  async deleteTag(caller: Caller, id: number): Promise<void> {
    requireHuman(caller);
    this.#tagOr404(id);
    if (this.#store.tagInUse(id)) {
      throw new AppError(409, 'tag_in_use', `tag ${id} is referenced by a task`);
    }
    this.#store.deleteTag(id);
  }

  /** KNOWN_ROLES, stored matrix rows, and registry roles: one row per role
   *  (capabilities `[]` for a role with no stored rows). Known capabilities are
   *  returned in the canonical vocabulary order; an unknown legacy pair keeps
   *  its stored position at the end. */
  async roles(caller: Caller): Promise<RoleRow[]> {
    requireHuman(caller);
    const matrix = this.#store.roles();
    const rows: RoleRow[] = [];
    const seen = new Set<string>();
    for (const role of [...KNOWN_ROLES, ...Object.keys(matrix), ...this.#listAgentRoles()]) {
      if (seen.has(role)) continue;
      seen.add(role);
      const stored = Object.hasOwn(matrix, role) ? matrix[role] ?? [] : [];
      const capabilities = [
        ...CAPABILITIES.filter((capability) => stored.includes(capability)),
        ...stored.filter((capability) => !CAPABILITIES.includes(capability)),
      ];
      rows.push({ role, capabilities });
    }
    return rows;
  }

  async setRoleCapabilities(
    caller: Caller,
    role: string,
    capabilities: readonly string[],
    vocabulary?: readonly string[],
  ): Promise<RoleRow> {
    requireHuman(caller);
    if (role === 'human') {
      throw new AppError(409, 'immutable_role', 'the human role always carries every capability');
    }
    if (role === 'system') {
      throw new AppError(409, 'immutable_role', 'the system role is fixed at read and comment');
    }
    if (!ROLE_PATTERN.test(role) || Object.hasOwn(Object.prototype, role)) {
      throw new AppError(400, 'validation_error', `role ${role} is not a valid role name`);
    }
    for (const capability of capabilities) {
      if (!CAPABILITIES.includes(capability as Capability)) {
        throw new AppError(400, 'validation_error', `unknown capability ${capability}`, {
          capability,
        });
      }
    }
    // Old clients send the six-capability vocabulary; reading their list as a
    // revocation would silently strip `plan`. Refuse and change nothing (D8).
    if (vocabulary === undefined || !CAPABILITIES.every((capability) => vocabulary.includes(capability))) {
      throw new AppError(
        409,
        'client_outdated',
        'the settings client is missing a server capability; reload before saving',
        { vocabulary: [...CAPABILITIES] },
      );
    }
    const unique = [...new Set(capabilities)] as Capability[];
    this.#store.setRoleCapabilities(role, unique, caller.name);
    return { role, capabilities: unique };
  }

  async getTask(caller: Caller, id: number): Promise<TaskDetail> {
    this.#require(caller, 'read');
    const task = this.#store.findById(id);
    if (task === null) {
      throw new AppError(404, 'task_not_found', `task ${id} not found`);
    }
    requireProjectAccess(caller, task.project);
    return {
      ...(await this.#toListItemAsync(task, this.#tagsById())),
      dependencies: this.#store.dependenciesOf(id).map((dep) => ({
        id: dep.dependsOnTaskId,
        gate_status: dep.gateStatus,
        status: dep.parentStatus,
      })),
      events: this.#store.eventsOf(id).map((event) => this.#toEvent(event)),
    };
  }

  /** Ownership, not a capability: the task's creator, or the human/boss, may
   *  delete it. Each dependent gets a comment recording that its gate is gone. */
  async deleteTask(caller: Caller, id: number): Promise<void> {
    const task = this.#taskOr404(id);
    requireProjectAccess(caller, task.project);
    const creator = this.#store.creatorOf(id);
    const mayDelete = caller.kind === 'human' || caller.kind === 'boss' || creator === caller.name;
    if (!mayDelete) {
      throw new AppError(403, 'not_task_creator', `task ${id} was not created by ${caller.name}`);
    }

    this.#bus.transaction((persist) => {
      // Approval and authorisation history is RESTRICT-protected; refuse with
      // the contract code instead of letting the FK surface as a 500.
      if (this.#store.approvalAuditCount(id) > 0) {
        throw new AppError(
          409,
          'task_has_approval_audit',
          `task ${id} has approval or authorization audit rows`,
        );
      }
      for (const dependent of this.#store.dependentsOf(id)) {
        this.#store.insertEvent({
          taskId: dependent.id,
          actor: caller.name,
          actorKind: caller.kind,
          kind: 'commented',
          body: `Dependency #${id} '${task.title}' deleted by ${caller.name}; this task is no longer gated by it.`,
        });
        persist('task.commented', { taskId: dependent.id, actor: caller.name });
      }
      this.#store.deleteTask(id);
      persist('task.deleted', {
        taskId: id,
        project: task.project,
        phase: task.phase,
        title: task.title,
        actor: caller.name,
      });
    });
  }

  async moveTask(
    caller: Caller,
    id: number,
    to: Status,
    expected: Status,
    handoffNote?: string | null,
  ): Promise<TaskListItem> {
    this.#require(caller, 'move');
    const task = this.#store.findById(id);
    if (task === null) {
      throw new AppError(404, 'task_not_found', `task ${id} not found`);
    }
    requireProjectAccess(caller, task.project);
    if (task.status !== expected) {
      throw new AppError(409, 'status_conflict', 'the task is no longer at the expected status', {
        status: task.status,
      });
    }
    const from = task.status;
    this.#assertStarted(from, to);
    this.#assertStage(this.#profileOf(task), task.phase, from, to);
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
      this.#applyMove(persist, caller, id, to, expected, handoffNote);
    });

    // Acceptance wake (once per successful transition, AFTER the commit so a
    // prompt can never roll the move back or run inside the transaction).
    if (to === 'Done' && this.#notifyAcceptance !== undefined) {
      const moved = this.#store.findById(id);
      if (moved !== null) {
        const approvalId = this.#approvals.latestForPair(id, moved.revision, moved.implementationRefNorm)?.id ?? null;
        try {
          this.#notifyAcceptance({ caller, task: moved, approvalId });
        } catch (err) {
          console.error('[tasks] acceptance wake failed:', err);
        }
      }
    }

    return this.#toListItemAsync(this.#store.findById(id)!, this.#tagsById());
  }

  /** T4: the same move inside a caller-owned transaction (the fail verdict's
   *  rejection writes verdict + approval + move in one act). */
  moveTaskInTransaction(
    persist: TaskPersist,
    caller: Caller,
    id: number,
    to: Status,
    expected: Status,
    handoffNote?: string | null,
  ): void {
    this.#applyMove(persist, caller, id, to, expected, handoffNote);
  }

  #applyMove(
    persist: TaskPersist,
    caller: Caller,
    id: number,
    to: Status,
    expected: Status,
    handoffNote?: string | null,
  ): void {
    // Re-read inside the IMMEDIATE transaction: the gate decision must match
    // the task state and approval pair at write time, not the pre-read.
    const current = this.#store.findById(id);
    if (current === null) {
      throw new AppError(404, 'task_not_found', `task ${id} not found`);
    }
    if (current.status !== expected) {
      throw new AppError(409, 'status_conflict', 'the task is no longer at the expected status', {
        status: current.status,
      });
    }
    // The same rules again inside the transaction: a race cannot skip them.
    const profile = this.#profileOf(current);
    this.#assertStarted(current.status, to);
    this.#assertStage(profile, current.phase, current.status, to);
    if (
      current.status === 'Testing' &&
      to === 'For approval' &&
      !this.#hasPassVerdict(current.id, current.revision, current.implementationRefNorm)
    ) {
      throw new AppError(
        409,
        'verdict_required',
        'a pass verdict for the current pair is required before For approval',
      );
    }
    if (isForwardMove(current.status, to)) {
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
      if (to === 'Done') this.#assertApproval(current);
    }
    const note = handoffNote?.trim() ?? null;
    const nextAssignee = this.#nextAssignee(profile, caller, current, to);
    const phase = nextPhase(profile, current.status, to) ?? current.phase;
    if (nextAssignee !== current.assignee && (note === null || note.length === 0)) {
      throw new AppError(
        409,
        'handoff_note_required',
        'this stage transition changes the owner, so it needs a handoff note',
      );
    }
    this.#store.move(id, to, { assignee: nextAssignee, phase, note });
    this.#store.insertEvent({
      taskId: id,
      actor: caller.name,
      actorKind: caller.kind,
      kind: 'moved',
      oldValue: current.status,
      newValue: to,
    });
    this.#store.insertEvent({
      taskId: id,
      actor: caller.name,
      actorKind: caller.kind,
      kind: 'handed_off',
      field: 'assignee',
      oldValue: current.assignee,
      newValue: nextAssignee,
      body: note,
    });
    persist('task.moved', { taskId: id, from: current.status, to, actor: caller.name });
  }

  /** Accepts title, description, assignee, tag_id and phase (status is not
   *  updatable here; use move). One event and one bus event per changed field. */
  async updateTask(caller: Caller, id: number, patch: TaskPatch): Promise<TaskListItem> {
    // Narrow assignee write (backlog #12): the current assignee may record the
    // commit ref on their own task without `update`. The patch must carry that
    // one field only, so no other column is reachable through this path.
    const assigneeRefOnly =
      patch.implementationRef !== undefined && Object.keys(patch).length === 1;
    const touchesOther =
      patch.title !== undefined ||
      patch.description !== undefined ||
      patch.acceptanceCriteria !== undefined ||
      patch.tagId !== undefined ||
      patch.phase !== undefined ||
      patch.backlogItemId !== undefined ||
      patch.implementationRef !== undefined;
    if (patch.assignee !== undefined) this.#require(caller, 'assign');
    if (!assigneeRefOnly && (touchesOther || patch.assignee === undefined)) {
      this.#require(caller, 'update');
    }
    if (patch.title !== undefined && (patch.title.length < 1 || patch.title.length > 200)) {
      throw new AppError(400, 'validation_error', 'title must be 1 to 200 characters');
    }
    if (patch.phase !== undefined && !isPhase(patch.phase)) {
      throw new AppError(400, 'validation_error', 'phase must be an integer from 0 to 7');
    }
    this.#validateImplementationRef(patch.implementationRef);
    const task = this.#taskOr404(id);
    requireProjectAccess(caller, task.project);
    if (patch.acceptanceCriteria !== undefined && task.backlogItemId === null) {
      throw new AppError(
        400,
        'validation_error',
        'acceptance_criteria requires a linked backlog item',
      );
    }
    // Only the current assignee gets the narrow path; everyone else needs update.
    if (assigneeRefOnly && task.assignee !== caller.name) this.#require(caller, 'update');
    this.#assertTagExists(patch.tagId);
    this.#assertBacklogItem(patch.backlogItemId, task.projectId, id);

    const changes: FieldChange[] = [];
    const applied: TaskPatch = {};
    if (patch.title !== undefined && patch.title !== task.title) {
      applied.title = patch.title;
      changes.push({ kind: 'updated', field: 'title', oldValue: task.title, newValue: patch.title });
    }
    if (patch.description !== undefined && patch.description !== task.description) {
      applied.description = patch.description;
      changes.push({
        kind: 'updated',
        field: 'description',
        oldValue: task.description,
        newValue: patch.description,
      });
    }
    if (
      patch.acceptanceCriteria !== undefined &&
      patch.acceptanceCriteria !== task.acceptanceCriteria
    ) {
      applied.acceptanceCriteria = patch.acceptanceCriteria;
      changes.push({
        kind: 'updated',
        field: 'acceptance_criteria',
        oldValue: task.acceptanceCriteria,
        newValue: patch.acceptanceCriteria,
      });
    }
    if (patch.assignee !== undefined && patch.assignee !== task.assignee) {
      applied.assignee = patch.assignee;
      changes.push({
        kind: 'assigned',
        field: 'assignee',
        oldValue: task.assignee,
        newValue: patch.assignee,
      });
    }
    if (patch.tagId !== undefined && patch.tagId !== task.tagId) {
      applied.tagId = patch.tagId;
      changes.push({
        kind: 'updated',
        field: 'tag_id',
        oldValue: task.tagId === null ? null : String(task.tagId),
        newValue: patch.tagId === null ? null : String(patch.tagId),
      });
    }
    if (patch.phase !== undefined && patch.phase !== task.phase) {
      applied.phase = patch.phase;
      changes.push({
        kind: 'updated',
        field: 'phase',
        oldValue: String(task.phase),
        newValue: String(patch.phase),
      });
    }
    if (patch.backlogItemId !== undefined && patch.backlogItemId !== task.backlogItemId) {
      applied.backlogItemId = patch.backlogItemId;
      changes.push({
        kind: 'updated',
        field: 'backlog_item_id',
        oldValue: task.backlogItemId === null ? null : String(task.backlogItemId),
        newValue: patch.backlogItemId === null ? null : String(patch.backlogItemId),
      });
    }
    if (patch.implementationRef !== undefined && patch.implementationRef !== task.implementationRef) {
      applied.implementationRef = patch.implementationRef;
      changes.push({
        kind: 'updated',
        field: 'implementation_ref',
        oldValue: task.implementationRef,
        newValue: patch.implementationRef,
      });
    }

    if (changes.length === 0) return this.#toListItemAsync(task, this.#tagsById());

    this.#bus.transaction((persist) => {
      // The single UPDATE carries the changes, the norm and (for an artifact
      // field) revision + 1.
      this.#store.update(id, applied);
      for (const change of changes) {
        this.#store.insertEvent({
          taskId: id,
          actor: caller.name,
          actorKind: caller.kind,
          kind: change.kind,
          field: change.field,
          oldValue: change.oldValue,
          newValue: change.newValue,
        });
        persist('task.updated', { taskId: id, field: change.field, actor: caller.name });
      }
    });

    return this.#toListItemAsync(this.#store.findById(id)!, this.#tagsById());
  }

  async addComment(caller: Caller, id: number, body: string): Promise<TaskEvent> {
    this.#require(caller, 'comment');
    const task = this.#taskOr404(id);
    requireProjectAccess(caller, task.project);
    if (body.length < 1 || body.length > 2000) {
      throw new AppError(400, 'validation_error', 'comment body must be 1 to 2000 characters');
    }

    this.#bus.transaction((persist) => {
      this.#store.insertEvent({
        taskId: id,
        actor: caller.name,
        actorKind: caller.kind,
        kind: 'commented',
        body,
      });
      persist('task.commented', { taskId: id, actor: caller.name });
    });

    return this.#toEvent(this.#store.eventsOf(id).at(-1)!);
  }

  /**
   * OD-1: a developer claims an unassigned task in its own registered project.
   * The authorisation is a capability (`claim`, seeded for developers only) plus
   * the membership gate; the store's conditional UPDATE is what makes the claim
   * atomic, and the task event keeps it auditable. Ownership is not an artifact
   * field, so the revision and any approval stay untouched.
   */
  async claimTask(caller: Caller, id: number): Promise<TaskListItem> {
    this.#require(caller, 'claim');
    const task = this.#taskOr404(id);
    requireProjectAccess(caller, task.project);
    if (task.assignee !== null) {
      throw new AppError(409, 'task_already_assigned', `task ${id} is already assigned`);
    }
    if (task.status === 'Done') {
      throw new AppError(409, 'task_terminal', `task ${id} is Done and cannot be claimed`);
    }

    this.#bus.transaction((persist) => {
      if (!this.#store.claim(id, caller.name)) {
        // Lost a race, or the task was assigned or closed after the read.
        const current = this.#taskOr404(id);
        if (current.status === 'Done') {
          throw new AppError(409, 'task_terminal', `task ${id} is Done and cannot be claimed`);
        }
        throw new AppError(409, 'task_already_assigned', `task ${id} is already assigned`);
      }
      this.#store.insertEvent({
        taskId: id,
        actor: caller.name,
        actorKind: caller.kind,
        kind: 'assigned',
        field: 'assignee',
        oldValue: null,
        newValue: caller.name,
      });
      persist('task.updated', { taskId: id, field: 'assignee', actor: caller.name });
    });

    return this.#toListItemAsync(this.#store.findById(id)!, this.#tagsById());
  }

  async addDependency(
    caller: Caller,
    taskId: number,
    dependsOnTaskId: number,
    gateStatus: Status = 'Done',
  ): Promise<TaskDependency> {
    this.#require(caller, 'update');
    const task = this.#taskOr404(taskId);
    requireProjectAccess(caller, task.project);
    const parent = this.#store.findById(dependsOnTaskId);
    if (parent === null) {
      throw new AppError(404, 'task_not_found', `task ${dependsOnTaskId} not found`);
    }
    if (parent.project !== task.project) {
      throw new AppError(
        409,
        'dependency_project_mismatch',
        'a dependency must be in the same project as the task',
      );
    }
    if (this.#parentsOf(taskId).includes(parent.id)) {
      throw new AppError(400, 'validation_error', 'the dependency already exists', {
        dependsOnTaskId: parent.id,
      });
    }
    if (createsCycle(taskId, parent.id, (current) => this.#parentsOf(current))) {
      throw new AppError(409, 'dependency_cycle', 'a dependency must not create a cycle');
    }

    this.#bus.transaction((persist) => {
      this.#store.addDependency(taskId, parent.id, gateStatus);
      this.#store.insertEvent({
        taskId,
        actor: caller.name,
        actorKind: caller.kind,
        kind: 'dependency_added',
        field: 'depends_on_task_id',
        newValue: String(parent.id),
      });
      persist('task.dependency_added', {
        taskId,
        dependsOnTaskId: parent.id,
        gateStatus,
        actor: caller.name,
      });
    });

    return this.#dependencyOf(taskId, parent.id);
  }

  /** A gate change writes its task_events row and one bus event together. */
  async setGate(
    caller: Caller,
    taskId: number,
    dependsOnTaskId: number,
    gateStatus: Status,
  ): Promise<TaskDependency> {
    this.#require(caller, 'update');
    const task = this.#taskOr404(taskId);
    requireProjectAccess(caller, task.project);
    const dependency = this.#dependencyOf(taskId, dependsOnTaskId);
    if (dependency.gate_status !== gateStatus) {
      this.#bus.transaction((persist) => {
        this.#store.setGate(taskId, dependsOnTaskId, gateStatus);
        this.#store.insertEvent({
          taskId,
          actor: caller.name,
          actorKind: caller.kind,
          kind: 'dependency_changed',
          field: 'gate_status',
          oldValue: dependency.gate_status,
          newValue: gateStatus,
        });
        persist('task.dependency_changed', {
          taskId,
          dependsOnTaskId,
          gateStatus,
          actor: caller.name,
        });
      });
    }
    return this.#dependencyOf(taskId, dependsOnTaskId);
  }

  async removeDependency(caller: Caller, taskId: number, dependsOnTaskId: number): Promise<void> {
    this.#require(caller, 'update');
    const task = this.#taskOr404(taskId);
    requireProjectAccess(caller, task.project);
    this.#dependencyOf(taskId, dependsOnTaskId);

    this.#bus.transaction((persist) => {
      this.#store.removeDependency(taskId, dependsOnTaskId);
      this.#store.insertEvent({
        taskId,
        actor: caller.name,
        actorKind: caller.kind,
        kind: 'dependency_removed',
        field: 'depends_on_task_id',
        oldValue: String(dependsOnTaskId),
      });
      persist('task.dependency_removed', {
        taskId,
        dependsOnTaskId,
        actor: caller.name,
      });
    });
  }

  async createTask(caller: Caller, input: CreateTaskInput): Promise<TaskListItem> {
    this.#require(caller, 'create');
    requireProjectAccess(caller, input.project);
    if (input.assignee !== undefined && input.assignee !== null) {
      this.#require(caller, 'assign');
    }
    const projects = await this.#listProjects();
    const project = projects.find((entry) => entry.name === input.project);
    if (project === undefined) {
      throw new AppError(404, 'project_not_found', `project ${input.project} not found`);
    }
    if (!isPhase(input.phase)) {
      throw new AppError(400, 'validation_error', 'phase must be an integer from 0 to 7');
    }
    if (input.title.length < 1 || input.title.length > 200) {
      throw new AppError(400, 'validation_error', 'title must be 1 to 200 characters');
    }
    this.#assertTagExists(input.tagId);
    this.#assertBacklogItem(input.backlogItemId, project.id);
    this.#validateImplementationRef(input.implementationRef);
    const dependencies = this.#validatedDependencies(input.project, input.dependencies ?? []);

    let task: TaskRecord;
    try {
      task = this.#bus.transaction((persist) => {
        const created = this.#store.insert({
          projectId: project.id,
          phase: input.phase,
          title: input.title,
          description: input.description ?? null,
          assignee: input.assignee ?? null,
          tagId: input.tagId ?? null,
          externalRef: input.externalRef ?? null,
          backlogItemId: input.backlogItemId ?? null,
          implementationRef: input.implementationRef ?? null,
          createdBy: caller.name,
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
        // close a cycle; addDependency checks cycles for later additions.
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

    return this.#toListItemAsync(task, this.#tagsById());
  }

  #require(caller: Caller, capability: Capability): void {
    requireCapability(caller, this.#store.roles(), capability);
  }

  #tagName(name: string): string {
    const trimmed = name.trim();
    if (trimmed.length < 1 || trimmed.length > 40) {
      throw new AppError(400, 'validation_error', 'tag name must be 1 to 40 characters');
    }
    return trimmed;
  }

  #tagOr404(id: number): Tag {
    const tag = this.#store.tags().find((row) => row.id === id);
    if (tag === undefined) throw new AppError(404, 'tag_not_found', `tag ${id} not found`);
    return tag;
  }

  #taskOr404(id: number): TaskRecord {
    const task = this.#store.findById(id);
    if (task === null) throw new AppError(404, 'task_not_found', `task ${id} not found`);
    return task;
  }

  #parentsOf(taskId: number): number[] {
    return this.#store.dependenciesOf(taskId).map((dependency) => dependency.dependsOnTaskId);
  }

  #dependencyOf(taskId: number, dependsOnTaskId: number): TaskDependency {
    const dependency = this.#store
      .dependenciesOf(taskId)
      .find((row) => row.dependsOnTaskId === dependsOnTaskId);
    if (dependency === undefined) {
      throw new AppError(
        404,
        'task_not_found',
        `task ${taskId} has no dependency on ${dependsOnTaskId}`,
      );
    }
    return {
      id: dependency.dependsOnTaskId,
      gate_status: dependency.gateStatus,
      status: dependency.parentStatus,
    };
  }

  #assertTagExists(tagId: number | null | undefined): void {
    if (tagId === null || tagId === undefined) return;
    if (!this.#store.tags().some((tag) => tag.id === tagId)) {
      throw new AppError(404, 'tag_not_found', `tag ${tagId} not found`);
    }
  }

  #validateImplementationRef(value: string | null | undefined): void {
    if (value === null || value === undefined) return;
    if (value.trim() === '') {
      throw new AppError(400, 'validation_error', 'implementation_ref must not be empty');
    }
  }

  /** #27: work starts by moving To do -> On-going. To do -> Done stays with the
   *  approval gate (approval_required), so it is not part of this rule. */
  #assertStarted(from: Status, to: Status): void {
    if (from === 'To do' && SKIPS_START.has(to)) {
      throw new AppError(
        409,
        'work_not_started',
        'move the task to On-going before submitting it for approval',
      );
    }
  }

  /** T3: the declared stage owner for the destination, with the two spec rules
   *  ownerRoleFor cannot state alone: For approval is unowned, and a rejection
   *  returns to the last On-going owner. D52: the agent working the card
   *  self-assigns when the caller's role matches the destination stage owner
   *  role - the registered-role fallback must not flip the acting QA to
   *  another qa-reviewer. */
  #nextAssignee(profile: ProfileName, caller: Caller, task: TaskRecord, to: Status): string | null {
    if (to === 'Ready for testing' || to === 'Testing') {
      const role = ownerRoleFor(profile, to);
      if (role === null) return task.assignee;
      if (caller.kind === 'agent' && caller.role === role) return caller.name;
      return this.#agentByRole(task.project, role) ?? task.assignee;
    }
    if (to === 'For approval') return null;
    if (to === 'On-going' && (task.status === 'For approval' || task.status === 'Testing')) {
      return this.#lastOnGoingOwner(task.id);
    }
    return task.assignee;
  }

  /** The owner the task had when it last left On-going. The move writes the
   *  moved event and then its handed_off event in one transaction, so the
   *  handoff that follows the latest On-going exit carries that owner. */
  #lastOnGoingOwner(taskId: number): string | null {
    const events = this.#store.eventsOf(taskId);
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]!;
      if (event.kind === 'moved' && event.oldValue === 'On-going') {
        return events.slice(index + 1).find((row) => row.kind === 'handed_off')?.oldValue ?? null;
      }
    }
    return null;
  }

  /** T6: the merged item's type decides the profile. The pre-merge ruling
   *  keeps a task without a linked item on the code profile. */
  #profileOf(task: TaskRecord): ProfileName {
    if (task.itemType === null) return 'code';
    const profile = profileFor(task.itemType);
    if (profile === null) {
      throw new AppError(409, 'stage_not_allowed', 'that move is not declared for this item');
    }
    return profile;
  }

  /** #62: the declared matrix decides legal moves. */
  #assertStage(profile: ProfileName, phase: number, from: Status, to: Status): void {
    const refusal = refusalFor(profile, phase, from, to);
    if (refusal === null) return;
    throw new AppError(
      409,
      refusal,
      refusal === 'stage_skipped'
        ? 'that move skips a declared stage'
        : 'that move is not declared for this item',
    );
  }

  /** Done gate: the current pair needs an approved or bypass decision. The
   *  overall latest only classifies the refusal (a pair change is stale). */
  #assertApproval(task: TaskRecord): void {
    const latest = this.#approvals.latestForPair(
      task.id,
      task.revision,
      task.implementationRefNorm,
    );
    if (latest !== null && (latest.decision === 'approved' || latest.decision === 'bypass')) {
      return;
    }
    const details = {
      revision: task.revision,
      implementation_ref_norm: task.implementationRefNorm,
    };
    if (latest !== null && latest.decision === 'rejected') {
      throw new AppError(409, 'approval_rejected', 'the current pair was rejected', details);
    }
    const overall = this.#approvals.latestOverall(task.id);
    if (
      overall !== null &&
      (overall.revision !== task.revision ||
        overall.implementationRefNorm !== task.implementationRefNorm)
    ) {
      throw new AppError(409, 'approval_stale', 'the decision belongs to an older pair', details);
    }
    throw new AppError(409, 'approval_required', 'the current pair has no decision', details);
  }

  /** A link target must exist and belong to the task's project (T5 also enforces
   *  this at the store; this keeps the refusal a clean 404/409). An item's own
   *  work row is the task whose id equals the item id; no other task may link. */
  #assertBacklogItem(
    backlogItemId: number | null | undefined,
    projectId: number,
    taskId?: number,
  ): void {
    if (backlogItemId === null || backlogItemId === undefined) return;
    const item = this.#store.backlogItemOf(backlogItemId);
    if (item === null) {
      throw new AppError(404, 'item_not_found', `backlog item ${backlogItemId} not found`);
    }
    if (item.projectId !== projectId) {
      throw new AppError(
        409,
        'project_mismatch',
        'the backlog item belongs to another project',
      );
    }
    if (taskId !== backlogItemId && this.#store.findById(backlogItemId) !== null) {
      throw new AppError(
        409,
        'item_already_has_work_row',
        'the backlog item already has its own work row (the task with the same id); only that row can carry the link',
      );
    }
  }

  #validatedDependencies(
    project: string,
    dependencies: readonly NewDependency[],
  ): Array<{ taskId: number; gateStatus: Status }> {
    const seen = new Set<number>();
    return dependencies.map((dependency) => {
      if (seen.has(dependency.dependsOnTaskId)) {
        throw new AppError(
          400,
          'validation_error',
          'depends_on_task_id must not repeat in one request',
          { dependsOnTaskId: dependency.dependsOnTaskId },
        );
      }
      seen.add(dependency.dependsOnTaskId);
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

  /** A unique (project, external_ref) violation maps to the existing row.
   *  shortcut: matches the driver's message substring; use constraint metadata
   *  when better-sqlite3 exposes it (a driver upgrade), not before. */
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

  #toEvent(event: TaskEventRecord): TaskEvent {
    return {
      id: event.id,
      ts: event.ts,
      actor: event.actor,
      actor_kind: event.actorKind,
      kind: event.kind,
      field: event.field ?? null,
      old_value: event.oldValue ?? null,
      new_value: event.newValue ?? null,
      body: event.body ?? null,
    };
  }

  async #resolveAgentFiles(
    project: string,
    tasks: readonly TaskRecord[],
  ): Promise<ReadonlyMap<string, string>> {
    if (this.#agentFiles === undefined) return new Map();
    const names = [
      ...new Set(tasks.map((task) => task.assignee).filter((name): name is string => name !== null)),
    ];
    if (names.length === 0) return new Map();
    try {
      return await this.#agentFiles(project, names);
    } catch {
      return new Map();
    }
  }

  async #toListItemAsync(
    task: TaskRecord,
    tags: ReadonlyMap<number, Tag>,
  ): Promise<TaskListItem> {
    const agentFiles = await this.#resolveAgentFiles(task.project, [task]);
    return this.#toListItem(task, tags, agentFiles);
  }

  #toListItem(
    task: TaskRecord,
    tags: ReadonlyMap<number, Tag>,
    agentFiles: ReadonlyMap<string, string> = new Map(),
  ): TaskListItem {
    const latest = this.#approvals.latestForPair(
      task.id,
      task.revision,
      task.implementationRefNorm,
    );
    return {
      id: task.id,
      project: task.project,
      phase: task.phase,
      title: task.title,
      description: task.description,
      assignee: task.assignee,
      status: task.status,
      tag: task.tagId === null ? null : tags.get(task.tagId) ?? null,
      backlog_item_id: task.backlogItemId,
      backlog_item: task.backlogItem,
      revision: task.revision,
      implementation_ref: task.implementationRef,
      implementation_ref_norm: task.implementationRefNorm,
      failed_verdicts: task.failedVerdicts,
      handoff_note: task.handoffNote,
      acceptance_criteria: task.acceptanceCriteria,
      type: task.itemType,
      assignee_role:
        task.assignee === null ? null : this.#agentRole(task.assignee, task.project),
      assignee_agent: task.assignee === null ? null : (agentFiles.get(task.assignee) ?? null),
      board_scope: task.boardScope,
      approval: {
        revision: task.revision,
        implementation_ref_norm: task.implementationRefNorm,
        decision: latest?.decision ?? null,
        bypass_kind: latest?.bypassKind ?? null,
      },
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
