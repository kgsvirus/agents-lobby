// ACM application service: the coordination rules over the ACM repository,
// the task store and the bulk registry/presence ports. Task assignment and
// status stay owned by the tasks module - this service only adds the
// coordination artifacts around them and writes an `assigned` task event when
// it moves an assignment.
import type { EventBus } from '../../../infrastructure/events/bus.js';
import { AppError } from '../../../shared/errors/index.js';
import type {
  OpenCodePromptPort,
  OpenCodeSessionsPort,
} from '../../../integrations/opencode/index.js';
import type { RegistrySnapshot } from '../../chat/application/ports.js';
import type { TypingTracker } from '../../chat/application/typing-tracker.js';
import { CAPABILITIES, type Capability } from '../../tasks/domain/capabilities.js';
import type { Status } from '../../tasks/domain/statuses.js';
import type { TaskRecord } from '../../tasks/domain/task.js';
import type { TaskStore } from '../../tasks/application/ports.js';
import {
  capabilitiesOf,
  requireCapability,
  requireProjectAccess,
  type Caller,
} from '../../tasks/application/caller.js';
import type { AcmRepository } from './acm-repository.js';
import {
  BLOCKER_SEVERITIES,
  ESCALATION_TARGETS,
  type BlockerEscalationRow,
  type BlockerSeverity,
  type BlockerStatus,
  type DeliveryState,
  type EscalationTarget,
  type HistoryEntry,
  type TaskBlockerRow,
  type TaskDeliveryRow,
  type TaskHandoffRow,
} from './domain.js';

const ACTIVE_STATUSES: ReadonlySet<Status> = new Set<Status>([
  'On-going',
  'Ready for testing',
  'Testing',
  'For approval',
]);

const MAX_TEXT = 2000;

export interface AcmServiceDeps {
  readonly store: AcmRepository;
  readonly tasks: TaskStore;
  readonly bus: EventBus;
  readonly registry: () => RegistrySnapshot;
  readonly prompts: OpenCodePromptPort;
  /** Absent = presence is reported as unknown (no probe capability). */
  readonly sessions?: OpenCodeSessionsPort;
  /** The chat's per-agent activity tracker; presence composes it, no second source. */
  readonly typing: Pick<TypingTracker, 'snapshot'>;
  readonly listProjects: () => Promise<ReadonlyArray<{ id: number; name: string }>>;
}

interface ProbedSession {
  readonly updatedAt: string | null;
  readonly agent: string | null;
}

interface PresenceProbe {
  readonly ok: boolean;
  readonly sessions: ReadonlyMap<string, ProbedSession>;
  readonly detail: string | null;
  /** null when no probe ran, so truncation is unknown, not "complete". */
  readonly truncated: boolean | null;
  readonly limit: number | null;
}

/** Presence composes the live-session probe with the in-memory activity
 *  tracker: the tracker's phase when the session is live, idle when live
 *  without a phase, offline when the registered session is outside the probe's
 *  window, unknown when the probe failed. */
export type PresenceState = 'thinking' | 'typing' | 'working' | 'idle' | 'offline' | 'unknown';

export interface AgentPresenceView {
  name: string;
  project: string;
  role: string | null;
  /** Live session agent file, null when unknown/offline/probe failed. */
  agent: string | null;
  capabilities: Capability[];
  presence: {
    state: PresenceState;
    lastActivityAt: string | null;
    detail: string | null;
  };
  workload: { openTasks: number; activeTasks: number };
  lastSeenAt: string | null;
}

export interface DeliveryView extends TaskDeliveryRow {
  effectiveState: DeliveryState;
}

export interface BlockerInput {
  reason: string;
  severity: BlockerSeverity;
  responsible?: string | null;
}

export interface PortfolioAgent {
  name: string;
  openTasks: number;
  activeTasks: number;
  blocked: number;
}

export interface PortfolioProject {
  name: string;
  tasks: { open: number; active: number; blocked: number };
  agents: PortfolioAgent[];
}

function text(value: string, label: string): string {
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > MAX_TEXT) {
    throw new AppError(400, 'validation_error', `${label} must be 1 to ${MAX_TEXT} characters`);
  }
  return trimmed;
}

function senderLabel(caller: Caller): string {
  if (caller.kind === 'human') return 'Human';
  if (caller.kind === 'boss') return 'Boss';
  return `Peer ${caller.name}`;
}

/** The agent a delivered task reports back to: the project's scrum-master,
 *  else its coordinator, else the boss. */
function reportingRecipient(registry: RegistrySnapshot, project: string): string {
  const agents = registry.agents.filter((agent) => agent.project === project);
  const scrumMaster = agents.find((agent) => agent.role === 'scrum-master');
  if (scrumMaster !== undefined) return `${scrumMaster.name} (scrum-master)`;
  const coordinator = agents.find((agent) => agent.role === 'coordinator');
  if (coordinator !== undefined) return `${coordinator.name} (coordinator)`;
  return 'boss';
}

function composeDeliveryPrompt(
  task: TaskRecord,
  note: string | null,
  sender: string,
  reportTo: string,
): string {
  const lines = [
    `${sender}: Deliver task #${task.id}: ${task.title}`,
    `Project: ${task.project}`,
    `Status: ${task.status}`,
    '',
    'Acceptance criteria / description:',
    task.description ?? '(none)',
    '',
    `Implementation ref: ${task.implementationRef ?? '(none)'}`,
  ];
  if (note !== null) {
    lines.push('', `${sender} note: ${note}`);
  }
  lines.push('', `This task is now assigned to you. Reply in the lobby to ${reportTo} with your progress.`);
  return lines.join('\n');
}

export class AcmService {
  readonly #store: AcmRepository;
  readonly #tasks: TaskStore;
  readonly #bus: EventBus;
  readonly #registry: () => RegistrySnapshot;
  readonly #prompts: OpenCodePromptPort;
  readonly #sessions: OpenCodeSessionsPort | undefined;
  readonly #typing: Pick<TypingTracker, 'snapshot'>;
  readonly #listProjects: () => Promise<ReadonlyArray<{ id: number; name: string }>>;

  constructor(deps: AcmServiceDeps) {
    this.#store = deps.store;
    this.#tasks = deps.tasks;
    this.#bus = deps.bus;
    this.#registry = deps.registry;
    this.#prompts = deps.prompts;
    this.#sessions = deps.sessions;
    this.#typing = deps.typing;
    this.#listProjects = deps.listProjects;
  }

  async listAgents(caller: Caller): Promise<{
    agents: AgentPresenceView[];
    /** Whether the session window hit its cap. `truncated: null` means presence
     *  could not be read at all, so truncation is unknown rather than absent. */
    sessionWindow: { truncated: boolean | null; limit: number | null };
  }> {
    this.#require(caller, 'read');
    const snapshot = this.#registry();
    const membership = new Set(caller.projects ?? []);
    const agents =
      caller.kind === 'agent'
        ? snapshot.agents.filter((entry) => membership.has(entry.project))
        : snapshot.agents;
    const probe = await this.#probePresence();
    const workload = this.#workloadByProject(new Set(agents.map((entry) => entry.project)));
    const matrix = this.#tasks.roles();
    // One tracker read per request; the phase is only meaningful for a live session.
    const phases = new Map(this.#typing.snapshot().map((entry) => [entry.name, entry.phase]));

    const views = agents.map((entry): AgentPresenceView => {
      const role = entry.role ?? null;
      const capabilities = capabilitiesOf(
        { name: entry.name, kind: 'agent', role, projects: [entry.project] },
        matrix,
      );
      const live = probe.ok ? probe.sessions.get(entry.session) : undefined;
      const state: PresenceState = !probe.ok
        ? 'unknown'
        : live === undefined
          ? 'offline'
          : (phases.get(entry.name) ?? 'idle');
      const lastActivityAt = probe.ok && live !== undefined ? live.updatedAt : null;
      return {
        name: entry.name,
        project: entry.project,
        role,
        agent: probe.ok && live !== undefined ? live.agent : null,
        capabilities: CAPABILITIES.filter((capability) => capabilities.has(capability)),
        presence: {
          state,
          lastActivityAt,
          detail: !probe.ok
            ? probe.detail
            : live === undefined
              ? `session ${entry.session} is not in the live list`
              : `session ${entry.session} is live - ${state}`,
        },
        workload: workload.get(entry.project)?.get(entry.name) ?? { openTasks: 0, activeTasks: 0 },
        lastSeenAt: lastActivityAt,
      };
    });

    return {
      agents: views,
      sessionWindow: { truncated: probe.truncated, limit: probe.limit },
    };
  }

  async deliver(caller: Caller, taskId: number, noteInput?: string | null): Promise<DeliveryView> {
    this.#require(caller, 'assign');
    const task = this.#taskOr404(taskId);
    requireProjectAccess(caller, task.project);
    if (task.assignee === null) {
      throw new AppError(409, 'task_unassigned', `task ${taskId} has no assignee`);
    }
    const note = noteInput === undefined || noteInput === null ? null : text(noteInput, 'note');
    const agent = this.#agentEntry(task.assignee);
    if (agent !== null && agent.project !== task.project) {
      // A task in one project must never prompt another project's agent.
      throw new AppError(
        409,
        'deliver_target_invalid',
        `${task.assignee} is not a registered agent of project ${task.project}`,
      );
    }
    const session = agent?.session ?? null;
    if (task.status === 'Done') {
      throw new AppError(409, 'task_terminal', `task ${taskId} is Done`);
    }

    // Persist the row BEFORE the send: if the insert fails, no prompt is sent.
    // The INSERT carries the terminal check in its WHERE clause, so a task
    // completed between the read above and this write cannot get a delivery.
    const delivery = this.#bus.transaction(() =>
      this.#store.insertDelivery({
        taskId,
        project: task.project,
        toAgent: task.assignee!,
        session,
        state: 'accepted',
        error: null,
        latencyMs: 0,
        createdBy: caller.name,
      }),
    );
    if (delivery === null) {
      const current = this.#taskOr404(taskId);
      if (current.status === 'Done') {
        throw new AppError(409, 'task_terminal', `task ${taskId} is Done`);
      }
      throw new AppError(409, 'deliver_conflict', `task ${taskId} changed during delivery`);
    }

    let state: 'accepted' | 'failed' = 'accepted';
    let error: string | null = null;
    const started = Date.now();
    if (session === null) {
      state = 'failed';
      error = `assignee ${task.assignee} has no registered session`;
    } else {
      try {
        await this.#prompts.prompt(
          session,
          composeDeliveryPrompt(
            task,
            note,
            senderLabel(caller),
            reportingRecipient(this.#registry(), task.project),
          ),
        );
      } catch (err) {
        state = 'failed';
        error = err instanceof Error ? err.message : String(err);
      }
    }
    const latencyMs = Date.now() - started;

    const row = this.#bus.transaction((persist) => {
      const updated = this.#store.recordDeliveryResult(delivery.id, state, error, latencyMs);
      persist(state === 'accepted' ? 'task.delivery.accepted' : 'task.delivery.failed', {
        taskId,
        deliveryId: updated.id,
        project: task.project,
        toAgent: updated.toAgent,
        actor: caller.name,
        ...(error === null ? {} : { error }),
      });
      return updated;
    });
    return this.#deliveryView(row);
  }

  async ackDelivery(caller: Caller, deliveryId: number): Promise<DeliveryView> {
    const delivery = this.#store.deliveryById(deliveryId);
    if (delivery === null) {
      throw new AppError(404, 'delivery_not_found', `delivery ${deliveryId} not found`);
    }
    if (delivery.toAgent !== caller.name) {
      throw new AppError(403, 'not_delivery_target', `delivery ${deliveryId} is not addressed to ${caller.name}`);
    }
    requireProjectAccess(caller, delivery.project);
    if (delivery.state === 'acked') return this.#deliveryView(delivery);
    if (delivery.state === 'processed' || delivery.state === 'completed') {
      throw new AppError(409, 'delivery_terminal', `delivery ${deliveryId} is ${delivery.state}`);
    }

    const acked = this.#bus.transaction((persist) => {
      if (!this.#store.ackDelivery(deliveryId)) return false;
      persist('task.delivery.acked', {
        taskId: delivery.taskId,
        deliveryId,
        project: delivery.project,
        toAgent: delivery.toAgent,
        actor: caller.name,
      });
      return true;
    });
    if (!acked) {
      const current = this.#store.deliveryById(deliveryId);
      if (current !== null && current.state === 'acked') return this.#deliveryView(current);
      throw new AppError(409, 'delivery_terminal', `delivery ${deliveryId} changed during ack`);
    }
    return this.#deliveryView(this.#store.deliveryById(deliveryId)!);
  }

  async listDeliveries(caller: Caller, project: string, limit: number): Promise<DeliveryView[]> {
    this.#require(caller, 'read');
    await this.#projectOr404(project);
    requireProjectAccess(caller, project);
    return this.#store.historyDeliveries(project, limit).map((row) => this.#deliveryView(row));
  }

  async createHandoff(
    caller: Caller,
    taskId: number,
    toAgent: string,
    note: string,
  ): Promise<TaskHandoffRow> {
    // The assignee may hand off their own task without `assign`; ownership is
    // read inside the write transaction, so a stale read cannot authorize it.
    const mayAssign = capabilitiesOf(caller, this.#tasks.roles()).has('assign');
    const target = toAgent.trim();

    try {
      return this.#bus.transaction((persist) => {
        const task = this.#taskOr404(taskId);
        requireProjectAccess(caller, task.project);
        if (task.assignee === null) {
          throw new AppError(409, 'task_unassigned', `task ${taskId} has no assignee`);
        }
        if (!mayAssign && caller.name !== task.assignee) {
          throw new AppError(
            403,
            'not_task_assignee',
            `task ${taskId} is assigned to ${task.assignee}, not ${caller.name}`,
          );
        }
        if (target === task.assignee) {
          throw new AppError(409, 'handoff_same_assignee', `task ${taskId} is already assigned to ${target}`);
        }
        const entry = this.#agentEntry(target);
        if (entry === null || entry.project !== task.project) {
          throw new AppError(
            409,
            'handoff_target_invalid',
            `${target} is not a registered agent of project ${task.project}`,
          );
        }
        if (this.#store.pendingHandoffForTask(taskId) !== null) {
          throw new AppError(409, 'handoff_pending', `task ${taskId} already has a pending handoff`);
        }
        const handoff = this.#store.insertHandoff({
          taskId,
          project: task.project,
          fromAgent: task.assignee!,
          toAgent: target,
          note: text(note, 'note'),
          createdBy: caller.name,
        });
        persist('task.handoff.requested', {
          taskId,
          handoffId: handoff.id,
          project: handoff.project,
          fromAgent: handoff.fromAgent,
          toAgent: handoff.toAgent,
          actor: caller.name,
        });
        return handoff;
      });
    } catch (err) {
      // The partial unique index is the real fence; the pre-check above only
      // avoids the common case. A lost race answers the same 409.
      if (this.#isUniqueViolation(err)) {
        throw new AppError(409, 'handoff_pending', `task ${taskId} already has a pending handoff`);
      }
      throw err;
    }
  }

  async acceptHandoff(
    caller: Caller,
    handoffId: number,
  ): Promise<{
    handoff: TaskHandoffRow;
    task: { id: number; assignee: string | null; status: Status; revision: number };
  }> {
    const handoff = this.#store.handoffById(handoffId);
    if (handoff === null) {
      throw new AppError(404, 'handoff_not_found', `handoff ${handoffId} not found`);
    }
    if (caller.name !== handoff.toAgent) {
      throw new AppError(403, 'not_handoff_target', `handoff ${handoffId} is not addressed to ${caller.name}`);
    }
    requireProjectAccess(caller, handoff.project);

    return this.#bus.transaction((persist) => {
      const current = this.#store.handoffById(handoffId);
      if (current === null || current.state !== 'pending') {
        throw new AppError(409, 'handoff_not_pending', `handoff ${handoffId} is not pending`);
      }
      const task = this.#taskOr404(current.taskId);
      if (task.assignee !== current.fromAgent) {
        throw new AppError(
          409,
          'handoff_stale',
          `task ${task.id} is no longer assigned to ${current.fromAgent}`,
        );
      }
      if (!this.#tasks.transfer(task.id, current.fromAgent, current.toAgent)) {
        throw new AppError(
          409,
          'handoff_stale',
          `task ${task.id} changed before the handoff was accepted`,
        );
      }
      if (!this.#store.acceptHandoff(handoffId, caller.name)) {
        throw new AppError(409, 'handoff_not_pending', `handoff ${handoffId} is not pending`);
      }
      this.#tasks.insertEvent({
        taskId: task.id,
        actor: caller.name,
        actorKind: caller.kind,
        kind: 'assigned',
        field: 'assignee',
        oldValue: current.fromAgent,
        newValue: current.toAgent,
      });
      persist('task.handoff.accepted', {
        taskId: task.id,
        handoffId,
        project: current.project,
        fromAgent: current.fromAgent,
        toAgent: current.toAgent,
        actor: caller.name,
      });
      const updatedTask = this.#tasks.findById(task.id)!;
      const updatedHandoff = this.#store.handoffById(handoffId)!;
      return {
        handoff: updatedHandoff,
        task: {
          id: updatedTask.id,
          assignee: updatedTask.assignee,
          status: updatedTask.status,
          revision: updatedTask.revision,
        },
      };
    });
  }

  async declineHandoff(caller: Caller, handoffId: number): Promise<TaskHandoffRow> {
    const handoff = this.#store.handoffById(handoffId);
    if (handoff === null) {
      throw new AppError(404, 'handoff_not_found', `handoff ${handoffId} not found`);
    }
    if (caller.name !== handoff.toAgent) {
      throw new AppError(403, 'not_handoff_target', `handoff ${handoffId} is not addressed to ${caller.name}`);
    }
    requireProjectAccess(caller, handoff.project);
    if (handoff.state === 'declined') return handoff;
    if (handoff.state !== 'pending') {
      throw new AppError(409, 'handoff_not_pending', `handoff ${handoffId} is ${handoff.state}`);
    }

    const declined = this.#bus.transaction((persist) => {
      if (!this.#store.declineHandoff(handoffId, caller.name)) return false;
      persist('task.handoff.declined', {
        taskId: handoff.taskId,
        handoffId,
        project: handoff.project,
        fromAgent: handoff.fromAgent,
        toAgent: handoff.toAgent,
        actor: caller.name,
      });
      return true;
    });
    if (!declined) {
      const current = this.#store.handoffById(handoffId);
      if (current !== null && current.state === 'declined') return current;
      throw new AppError(409, 'handoff_not_pending', `handoff ${handoffId} changed during decline`);
    }
    return this.#store.handoffById(handoffId)!;
  }

  async raiseBlocker(caller: Caller, taskId: number, input: BlockerInput): Promise<TaskBlockerRow> {
    this.#require(caller, 'comment');
    const task = this.#taskOr404(taskId);
    requireProjectAccess(caller, task.project);
    if (!BLOCKER_SEVERITIES.includes(input.severity)) {
      throw new AppError(400, 'validation_error', `severity must be one of ${BLOCKER_SEVERITIES.join(', ')}`);
    }
    const reason = text(input.reason, 'reason');
    const responsible =
      input.responsible === undefined || input.responsible === null
        ? null
        : text(input.responsible, 'responsible');

    return this.#bus.transaction((persist) => {
      const blocker = this.#store.insertBlocker({
        taskId,
        project: task.project,
        reason,
        severity: input.severity,
        responsible,
        raisedBy: caller.name,
        raisedByKind: caller.kind,
      });
      this.#tasks.insertEvent({
        taskId,
        actor: caller.name,
        actorKind: caller.kind,
        kind: 'blocked',
        body: reason,
        newValue: input.severity,
      });
      persist('task.blocker.raised', {
        taskId,
        blockerId: blocker.id,
        project: blocker.project,
        severity: blocker.severity,
        responsible: blocker.responsible,
        actor: caller.name,
      });
      return blocker;
    });
  }

  async resolveBlocker(caller: Caller, blockerId: number, resolution: string): Promise<TaskBlockerRow> {
    const blocker = this.#store.blockerById(blockerId);
    if (blocker === null) {
      throw new AppError(404, 'blocker_not_found', `blocker ${blockerId} not found`);
    }
    requireProjectAccess(caller, blocker.project);
    const task = this.#taskOr404(blocker.taskId);
    if (!this.#mayResolveBlocker(caller, blocker, task)) {
      throw new AppError(403, 'not_allowed', `${caller.name} may not resolve blocker ${blockerId}`);
    }
    if (blocker.status !== 'open') {
      throw new AppError(409, 'blocker_not_open', `blocker ${blockerId} is already ${blocker.status}`);
    }
    const body = text(resolution, 'resolution');

    this.#bus.transaction((persist) => {
      if (!this.#store.resolveBlocker(blockerId, body)) {
        throw new AppError(409, 'blocker_not_open', `blocker ${blockerId} changed during resolution`);
      }
      this.#tasks.insertEvent({
        taskId: blocker.taskId,
        actor: caller.name,
        actorKind: caller.kind,
        kind: 'unblocked',
        body,
      });
      persist('task.blocker.resolved', {
        taskId: blocker.taskId,
        blockerId,
        project: blocker.project,
        actor: caller.name,
      });
    });
    return this.#store.blockerById(blockerId)!;
  }

  async escalateBlocker(
    caller: Caller,
    blockerId: number,
    to: EscalationTarget,
  ): Promise<{ blocker: TaskBlockerRow; escalation: BlockerEscalationRow }> {
    const blocker = this.#store.blockerById(blockerId);
    if (blocker === null) {
      throw new AppError(404, 'blocker_not_found', `blocker ${blockerId} not found`);
    }
    requireProjectAccess(caller, blocker.project);
    if (!this.#mayEscalate(caller)) {
      throw new AppError(403, 'not_allowed', `${caller.name} may not escalate blockers`);
    }
    if (!ESCALATION_TARGETS.includes(to)) {
      throw new AppError(400, 'validation_error', `to must be one of ${ESCALATION_TARGETS.join(', ')}`);
    }
    if (blocker.status !== 'open') {
      throw new AppError(409, 'blocker_not_open', `blocker ${blockerId} is ${blocker.status}`);
    }
    const tier = to === 'boss' ? 3 : 2;
    const existing = this.#store.findBlockerEscalation(blockerId, tier);
    if (existing !== null) {
      return { blocker, escalation: existing };
    }

    try {
      return this.#bus.transaction((persist) => {
        this.#store.setBlockerEscalation(blockerId, to);
        const escalation = this.#store.insertBlockerEscalation({
          subjectId: blockerId,
          reason: blocker.reason,
          tier,
          raisedBy: caller.name,
          details: `blocker on task ${blocker.taskId} in project ${blocker.project}`,
        });
        persist('task.blocker.escalated', {
          taskId: blocker.taskId,
          blockerId,
          project: blocker.project,
          to,
          tier,
          actor: caller.name,
        });
        return { blocker: this.#store.blockerById(blockerId)!, escalation };
      });
    } catch (err) {
      // The partial unique index makes escalation idempotent under a race too.
      if (this.#isUniqueViolation(err)) {
        const existing = this.#store.findBlockerEscalation(blockerId, tier);
        if (existing !== null) {
          return { blocker: this.#store.blockerById(blockerId)!, escalation: existing };
        }
      }
      throw err;
    }
  }

  async listBlockers(
    caller: Caller,
    project: string,
    status?: BlockerStatus,
  ): Promise<TaskBlockerRow[]> {
    this.#require(caller, 'read');
    await this.#projectOr404(project);
    requireProjectAccess(caller, project);
    return this.#store.listBlockers(project, status);
  }

  async portfolio(caller: Caller): Promise<{
    projects: PortfolioProject[];
    openBlockers: Array<TaskBlockerRow & { ageHours: number }>;
    pendingHandoffs: Array<TaskHandoffRow & { ageHours: number }>;
    deliveries: Record<'accepted' | 'failed' | 'acked' | 'processed', number>;
    conflicts: Array<{ agent: string; projects: string[] }>;
  }> {
    if (caller.kind !== 'human' && caller.kind !== 'boss') {
      throw new AppError(403, 'human_only', 'the portfolio requires a human or boss principal');
    }
    const projects = await this.#listProjects();
    const snapshot = this.#registry();
    const openBlockers = this.#store.openBlockers();
    const pendingHandoffs = this.#store.pendingHandoffs();
    const nowMs = Date.now();
    const ageHours = (iso: string): number => Math.max(0, (nowMs - Date.parse(iso)) / 3_600_000);
    const assigneeProjects = new Map<string, Set<string>>();
    const projectRows: PortfolioProject[] = [];

    for (const project of projects) {
      const tasks = this.#tasks.list({ project: project.name });
      const byAgent = new Map<string, PortfolioAgent>();
      const agent = (name: string): PortfolioAgent => {
        let row = byAgent.get(name);
        if (row === undefined) {
          row = { name, openTasks: 0, activeTasks: 0, blocked: 0 };
          byAgent.set(name, row);
        }
        return row;
      };
      let open = 0;
      let active = 0;
      for (const task of tasks) {
        if (task.status !== 'Done') {
          open += 1;
          if (task.assignee !== null) {
            agent(task.assignee).openTasks += 1;
            const seen = assigneeProjects.get(task.assignee) ?? new Set<string>();
            seen.add(project.name);
            assigneeProjects.set(task.assignee, seen);
          }
        }
        if (ACTIVE_STATUSES.has(task.status)) {
          active += 1;
          if (task.assignee !== null) agent(task.assignee).activeTasks += 1;
        }
      }
      const blocked = openBlockers.filter((blocker) => blocker.project === project.name);
      for (const blocker of blocked) {
        if (blocker.responsible !== null) agent(blocker.responsible).blocked += 1;
      }
      const agents = snapshot.agents
        .filter((entry) => entry.project === project.name)
        .map((entry) => byAgent.get(entry.name) ?? { name: entry.name, openTasks: 0, activeTasks: 0, blocked: 0 });
      // An unknown-but-responsible name still counts; list it too.
      for (const row of byAgent.values()) {
        if (!agents.some((entry) => entry.name === row.name)) agents.push(row);
      }
      projectRows.push({
        name: project.name,
        tasks: { open, active, blocked: blocked.length },
        agents,
      });
    }

    const conflicts = [...assigneeProjects.entries()]
      .filter(([, names]) => names.size > 1)
      .map(([agentName, names]) => ({ agent: agentName, projects: [...names] }));

    return {
      projects: projectRows,
      openBlockers: openBlockers.map((blocker) => ({ ...blocker, ageHours: ageHours(blocker.createdAt) })),
      pendingHandoffs: pendingHandoffs.map((handoff) => ({ ...handoff, ageHours: ageHours(handoff.createdAt) })),
      deliveries: {
        ...this.#store.deliveryCounts(),
        // Same rule as the read route: a row whose effective state is processed.
        processed: this.#store.allDeliveries().filter((row) => this.#isProcessed(row)).length,
      },
      conflicts,
    };
  }

  async history(
    caller: Caller,
    project: string,
    limit: number,
    offset = 0,
  ): Promise<HistoryEntry[]> {
    this.#require(caller, 'read');
    await this.#projectOr404(project);
    requireProjectAccess(caller, project);
    // Each source must yield enough rows to fill [offset, offset + limit), so it
    // is asked for that many; the merged sort then windows the page.
    const window = offset + limit;
    const entries: HistoryEntry[] = [
      ...this.#store.historyTaskEvents(project, window).map((event) => {
        const parts = [event.kind];
        if (event.field !== null) parts.push(event.field);
        if (event.oldValue !== null || event.newValue !== null) {
          parts.push(`${event.oldValue ?? 'null'} -> ${event.newValue ?? 'null'}`);
        }
        if (event.body !== null) parts.push(event.body);
        return {
          type: 'task_event' as const,
          at: event.ts,
          actor: event.actor,
          taskId: event.taskId,
          summary: parts.join(' '),
        };
      }),
      ...this.#store.historyDeliveries(project, window).map((delivery) => ({
        type: 'delivery' as const,
        at: delivery.createdAt,
        actor: delivery.createdBy,
        taskId: delivery.taskId,
        summary: `delivery ${delivery.state} to ${delivery.toAgent}`,
      })),
      ...this.#store.historyHandoffs(project, window).map((handoff) => ({
        type: 'handoff' as const,
        at: handoff.createdAt,
        actor: handoff.createdBy,
        taskId: handoff.taskId,
        summary: `handoff ${handoff.state} ${handoff.fromAgent} -> ${handoff.toAgent}`,
      })),
      ...this.#store.historyBlockers(project, window).map((blocker) => ({
        type: 'blocker' as const,
        at: blocker.createdAt,
        actor: blocker.raisedBy,
        taskId: blocker.taskId,
        summary: `blocker ${blocker.status} (${blocker.severity}): ${blocker.reason}`,
      })),
      ...this.#store.historyEscalations(project, window).map((escalation) => ({
        type: 'escalation' as const,
        at: escalation.raisedAt,
        actor: escalation.raisedBy,
        taskId: null,
        summary: `blocker escalation tier ${escalation.tier}`,
      })),
    ];
    entries.sort(
      (a, b) =>
        b.at.localeCompare(a.at) ||
        a.type.localeCompare(b.type) ||
        a.summary.localeCompare(b.summary),
    );
    return entries.slice(offset, offset + limit);
  }

  #require(caller: Caller, capability: Capability): void {
    requireCapability(caller, this.#tasks.roles(), capability);
  }

  #taskOr404(id: number): TaskRecord {
    const task = this.#tasks.findById(id);
    if (task === null) throw new AppError(404, 'task_not_found', `task ${id} not found`);
    return task;
  }

  async #projectOr404(project: string): Promise<void> {
    const projects = await this.#listProjects();
    if (!projects.some((entry) => entry.name === project)) {
      throw new AppError(404, 'project_not_found', `project ${project} not found`);
    }
  }

  #agentEntry(name: string): { project: string; session: string } | null {
    const entry = this.#registry().agents.find((agent) => agent.name === name);
    return entry === undefined ? null : { project: entry.project, session: entry.session };
  }

  async #probePresence(): Promise<PresenceProbe> {
    if (this.#sessions === undefined) {
      return { ok: false, sessions: new Map(), detail: 'no session probe port', truncated: null, limit: null };
    }
    try {
      const window = await this.#sessions.listSessions();
      return {
        ok: true,
        sessions: new Map(
          window.sessions.map((session) => [
            session.id,
            { updatedAt: session.updatedAt, agent: session.agent },
          ]),
        ),
        detail: null,
        truncated: window.truncated,
        limit: window.limit,
      };
    } catch (err) {
      return {
        ok: false,
        sessions: new Map(),
        detail: err instanceof Error ? err.message : String(err),
        truncated: null,
        limit: null,
      };
    }
  }

  #workloadByProject(
    projects: ReadonlySet<string>,
  ): Map<string, Map<string, { openTasks: number; activeTasks: number }>> {
    const out = new Map<string, Map<string, { openTasks: number; activeTasks: number }>>();
    for (const project of projects) {
      const agents = new Map<string, { openTasks: number; activeTasks: number }>();
      for (const task of this.#tasks.list({ project })) {
        if (task.assignee === null) continue;
        const row = agents.get(task.assignee) ?? { openTasks: 0, activeTasks: 0 };
        if (task.status !== 'Done') row.openTasks += 1;
        if (ACTIVE_STATUSES.has(task.status)) row.activeTasks += 1;
        agents.set(task.assignee, row);
      }
      out.set(project, agents);
    }
    return out;
  }

  /** Transport state is stored as-is; a later task event by the assignee is
   *  evidence the agent processed it, so the read derives `processed` without
   *  rewriting the stored row. */
  #isProcessed(row: TaskDeliveryRow): boolean {
    // Transport failure is not processing evidence: only an accepted (or
    // acked) delivery can derive `processed` from a later assignee event.
    if (row.state !== 'accepted' && row.state !== 'acked') return false;
    return this.#tasks
      .eventsOf(row.taskId)
      .some((event) => event.actor === row.toAgent && event.ts > row.createdAt);
  }

  #deliveryView(row: TaskDeliveryRow): DeliveryView {
    const effectiveState: DeliveryState = this.#isProcessed(row) ? 'processed' : row.state;
    return { ...row, effectiveState };
  }

  #isUniqueViolation(err: unknown): boolean {
    return (err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE';
  }

  #mayResolveBlocker(caller: Caller, blocker: TaskBlockerRow, task: TaskRecord): boolean {
    if (caller.kind === 'human' || caller.kind === 'boss') return true;
    if (caller.role === 'coordinator' || caller.role === 'scrum-master') return true;
    return caller.name === blocker.raisedBy || caller.name === task.assignee;
  }

  #mayEscalate(caller: Caller): boolean {
    if (caller.kind === 'human' || caller.kind === 'boss') return true;
    return caller.role === 'coordinator' || caller.role === 'scrum-master';
  }
}
