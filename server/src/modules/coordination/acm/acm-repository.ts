// ACM infrastructure - prepared-statement repository over the shared
// better-sqlite3 handle. The synchronous writes join EventBus.transaction, so
// the service commits a delivery/handoff/blocker row, its task event and its
// bus event atomically.
import type Database from 'better-sqlite3';
import type {
  BlockerEscalationRow,
  BlockerSeverity,
  BlockerStatus,
  NewTaskBlocker,
  NewTaskDelivery,
  NewTaskHandoff,
  ProjectTaskEventRow,
  TaskBlockerRow,
  TaskDeliveryRow,
  TaskHandoffRow,
} from './domain.js';

type Raw = Record<string, unknown>;

const now = (): string => new Date().toISOString();

function mapDelivery(row: Raw): TaskDeliveryRow {
  return {
    id: Number(row.id),
    taskId: Number(row.task_id),
    project: String(row.project),
    toAgent: String(row.to_agent),
    session: (row.session as string | null) ?? null,
    state: row.state as TaskDeliveryRow['state'],
    error: (row.error as string | null) ?? null,
    latencyMs: row.latency_ms === null ? null : Number(row.latency_ms),
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    ackedAt: (row.acked_at as string | null) ?? null,
    processedAt: (row.processed_at as string | null) ?? null,
  };
}

function mapHandoff(row: Raw): TaskHandoffRow {
  return {
    id: Number(row.id),
    taskId: Number(row.task_id),
    project: String(row.project),
    fromAgent: String(row.from_agent),
    toAgent: String(row.to_agent),
    note: String(row.note),
    state: row.state as TaskHandoffRow['state'],
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    resolvedAt: (row.resolved_at as string | null) ?? null,
    resolvedBy: (row.resolved_by as string | null) ?? null,
  };
}

function mapBlocker(row: Raw): TaskBlockerRow {
  return {
    id: Number(row.id),
    taskId: Number(row.task_id),
    project: String(row.project),
    reason: String(row.reason),
    severity: row.severity as BlockerSeverity,
    responsible: (row.responsible as string | null) ?? null,
    raisedBy: String(row.raised_by),
    raisedByKind: String(row.raised_by_kind),
    status: row.status as BlockerStatus,
    resolution: (row.resolution as string | null) ?? null,
    createdAt: String(row.created_at),
    resolvedAt: (row.resolved_at as string | null) ?? null,
    escalatedTo: (row.escalated_to as string | null) ?? null,
    escalatedAt: (row.escalated_at as string | null) ?? null,
  };
}

function mapEscalation(row: Raw): BlockerEscalationRow {
  return {
    id: Number(row.id),
    subjectKind: String(row.subject_kind),
    subjectId: Number(row.subject_id),
    reason: String(row.reason),
    tier: Number(row.tier),
    raisedBy: String(row.raised_by),
    raisedAt: String(row.raised_at),
    resolvedAt: (row.resolved_at as string | null) ?? null,
    details: (row.details as string | null) ?? null,
  };
}

const DELIVERY_COLS =
  'id, task_id, project, to_agent, session, state, error, latency_ms, created_by, created_at, updated_at, acked_at, processed_at';
const HANDOFF_COLS =
  'id, task_id, project, from_agent, to_agent, note, state, created_by, created_at, resolved_at, resolved_by';
const BLOCKER_COLS =
  'id, task_id, project, reason, severity, responsible, raised_by, raised_by_kind, status, resolution, created_at, resolved_at, escalated_to, escalated_at';
const ESCALATION_COLS =
  'id, subject_kind, subject_id, reason, tier, raised_by, raised_at, resolved_at, details';

export class AcmRepository {
  readonly #db: Database.Database;
  readonly #insertDelivery: Database.Statement;
  readonly #recordDeliveryResult: Database.Statement;
  readonly #deliveryById: Database.Statement;
  readonly #ackDelivery: Database.Statement;
  readonly #deliveryCounts: Database.Statement;
  readonly #historyDeliveries: Database.Statement;
  readonly #allDeliveries: Database.Statement;

  readonly #insertHandoff: Database.Statement;
  readonly #handoffById: Database.Statement;
  readonly #pendingHandoffForTask: Database.Statement;
  readonly #acceptHandoff: Database.Statement;
  readonly #declineHandoff: Database.Statement;
  readonly #pendingHandoffs: Database.Statement;
  readonly #pendingHandoffsInProject: Database.Statement;
  readonly #historyHandoffs: Database.Statement;

  readonly #insertBlocker: Database.Statement;
  readonly #blockerById: Database.Statement;
  readonly #resolveBlocker: Database.Statement;
  readonly #setBlockerEscalation: Database.Statement;
  readonly #listBlockers: Database.Statement;
  readonly #listBlockersByStatus: Database.Statement;
  readonly #openBlockers: Database.Statement;
  readonly #openBlockersInProject: Database.Statement;
  readonly #historyBlockers: Database.Statement;

  readonly #findEscalation: Database.Statement;
  readonly #insertEscalation: Database.Statement;
  readonly #historyEscalations: Database.Statement;

  readonly #historyTaskEvents: Database.Statement;

  constructor(db: Database.Database) {
    this.#db = db;

    this.#insertDelivery = db.prepare(
      `INSERT INTO task_deliveries
         (task_id, project, to_agent, session, state, error, latency_ms, created_by, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM tasks WHERE id = ? AND status <> 'Done')`,
    );
    this.#recordDeliveryResult = db.prepare(
      `UPDATE task_deliveries SET state = ?, error = ?, latency_ms = ?, updated_at = ?
       WHERE id = ?`,
    );
    this.#deliveryById = db.prepare(
      `SELECT ${DELIVERY_COLS} FROM task_deliveries WHERE id = ?`,
    );
    this.#ackDelivery = db.prepare(
      `UPDATE task_deliveries
       SET state = 'acked', acked_at = ?, updated_at = ?
       WHERE id = ? AND state IN ('accepted','failed')`,
    );
    this.#deliveryCounts = db.prepare(
      'SELECT state, COUNT(*) AS n FROM task_deliveries GROUP BY state',
    );
    this.#historyDeliveries = db.prepare(
      `SELECT ${DELIVERY_COLS} FROM task_deliveries
       WHERE project = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
    );
    this.#allDeliveries = db.prepare(`SELECT ${DELIVERY_COLS} FROM task_deliveries ORDER BY id`);

    this.#insertHandoff = db.prepare(
      `INSERT INTO task_handoffs
         (task_id, project, from_agent, to_agent, note, state, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
    );
    this.#handoffById = db.prepare(`SELECT ${HANDOFF_COLS} FROM task_handoffs WHERE id = ?`);
    this.#pendingHandoffForTask = db.prepare(
      `SELECT ${HANDOFF_COLS} FROM task_handoffs
       WHERE task_id = ? AND state = 'pending' ORDER BY id DESC LIMIT 1`,
    );
    this.#acceptHandoff = db.prepare(
      `UPDATE task_handoffs SET state = 'accepted', resolved_at = ?, resolved_by = ?
       WHERE id = ? AND state = 'pending'`,
    );
    this.#declineHandoff = db.prepare(
      `UPDATE task_handoffs SET state = 'declined', resolved_at = ?, resolved_by = ?
       WHERE id = ? AND state = 'pending'`,
    );
    this.#pendingHandoffs = db.prepare(
      `SELECT ${HANDOFF_COLS} FROM task_handoffs WHERE state = 'pending' ORDER BY created_at, id`,
    );
    this.#pendingHandoffsInProject = db.prepare(
      `SELECT ${HANDOFF_COLS} FROM task_handoffs
       WHERE state = 'pending' AND project = ? ORDER BY created_at, id`,
    );
    this.#historyHandoffs = db.prepare(
      `SELECT ${HANDOFF_COLS} FROM task_handoffs
       WHERE project = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
    );

    this.#insertBlocker = db.prepare(
      `INSERT INTO task_blockers
         (task_id, project, reason, severity, responsible, raised_by, raised_by_kind,
          status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
    );
    this.#blockerById = db.prepare(`SELECT ${BLOCKER_COLS} FROM task_blockers WHERE id = ?`);
    this.#resolveBlocker = db.prepare(
      `UPDATE task_blockers SET status = 'resolved', resolution = ?, resolved_at = ?
       WHERE id = ? AND status = 'open'`,
    );
    this.#setBlockerEscalation = db.prepare(
      'UPDATE task_blockers SET escalated_to = ?, escalated_at = ? WHERE id = ?',
    );
    this.#listBlockers = db.prepare(
      `SELECT ${BLOCKER_COLS} FROM task_blockers WHERE project = ? ORDER BY created_at DESC, id DESC`,
    );
    this.#listBlockersByStatus = db.prepare(
      `SELECT ${BLOCKER_COLS} FROM task_blockers WHERE project = ? AND status = ?
       ORDER BY created_at DESC, id DESC`,
    );
    this.#openBlockers = db.prepare(
      `SELECT ${BLOCKER_COLS} FROM task_blockers WHERE status = 'open' ORDER BY created_at, id`,
    );
    this.#openBlockersInProject = db.prepare(
      `SELECT ${BLOCKER_COLS} FROM task_blockers WHERE status = 'open' AND project = ?
       ORDER BY created_at, id`,
    );
    this.#historyBlockers = db.prepare(
      `SELECT ${BLOCKER_COLS} FROM task_blockers
       WHERE project = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
    );

    this.#findEscalation = db.prepare(
      `SELECT ${ESCALATION_COLS} FROM coordination_escalations
       WHERE subject_kind = 'blocker' AND subject_id = ? AND tier = ?
       ORDER BY id LIMIT 1`,
    );
    this.#insertEscalation = db.prepare(
      `INSERT INTO coordination_escalations
         (subject_kind, subject_id, reason, tier, raised_by, raised_at, details)
       VALUES ('blocker', ?, ?, ?, ?, ?, ?)`,
    );
    this.#historyEscalations = db.prepare(
      `SELECT ${ESCALATION_COLS.split(', ')
        .map((column) => `e.${column}`)
        .join(', ')}
       FROM coordination_escalations e
       JOIN task_blockers b ON b.id = e.subject_id
       WHERE e.subject_kind = 'blocker' AND b.project = ?
       ORDER BY e.raised_at DESC, e.id DESC LIMIT ?`,
    );

    this.#historyTaskEvents = db.prepare(
      `SELECT e.id, e.task_id, e.actor, e.kind, e.field, e.old_value, e.new_value, e.body, e.ts
       FROM task_events e
       JOIN tasks t ON t.id = e.task_id
       JOIN registered_projects rp ON rp.id = t.project_id
       WHERE rp.name = ? ORDER BY e.ts DESC, e.id DESC LIMIT ?`,
    );
  }

  insertDelivery(input: NewTaskDelivery): TaskDeliveryRow | null {
    const ts = now();
    const info = this.#insertDelivery.run(
      input.taskId,
      input.project,
      input.toAgent,
      input.session,
      input.state,
      input.error,
      input.latencyMs,
      input.createdBy,
      ts,
      ts,
      input.taskId,
    );
    if (info.changes === 0) return null;
    return this.deliveryById(Number(info.lastInsertRowid))!;
  }

  deliveryById(id: number): TaskDeliveryRow | null {
    const row = this.#deliveryById.get(id) as Raw | undefined;
    return row === undefined ? null : mapDelivery(row);
  }

  /** Records the transport outcome of a delivery row inserted before the send. */
  recordDeliveryResult(
    id: number,
    state: 'accepted' | 'failed',
    error: string | null,
    latencyMs: number,
  ): TaskDeliveryRow {
    this.#recordDeliveryResult.run(state, error, latencyMs, now(), id);
    return this.deliveryById(id)!;
  }

  /** True only when the row was still accepted/failed (idempotent second ack
   *  returns false, and the caller then reads the already-acked row). */
  ackDelivery(id: number): boolean {
    const ts = now();
    return this.#ackDelivery.run(ts, ts, id).changes === 1;
  }

  deliveryCounts(): Record<'accepted' | 'failed' | 'acked', number> {
    const counts = { accepted: 0, failed: 0, acked: 0 };
    for (const row of this.#deliveryCounts.all() as Array<{ state: string; n: number }>) {
      if (row.state === 'accepted' || row.state === 'failed' || row.state === 'acked') {
        counts[row.state] = row.n;
      }
    }
    return counts;
  }

  historyDeliveries(project: string, limit: number): TaskDeliveryRow[] {
    return (this.#historyDeliveries.all(project, limit) as Raw[]).map(mapDelivery);
  }

  /** Every delivery row; the portfolio derives `processed` from these. */
  allDeliveries(): TaskDeliveryRow[] {
    return (this.#allDeliveries.all() as Raw[]).map(mapDelivery);
  }

  insertHandoff(input: NewTaskHandoff): TaskHandoffRow {
    const ts = now();
    const info = this.#insertHandoff.run(
      input.taskId,
      input.project,
      input.fromAgent,
      input.toAgent,
      input.note,
      input.createdBy,
      ts,
    );
    return this.handoffById(Number(info.lastInsertRowid))!;
  }

  handoffById(id: number): TaskHandoffRow | null {
    const row = this.#handoffById.get(id) as Raw | undefined;
    return row === undefined ? null : mapHandoff(row);
  }

  pendingHandoffForTask(taskId: number): TaskHandoffRow | null {
    const row = this.#pendingHandoffForTask.get(taskId) as Raw | undefined;
    return row === undefined ? null : mapHandoff(row);
  }

  acceptHandoff(id: number, by: string): boolean {
    const ts = now();
    return this.#acceptHandoff.run(ts, by, id).changes === 1;
  }

  declineHandoff(id: number, by: string): boolean {
    const ts = now();
    return this.#declineHandoff.run(ts, by, id).changes === 1;
  }

  pendingHandoffs(project?: string): TaskHandoffRow[] {
    const rows =
      project === undefined
        ? (this.#pendingHandoffs.all() as Raw[])
        : (this.#pendingHandoffsInProject.all(project) as Raw[]);
    return rows.map(mapHandoff);
  }

  historyHandoffs(project: string, limit: number): TaskHandoffRow[] {
    return (this.#historyHandoffs.all(project, limit) as Raw[]).map(mapHandoff);
  }

  insertBlocker(input: NewTaskBlocker): TaskBlockerRow {
    const info = this.#insertBlocker.run(
      input.taskId,
      input.project,
      input.reason,
      input.severity,
      input.responsible,
      input.raisedBy,
      input.raisedByKind,
      now(),
    );
    return this.blockerById(Number(info.lastInsertRowid))!;
  }

  blockerById(id: number): TaskBlockerRow | null {
    const row = this.#blockerById.get(id) as Raw | undefined;
    return row === undefined ? null : mapBlocker(row);
  }

  resolveBlocker(id: number, resolution: string): boolean {
    const ts = now();
    return this.#resolveBlocker.run(resolution, ts, id).changes === 1;
  }

  setBlockerEscalation(id: number, to: string): void {
    this.#setBlockerEscalation.run(to, now(), id);
  }

  listBlockers(project: string, status?: BlockerStatus): TaskBlockerRow[] {
    const rows =
      status === undefined
        ? (this.#listBlockers.all(project) as Raw[])
        : (this.#listBlockersByStatus.all(project, status) as Raw[]);
    return rows.map(mapBlocker);
  }

  openBlockers(project?: string): TaskBlockerRow[] {
    const rows =
      project === undefined
        ? (this.#openBlockers.all() as Raw[])
        : (this.#openBlockersInProject.all(project) as Raw[]);
    return rows.map(mapBlocker);
  }

  historyBlockers(project: string, limit: number): TaskBlockerRow[] {
    return (this.#historyBlockers.all(project, limit) as Raw[]).map(mapBlocker);
  }

  findBlockerEscalation(subjectId: number, tier: number): BlockerEscalationRow | null {
    const row = this.#findEscalation.get(subjectId, tier) as Raw | undefined;
    return row === undefined ? null : mapEscalation(row);
  }

  insertBlockerEscalation(input: {
    subjectId: number;
    reason: string;
    tier: number;
    raisedBy: string;
    details: string | null;
  }): BlockerEscalationRow {
    const ts = now();
    const info = this.#insertEscalation.run(
      input.subjectId,
      input.reason,
      input.tier,
      input.raisedBy,
      ts,
      input.details,
    );
    const row = this.#db
      .prepare(`SELECT ${ESCALATION_COLS} FROM coordination_escalations WHERE id = ?`)
      .get(Number(info.lastInsertRowid)) as Raw;
    return mapEscalation(row);
  }

  historyEscalations(project: string, limit: number): BlockerEscalationRow[] {
    return (this.#historyEscalations.all(project, limit) as Raw[]).map(mapEscalation);
  }

  historyTaskEvents(project: string, limit: number): ProjectTaskEventRow[] {
    return (this.#historyTaskEvents.all(project, limit) as Raw[]).map((row) => ({
      id: Number(row.id),
      taskId: Number(row.task_id),
      actor: String(row.actor),
      kind: String(row.kind),
      field: (row.field as string | null) ?? null,
      oldValue: (row.old_value as string | null) ?? null,
      newValue: (row.new_value as string | null) ?? null,
      body: (row.body as string | null) ?? null,
      ts: String(row.ts),
    }));
  }
}
