// Tasks infrastructure - repository over the raw better-sqlite3 handle
// (modules/tasks/infrastructure), mirroring ChatMessageRepository. The
// synchronous writes can join EventBus.transaction(), so the service commits
// a task row, its events and its bus event atomically.
import type Database from 'better-sqlite3';
import type { Capability } from '../domain/capabilities.js';
import { STATUSES, type Status } from '../domain/statuses.js';
import {
  BUMP_FIELDS,
  type DependencyRow,
  type NewTask,
  type NewTaskEvent,
  type Tag,
  type TaskBacklogLink,
  type TaskEventRecord,
  type TaskFilter,
  type TaskRecord,
} from '../domain/task.js';
import type { DependentTask, TaskCounts, TaskPatch, TaskStore } from '../application/ports.js';

const TASK_COLS = `t.id, t.project_id AS projectId, rp.name AS project, t.phase, t.title,
  t.description, t.assignee, t.status, t.tag_id AS tagId, t.external_ref AS externalRef,
  t.backlog_item_id AS backlogItemId, t.created_at AS createdAt, t.updated_at AS updatedAt,
  t.revision, t.implementation_ref AS implementationRef,
  t.implementation_ref_norm AS implementationRefNorm, t.handoff_note AS handoffNote,
  (SELECT COUNT(*) FROM task_verdicts v WHERE v.task_id = t.id AND v.decision = 'fail')
    AS failedVerdicts,
  t.created_by AS createdBy,
  b.number AS backlogNumber, b.title AS backlogTitle,
  __ACCEPTANCE__ AS acceptanceCriteria, b.type AS itemType,
  s.id AS backlogSprintId, s.number AS backlogSprintNumber,
  s.name AS backlogSprintName, s.status AS backlogSprintStatus,
  CASE
    WHEN s.status = 'active' THEN 'active'
    WHEN b.id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM sprints act
        WHERE act.project_id = t.project_id AND act.status = 'active'
      )
      AND EXISTS (
        SELECT 1 FROM sprint_items csi
        JOIN sprints cs ON cs.id = csi.sprint_id
        WHERE csi.backlog_item_id = b.id
          AND csi.removed_at IS NOT NULL
          AND csi.outcome = 'carried'
          AND cs.project_id = t.project_id
          AND cs.status = 'completed'
          AND cs.id = (
            SELECT lc.id FROM sprints lc
            WHERE lc.project_id = t.project_id AND lc.status = 'completed'
            ORDER BY lc.ended_at DESC, lc.id DESC LIMIT 1
          )
      ) THEN 'carried'
    ELSE NULL
  END AS boardScope`;

// The link row plus the open sprint scheduling the item (at most one by the
// sprint_items partial unique).
const TASK_VIEW_FROM = `tasks t
  JOIN registered_projects rp ON rp.id = t.project_id
  LEFT JOIN backlog_items b ON b.id = t.backlog_item_id
  LEFT JOIN sprint_items si ON si.backlog_item_id = b.id AND si.removed_at IS NULL
  LEFT JOIN sprints s ON s.id = si.sprint_id`;

// Counts do not need the link joins.
const TASK_FROM = 'tasks t JOIN registered_projects rp ON rp.id = t.project_id';

interface TaskRow {
  id: number;
  projectId: number;
  project: string;
  phase: number;
  title: string;
  description: string | null;
  assignee: string | null;
  status: TaskRecord['status'];
  tagId: number | null;
  externalRef: string | null;
  backlogItemId: number | null;
  revision: number;
  implementationRef: string | null;
  implementationRefNorm: string;
  failedVerdicts: number;
  handoffNote: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  backlogNumber: number | null;
  backlogTitle: string | null;
  backlogSprintId: number | null;
  backlogSprintNumber: number | null;
  backlogSprintName: string | null;
  backlogSprintStatus: string | null;
  acceptanceCriteria: string | null;
  itemType: string | null;
  boardScope: 'active' | 'carried' | null;
}

function toRecord(row: TaskRow): TaskRecord {
  const backlogItem: TaskBacklogLink | null =
    row.backlogItemId === null
      ? null
      : {
          id: row.backlogItemId,
          number: row.backlogNumber!,
          title: row.backlogTitle!,
          sprint:
            row.backlogSprintId === null
              ? null
              : {
                  id: row.backlogSprintId,
                  number: row.backlogSprintNumber!,
                  name: row.backlogSprintName!,
                  status: row.backlogSprintStatus!,
                },
        };
  return {
    id: row.id,
    projectId: row.projectId,
    project: row.project,
    phase: row.phase,
    title: row.title,
    description: row.description,
    assignee: row.assignee,
    status: row.status,
    tagId: row.tagId,
    externalRef: row.externalRef,
    backlogItemId: row.backlogItemId,
    backlogItem,
    revision: row.revision,
    implementationRef: row.implementationRef,
    implementationRefNorm: row.implementationRefNorm,
    failedVerdicts: row.failedVerdicts,
    handoffNote: row.handoffNote,
    acceptanceCriteria: row.acceptanceCriteria,
    itemType: row.itemType,
    boardScope: row.boardScope,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const now = (): string => new Date().toISOString();

export class TaskRepository implements TaskStore {
  readonly #db: Database.Database;
  readonly #hasTaskAcceptance: boolean;
  readonly #insertStmt: Database.Statement;
  readonly #byIdStmt: Database.Statement;
  readonly #listStmt: Database.Statement;
  readonly #phaseCountsStmt: Database.Statement;
  readonly #statusCountsStmt: Database.Statement;
  readonly #projectCountStmt: Database.Statement;
  readonly #moveStmt: Database.Statement;
  readonly #claimStmt: Database.Statement;
  readonly #transferStmt: Database.Statement;
  readonly #backlogItemStmt: Database.Statement;
  readonly #linkedTasksStmt: Database.Statement;
  readonly #depsStmt: Database.Statement;
  readonly #insertDepStmt: Database.Statement;
  readonly #setGateStmt: Database.Statement;
  readonly #deleteDepStmt: Database.Statement;
  readonly #insertEventStmt: Database.Statement;
  readonly #eventsStmt: Database.Statement;
  readonly #creatorStmt: Database.Statement;
  readonly #dependentsStmt: Database.Statement;
  readonly #approvalAuditStmt: Database.Statement;
  readonly #deleteTaskDepsStmt: Database.Statement;
  readonly #deleteTaskEventsStmt: Database.Statement;
  readonly #deleteTaskStmt: Database.Statement;
  readonly #tagsStmt: Database.Statement;
  readonly #tagByIdStmt: Database.Statement;
  readonly #insertTagStmt: Database.Statement;
  readonly #renameTagStmt: Database.Statement;
  readonly #deleteTagStmt: Database.Statement;
  readonly #tagInUseStmt: Database.Statement;
  readonly #rolesStmt: Database.Statement;
  readonly #roleCapabilitiesStmt: Database.Statement;
  readonly #deleteRoleStmt: Database.Statement;
  readonly #insertRoleStmt: Database.Statement;
  readonly #upsertOverrideStmt: Database.Statement;

  constructor(db: Database.Database) {
    this.#db = db;
    this.#hasTaskAcceptance = (
      db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>
    ).some((row) => row.name === 'acceptance_criteria');
    const taskCols = TASK_COLS.replace(
      '__ACCEPTANCE__',
      this.#hasTaskAcceptance ? 't.acceptance_criteria' : 'b.acceptance_criteria',
    );
    this.#insertStmt = db.prepare(
      `INSERT INTO tasks
        (project_id, phase, title, description, assignee, status, tag_id, external_ref,
         backlog_item_id, implementation_ref, implementation_ref_norm, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'To do', ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.#byIdStmt = db.prepare(`SELECT ${taskCols} FROM ${TASK_VIEW_FROM} WHERE t.id = ?`);
    this.#listStmt = db.prepare(
      `SELECT ${taskCols} FROM ${TASK_VIEW_FROM}
       WHERE rp.name = ?
         AND (? IS NULL OR t.phase = ?)
         AND (? IS NULL OR t.status = ?)
         AND (? IS NULL OR t.assignee = ?)
         AND (? IS NULL OR t.tag_id = ?)
       ORDER BY t.created_at ASC, t.id ASC`,
    );
    this.#phaseCountsStmt = db.prepare(
      `SELECT rp.name AS project, t.phase, COUNT(*) AS n FROM ${TASK_FROM} GROUP BY rp.name, t.phase`,
    );
    this.#statusCountsStmt = db.prepare(
      `SELECT rp.name AS project, t.status, COUNT(*) AS n FROM ${TASK_FROM} GROUP BY rp.name, t.status`,
    );
    this.#projectCountStmt = db.prepare(
      `SELECT COUNT(*) AS n FROM ${TASK_FROM} WHERE rp.name = ?`,
    );
    this.#moveStmt = db.prepare(
      `UPDATE tasks SET status = ?, assignee = ?, phase = ?, handoff_note = ?, updated_at = ?
       WHERE id = ?`,
    );
    // OD-1: the conditional WHERE is the whole concurrency story - only the
    // first claimer sees assignee IS NULL. Ownership does not bump revision.
    this.#claimStmt = db.prepare(
      `UPDATE tasks SET assignee = ?, status = 'On-going',
         implementation_ref_norm = coalesce(implementation_ref, ''), updated_at = ?
       WHERE id = ? AND assignee IS NULL AND status <> 'Done'`,
    );
    // ACM handoff: the conditional WHERE is the stale-owner fence. The task
    // event and the handoff row are written in the same bus transaction.
    this.#transferStmt = db.prepare(
      `UPDATE tasks SET assignee = ?,
         implementation_ref_norm = coalesce(implementation_ref, ''), updated_at = ?
       WHERE id = ? AND assignee = ? AND status <> 'Done'`,
    );
    this.#backlogItemStmt = db.prepare(
      'SELECT id, project_id AS projectId FROM backlog_items WHERE id = ?',
    );
    this.#linkedTasksStmt = db.prepare(
      'SELECT id, title, status FROM tasks WHERE backlog_item_id = ? ORDER BY id ASC',
    );
    this.#depsStmt = db.prepare(
      `SELECT d.depends_on_task_id AS dependsOnTaskId, d.gate_status AS gateStatus, t.status AS parentStatus
       FROM task_dependencies d JOIN tasks t ON t.id = d.depends_on_task_id
       WHERE d.task_id = ? ORDER BY d.depends_on_task_id`,
    );
    this.#insertDepStmt = db.prepare(
      'INSERT INTO task_dependencies (task_id, depends_on_task_id, gate_status) VALUES (?, ?, ?)',
    );
    this.#setGateStmt = db.prepare(
      'UPDATE task_dependencies SET gate_status = ? WHERE task_id = ? AND depends_on_task_id = ?',
    );
    this.#deleteDepStmt = db.prepare(
      'DELETE FROM task_dependencies WHERE task_id = ? AND depends_on_task_id = ?',
    );
    this.#insertEventStmt = db.prepare(
      `INSERT INTO task_events (task_id, actor, actor_kind, kind, field, old_value, new_value, body, ts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.#eventsStmt = db.prepare(
      `SELECT id, task_id AS taskId, actor, actor_kind AS actorKind, kind, field,
              old_value AS oldValue, new_value AS newValue, body, ts
       FROM task_events WHERE task_id = ? ORDER BY id ASC`,
    );
    this.#creatorStmt = db.prepare(
      `SELECT actor FROM task_events WHERE task_id = ? AND kind = 'created'
       ORDER BY id ASC LIMIT 1`,
    );
    this.#dependentsStmt = db.prepare(
      `SELECT t.id, t.title FROM task_dependencies d JOIN tasks t ON t.id = d.task_id
       WHERE d.depends_on_task_id = ? ORDER BY t.id`,
    );
    this.#approvalAuditStmt = db.prepare(
      `SELECT (SELECT COUNT(*) FROM task_approvals WHERE task_id = ?)
            + (SELECT COUNT(*) FROM task_bypass_authorizations WHERE task_id = ?)
            + (SELECT COUNT(*) FROM task_verdicts WHERE task_id = ?) AS n`,
    );
    this.#deleteTaskDepsStmt = db.prepare(
      'DELETE FROM task_dependencies WHERE task_id = ? OR depends_on_task_id = ?',
    );
    this.#deleteTaskEventsStmt = db.prepare('DELETE FROM task_events WHERE task_id = ?');
    this.#deleteTaskStmt = db.prepare('DELETE FROM tasks WHERE id = ?');
    this.#tagsStmt = db.prepare('SELECT id, name FROM tags ORDER BY name');
    this.#tagByIdStmt = db.prepare('SELECT id, name FROM tags WHERE id = ?');
    this.#insertTagStmt = db.prepare('INSERT INTO tags (name) VALUES (?)');
    this.#renameTagStmt = db.prepare('UPDATE tags SET name = ? WHERE id = ?');
    this.#deleteTagStmt = db.prepare('DELETE FROM tags WHERE id = ?');
    this.#tagInUseStmt = db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE tag_id = ?');
    this.#rolesStmt = db.prepare('SELECT role, capability FROM role_permissions ORDER BY rowid');
    this.#roleCapabilitiesStmt = db.prepare(
      'SELECT capability FROM role_permissions WHERE role = ? ORDER BY rowid',
    );
    this.#deleteRoleStmt = db.prepare('DELETE FROM role_permissions WHERE role = ?');
    this.#insertRoleStmt = db.prepare(
      'INSERT INTO role_permissions (role, capability) VALUES (?, ?)',
    );
    this.#upsertOverrideStmt = db.prepare(
      `INSERT INTO role_seat_overrides (role, capability, granted, changed_by, changed_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (role, capability) DO UPDATE SET
         granted = excluded.granted,
         changed_by = excluded.changed_by,
         changed_at = excluded.changed_at`,
    );
  }

  insert(task: NewTask): TaskRecord {
    const ts = now();
    const r = this.#insertStmt.run(
      task.projectId,
      task.phase,
      task.title,
      task.description ?? null,
      task.assignee ?? null,
      task.tagId ?? null,
      task.externalRef ?? null,
      task.backlogItemId ?? null,
      task.implementationRef ?? null,
      task.implementationRef ?? '',
      task.createdBy ?? null,
      ts,
      ts,
    );
    return this.findById(Number(r.lastInsertRowid))!;
  }

  findById(id: number): TaskRecord | null {
    const row = this.#byIdStmt.get(id) as TaskRow | undefined;
    return row === undefined ? null : toRecord(row);
  }

  list(filter: TaskFilter): TaskRecord[] {
    return (
      this.#listStmt.all(
        filter.project,
        filter.phase ?? null,
        filter.phase ?? null,
        filter.status ?? null,
        filter.status ?? null,
        filter.assignee ?? null,
        filter.assignee ?? null,
        filter.tagId ?? null,
        filter.tagId ?? null,
      ) as TaskRow[]
    ).map(toRecord);
  }

  counts(): TaskCounts {
    // Null prototype: a project named __proto__ must become an ordinary key,
    // not touch Object.prototype.
    const out = Object.create(null) as TaskCounts;
    const project = (name: string) => {
      out[name] ??= {
        phases: Array.from({ length: 8 }, () => 0),
        statuses: Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<Status, number>,
      };
      return out[name];
    };
    for (const row of this.#phaseCountsStmt.all() as Array<{
      project: string;
      phase: number;
      n: number;
    }>) {
      project(row.project).phases[row.phase] = row.n;
    }
    for (const row of this.#statusCountsStmt.all() as Array<{
      project: string;
      status: Status;
      n: number;
    }>) {
      project(row.project).statuses[row.status] = row.n;
    }
    return out;
  }

  countByProject(project: string): number {
    return (this.#projectCountStmt.get(project) as { n: number }).n;
  }

  /** One UPDATE for the whole patch: the changed columns and the derived norm
   *  commit together, and revision + 1 only when a BUMP_FIELD actually changed
   *  (T18 enforces the pairing). */
  update(id: number, patch: TaskPatch): void {
    const current = this.findById(id);
    // Only the item's own work row (task id = item id) may mirror task text
    // back into the backlog item; a legacy second linked row never rewrites it.
    const linkedItemId =
      patch.backlogItemId !== undefined ? patch.backlogItemId : (current?.backlogItemId ?? null);
    const ownsItem = current !== null && linkedItemId !== null && current.id === linkedItemId;
    const bumpFields = BUMP_FIELDS.filter(
      (field) => field !== 'acceptance_criteria' || this.#hasTaskAcceptance,
    );
    const bumps =
      current !== null &&
      bumpFields.some((field) => {
        const key =
          field === 'implementation_ref'
            ? 'implementationRef'
            : field === 'acceptance_criteria'
              ? 'acceptanceCriteria'
              : field;
        const next = patch[key];
        return next !== undefined && next !== current[key];
      });
    const sets: string[] = [];
    const params: unknown[] = [];
    const timestamp = now();
    if (patch.title !== undefined) {
      sets.push('title = ?');
      params.push(patch.title);
      if (ownsItem) {
        this.#db
          .prepare('UPDATE backlog_items SET title = ?, updated_at = ? WHERE id = ?')
          .run(patch.title, timestamp, linkedItemId);
      }
    }
    if (patch.description !== undefined) {
      sets.push('description = ?');
      params.push(patch.description);
      if (ownsItem) {
        this.#db
          .prepare('UPDATE backlog_items SET description = ?, updated_at = ? WHERE id = ?')
          .run(patch.description, timestamp, linkedItemId);
      }
    }
    if (patch.acceptanceCriteria !== undefined) {
      if (this.#hasTaskAcceptance) {
        sets.push('acceptance_criteria = ?');
        params.push(patch.acceptanceCriteria);
      }
      if (ownsItem) {
        this.#db
          .prepare('UPDATE backlog_items SET acceptance_criteria = ?, updated_at = ? WHERE id = ?')
          .run(patch.acceptanceCriteria, timestamp, linkedItemId);
      }
    }
    if (patch.assignee !== undefined) {
      sets.push('assignee = ?');
      params.push(patch.assignee);
    }
    if (patch.tagId !== undefined) {
      sets.push('tag_id = ?');
      params.push(patch.tagId);
    }
    if (patch.phase !== undefined) {
      sets.push('phase = ?');
      params.push(patch.phase);
    }
    if (patch.backlogItemId !== undefined) {
      sets.push('backlog_item_id = ?');
      params.push(patch.backlogItemId);
    }
    if (patch.implementationRef !== undefined) {
      // Bind the derived norm explicitly: SQLite evaluates SET expressions
      // against the old row, so coalesce(implementation_ref,'') would read the
      // old value in the same statement.
      sets.push('implementation_ref = ?', 'implementation_ref_norm = ?');
      params.push(patch.implementationRef, patch.implementationRef ?? '');
    } else {
      sets.push("implementation_ref_norm = coalesce(implementation_ref, '')");
    }
    if (sets.length === 0) return;
    if (bumps) sets.push('revision = revision + 1');
    sets.push('updated_at = ?');
    params.push(timestamp, id);
    this.#db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  }

  move(
    id: number,
    status: Status,
    handoff: { assignee: string | null; phase: number; note: string | null },
  ): void {
    this.#moveStmt.run(status, handoff.assignee, handoff.phase, handoff.note, now(), id);
  }

  /** OD-1: atomic self-claim; false means someone else won or the task closed. */
  claim(id: number, assignee: string): boolean {
    return this.#claimStmt.run(assignee, now(), id).changes === 1;
  }

  /** ACM handoff: false means the owner changed first or the task closed. */
  transfer(id: number, fromAssignee: string, toAssignee: string): boolean {
    return this.#transferStmt.run(toAssignee, now(), id, fromAssignee).changes === 1;
  }

  dependenciesOf(taskId: number): DependencyRow[] {
    return this.#depsStmt.all(taskId) as DependencyRow[];
  }

  addDependency(taskId: number, dependsOnTaskId: number, gateStatus: Status): void {
    this.#insertDepStmt.run(taskId, dependsOnTaskId, gateStatus);
  }

  setGate(taskId: number, dependsOnTaskId: number, gateStatus: Status): void {
    this.#setGateStmt.run(gateStatus, taskId, dependsOnTaskId);
  }

  removeDependency(taskId: number, dependsOnTaskId: number): void {
    this.#deleteDepStmt.run(taskId, dependsOnTaskId);
  }

  insertEvent(event: NewTaskEvent): void {
    this.#insertEventStmt.run(
      event.taskId,
      event.actor,
      event.actorKind,
      event.kind,
      event.field ?? null,
      event.oldValue ?? null,
      event.newValue ?? null,
      event.body ?? null,
      now(),
    );
  }

  eventsOf(taskId: number): TaskEventRecord[] {
    return this.#eventsStmt.all(taskId) as TaskEventRecord[];
  }

  backlogItemOf(id: number): { id: number; projectId: number } | null {
    return (this.#backlogItemStmt.get(id) as { id: number; projectId: number } | undefined) ?? null;
  }

  linkedTasksOf(itemId: number): Array<{ id: number; title: string; status: Status }> {
    return this.#linkedTasksStmt.all(itemId) as Array<{ id: number; title: string; status: Status }>;
  }

  creatorOf(taskId: number): string | null {
    const row = this.#creatorStmt.get(taskId) as { actor: string } | undefined;
    return row?.actor ?? null;
  }

  dependentsOf(taskId: number): DependentTask[] {
    return this.#dependentsStmt.all(taskId) as DependentTask[];
  }

  approvalAuditCount(taskId: number): number {
    return (this.#approvalAuditStmt.get(taskId, taskId, taskId) as { n: number }).n;
  }

  deleteTask(taskId: number): void {
    this.#deleteTaskDepsStmt.run(taskId, taskId);
    this.#deleteTaskEventsStmt.run(taskId);
    this.#deleteTaskStmt.run(taskId);
  }

  tags(): Tag[] {
    return this.#tagsStmt.all() as Tag[];
  }

  insertTag(name: string): Tag {
    const r = this.#insertTagStmt.run(name);
    return this.#tagByIdStmt.get(Number(r.lastInsertRowid)) as Tag;
  }

  renameTag(id: number, name: string): void {
    this.#renameTagStmt.run(name, id);
  }

  deleteTag(id: number): void {
    this.#deleteTagStmt.run(id);
  }

  tagInUse(id: number): boolean {
    return (this.#tagInUseStmt.get(id) as { n: number }).n > 0;
  }

  roles(): Record<string, Capability[]> {
    // Null prototype: a registry role named toString must not resolve to an
    // inherited function.
    const out = Object.create(null) as Record<string, Capability[]>;
    for (const row of this.#rolesStmt.all() as Array<{ role: string; capability: string }>) {
      (out[row.role] ??= []).push(row.capability as Capability);
    }
    return out;
  }

  /** Replaces the role rows and records every changed pair as a seat override
   *  (granted=1 added, granted=0 removed) in the same transaction. */
  setRoleCapabilities(role: string, capabilities: readonly Capability[], changedBy = 'human'): void {
    const before = new Set(
      (this.#roleCapabilitiesStmt.all(role) as Array<{ capability: Capability }>).map(
        (row) => row.capability,
      ),
    );
    const after = new Set(capabilities);
    const ts = now();
    const write = (): void => {
      this.#deleteRoleStmt.run(role);
      for (const capability of capabilities) this.#insertRoleStmt.run(role, capability);
      for (const capability of after) {
        if (!before.has(capability)) this.#upsertOverrideStmt.run(role, capability, 1, changedBy, ts);
      }
      for (const capability of before) {
        if (!after.has(capability)) this.#upsertOverrideStmt.run(role, capability, 0, changedBy, ts);
      }
    };
    this.#db.transaction(write)();
  }
}
