// Tasks infrastructure - repository over the raw better-sqlite3 handle
// (modules/tasks/infrastructure), mirroring ChatMessageRepository. The
// synchronous writes can join EventBus.transaction(), so the service commits
// a task row, its events and its bus event atomically.
import type Database from 'better-sqlite3';
import type { Capability } from '../domain/capabilities.js';
import { STATUSES, type Status } from '../domain/statuses.js';
import type {
  DependencyRow,
  NewTask,
  NewTaskEvent,
  Tag,
  TaskEventRecord,
  TaskFilter,
  TaskRecord,
} from '../domain/task.js';
import type { DependentTask, TaskCounts, TaskPatch, TaskStore } from '../application/ports.js';

const TASK_COLS =
  't.id, t.project_id AS projectId, rp.name AS project, t.phase, t.title, t.description, t.assignee, t.status, t.tag_id AS tagId, t.external_ref AS externalRef, t.created_at AS createdAt, t.updated_at AS updatedAt';

const TASK_FROM = 'tasks t JOIN registered_projects rp ON rp.id = t.project_id';

const now = (): string => new Date().toISOString();

export class TaskRepository implements TaskStore {
  readonly #db: Database.Database;
  readonly #insertStmt: Database.Statement;
  readonly #byIdStmt: Database.Statement;
  readonly #listStmt: Database.Statement;
  readonly #phaseCountsStmt: Database.Statement;
  readonly #statusCountsStmt: Database.Statement;
  readonly #projectCountStmt: Database.Statement;
  readonly #setTitleStmt: Database.Statement;
  readonly #setDescriptionStmt: Database.Statement;
  readonly #setAssigneeStmt: Database.Statement;
  readonly #setTagStmt: Database.Statement;
  readonly #setPhaseStmt: Database.Statement;
  readonly #moveStmt: Database.Statement;
  readonly #depsStmt: Database.Statement;
  readonly #insertDepStmt: Database.Statement;
  readonly #setGateStmt: Database.Statement;
  readonly #deleteDepStmt: Database.Statement;
  readonly #insertEventStmt: Database.Statement;
  readonly #eventsStmt: Database.Statement;
  readonly #creatorStmt: Database.Statement;
  readonly #dependentsStmt: Database.Statement;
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
  readonly #deleteRoleStmt: Database.Statement;
  readonly #insertRoleStmt: Database.Statement;

  constructor(db: Database.Database) {
    this.#db = db;
    this.#insertStmt = db.prepare(
      `INSERT INTO tasks (project_id, phase, title, description, assignee, status, tag_id, external_ref, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'To do', ?, ?, ?, ?)`,
    );
    this.#byIdStmt = db.prepare(`SELECT ${TASK_COLS} FROM ${TASK_FROM} WHERE t.id = ?`);
    this.#listStmt = db.prepare(
      `SELECT ${TASK_COLS} FROM ${TASK_FROM}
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
    this.#setTitleStmt = db.prepare('UPDATE tasks SET title = ?, updated_at = ? WHERE id = ?');
    this.#setDescriptionStmt = db.prepare(
      'UPDATE tasks SET description = ?, updated_at = ? WHERE id = ?',
    );
    this.#setAssigneeStmt = db.prepare('UPDATE tasks SET assignee = ?, updated_at = ? WHERE id = ?');
    this.#setTagStmt = db.prepare('UPDATE tasks SET tag_id = ?, updated_at = ? WHERE id = ?');
    this.#setPhaseStmt = db.prepare('UPDATE tasks SET phase = ?, updated_at = ? WHERE id = ?');
    this.#moveStmt = db.prepare('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?');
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
    this.#deleteRoleStmt = db.prepare('DELETE FROM role_permissions WHERE role = ?');
    this.#insertRoleStmt = db.prepare(
      'INSERT INTO role_permissions (role, capability) VALUES (?, ?)',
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
      ts,
      ts,
    );
    return this.findById(Number(r.lastInsertRowid))!;
  }

  findById(id: number): TaskRecord | null {
    const row = this.#byIdStmt.get(id) as TaskRecord | undefined;
    return row ?? null;
  }

  list(filter: TaskFilter): TaskRecord[] {
    return this.#listStmt.all(
      filter.project,
      filter.phase ?? null,
      filter.phase ?? null,
      filter.status ?? null,
      filter.status ?? null,
      filter.assignee ?? null,
      filter.assignee ?? null,
      filter.tagId ?? null,
      filter.tagId ?? null,
    ) as TaskRecord[];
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

  update(id: number, patch: TaskPatch): void {
    const ts = now();
    if (patch.title !== undefined) this.#setTitleStmt.run(patch.title, ts, id);
    if (patch.description !== undefined) this.#setDescriptionStmt.run(patch.description, ts, id);
    if (patch.assignee !== undefined) this.#setAssigneeStmt.run(patch.assignee, ts, id);
    if (patch.tagId !== undefined) this.#setTagStmt.run(patch.tagId, ts, id);
    if (patch.phase !== undefined) this.#setPhaseStmt.run(patch.phase, ts, id);
  }

  move(id: number, status: Status): void {
    this.#moveStmt.run(status, now(), id);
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

  creatorOf(taskId: number): string | null {
    const row = this.#creatorStmt.get(taskId) as { actor: string } | undefined;
    return row?.actor ?? null;
  }

  dependentsOf(taskId: number): DependentTask[] {
    return this.#dependentsStmt.all(taskId) as DependentTask[];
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

  setRoleCapabilities(role: string, capabilities: readonly Capability[]): void {
    const write = (): void => {
      this.#deleteRoleStmt.run(role);
      for (const capability of capabilities) this.#insertRoleStmt.run(role, capability);
    };
    this.#db.transaction(write)();
  }
}
