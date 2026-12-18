// Planning infrastructure - backlog repository over the raw better-sqlite3
// handle, mirroring the tasks repository's prepared-statement style. Every
// number/position allocation runs inside the service's immediate transaction.
import type Database from 'better-sqlite3';
import { AppError } from '../../../shared/errors/index.js';
import type { Capability } from '../../tasks/domain/capabilities.js';
import type {
  BacklogCreatedFilter,
  BacklogFilter,
  BacklogItemRecord,
  LinkedSprintContext,
} from '../domain/backlog.js';
import type {
  BacklogPatch,
  BacklogStore,
  CompletionOverride,
  NewBacklogItem,
} from '../application/ports.js';

const ITEM_COLS = `b.id, b.project_id AS projectId, rp.name AS project, b.number, b.position,
  b.title, b.description, b.acceptance_criteria AS acceptanceCriteria, b.type, b.estimate,
  b.status, b.done_override_actor AS doneOverrideActor,
  b.done_override_reason AS doneOverrideReason, b.done_override_at AS doneOverrideAt,
  b.created_by AS createdBy, b.created_at AS createdAt, b.updated_at AS updatedAt,
  b.dropped_at AS droppedAt, b.dropped_reason AS droppedReason,
  (SELECT COUNT(*) FROM tasks t WHERE t.backlog_item_id = b.id) AS linkedTaskCount,
  (SELECT COUNT(*) FROM tasks t WHERE t.backlog_item_id = b.id AND t.status = 'Done') AS linkedTaskDoneCount,
  (SELECT COUNT(*) FROM task_verdicts v WHERE v.task_id = b.id AND v.decision = 'fail')
    AS failedVerdictCount,
  s.id AS sprintId, s.number AS sprintNumber, s.name AS sprintName, s.status AS sprintStatus`;

// The open sprint membership at most one per item (partial unique), so the
// joins cannot duplicate a backlog row.
const ITEM_FROM = `backlog_items b
  JOIN registered_projects rp ON rp.id = b.project_id
  LEFT JOIN sprint_items si ON si.backlog_item_id = b.id AND si.removed_at IS NULL
  LEFT JOIN sprints s ON s.id = si.sprint_id`;

interface BacklogRow extends Omit<BacklogItemRecord, 'sprint'> {
  sprintId: number | null;
  sprintNumber: number | null;
  sprintName: string | null;
  sprintStatus: string | null;
}

function toRecord(row: BacklogRow): BacklogItemRecord {
  const sprint: LinkedSprintContext | null =
    row.sprintId === null
      ? null
      : {
          id: row.sprintId,
          number: row.sprintNumber!,
          name: row.sprintName!,
          status: row.sprintStatus!,
        };
  const { sprintId, sprintNumber, sprintName, sprintStatus, ...record } = row;
  void sprintId;
  void sprintNumber;
  void sprintName;
  void sprintStatus;
  return { ...record, sprint };
}

const now = (): string => new Date().toISOString();

export class BacklogRepository implements BacklogStore {
  readonly #db: Database.Database;
  readonly #hasTaskAcceptance: boolean;
  readonly #ownTaskArtifactStmt: Database.Statement | null;
  readonly #hasTaskHandoff: boolean;
  readonly #insertCounterStmt: Database.Statement;
  readonly #nextNumberStmt: Database.Statement;
  readonly #maxPositionStmt: Database.Statement;
  readonly #maxItemIdStmt: Database.Statement;
  readonly #backlogSeqStmt: Database.Statement;
  readonly #taskIdExistsStmt: Database.Statement;
  readonly #insertStmt: Database.Statement;
  readonly #insertWorkTaskStmt: Database.Statement;
  readonly #insertWorkEventStmt: Database.Statement;
  readonly #byIdStmt: Database.Statement;
  readonly #listStmt: Database.Statement;
  readonly #listNewestStmt: Database.Statement;
  readonly #listOldestStmt: Database.Statement;
  readonly #setTitleStmt: Database.Statement;
  readonly #setDescriptionStmt: Database.Statement;
  readonly #setAcceptanceStmt: Database.Statement;
  readonly #setTypeStmt: Database.Statement;
  readonly #setEstimateStmt: Database.Statement;
  readonly #movePositionStmt: Database.Statement;
  readonly #maxPositionOnlyStmt: Database.Statement;
  readonly #shiftPositionsStmt: Database.Statement;
  readonly #setReadyStmt: Database.Statement;
  readonly #setDroppedStmt: Database.Statement;
  readonly #setDoneStmt: Database.Statement;
  readonly #setDoneOverrideStmt: Database.Statement;
  readonly #setOpenStmt: Database.Statement;
  readonly #rolesStmt: Database.Statement;
  readonly #membershipsStmt: Database.Statement;
  readonly #countStmt: Database.Statement;

  constructor(db: Database.Database) {
    this.#db = db;
    const taskCols = (db.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>).map(
      (row) => row.name,
    );
    this.#hasTaskAcceptance = taskCols.includes('acceptance_criteria');
    this.#ownTaskArtifactStmt = this.#hasTaskAcceptance
      ? db.prepare(
          `SELECT title, description, acceptance_criteria AS acceptanceCriteria FROM tasks WHERE id = ?`,
        )
      : null;
    this.#hasTaskHandoff = taskCols.includes('handoff_note');
    this.#insertCounterStmt = db.prepare(
      'INSERT OR IGNORE INTO project_counters (project_id, next_item_number, next_sprint_number) VALUES (?, 1, 1)',
    );
    this.#nextNumberStmt = db.prepare(
      'UPDATE project_counters SET next_item_number = next_item_number + 1 WHERE project_id = ? RETURNING next_item_number - 1 AS n',
    );
    this.#maxPositionStmt = db.prepare(
      'SELECT MAX(position) AS p FROM backlog_items WHERE project_id = ?',
    );
    this.#maxItemIdStmt = db.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM backlog_items');
    this.#backlogSeqStmt = db.prepare(
      "SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'backlog_items'), 0) AS n",
    );
    this.#taskIdExistsStmt = db.prepare('SELECT 1 AS present FROM tasks WHERE id = ?');
    this.#insertStmt = db.prepare(
      `INSERT INTO backlog_items
        (id, project_id, number, position, title, description, acceptance_criteria, type, estimate,
         status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`,
    );
    const workTaskCols = [
      'id',
      'project_id',
      'phase',
      'title',
      'description',
      'assignee',
      'status',
      'backlog_item_id',
      'revision',
      'implementation_ref',
      'implementation_ref_norm',
      'created_by',
      'created_at',
      'updated_at',
      ...(this.#hasTaskAcceptance ? ['acceptance_criteria'] : []),
      ...(this.#hasTaskHandoff ? ['handoff_note'] : []),
    ];
    this.#insertWorkTaskStmt = db.prepare(
      `INSERT INTO tasks (${workTaskCols.join(', ')})
       VALUES (${workTaskCols.map(() => '?').join(', ')})`,
    );
    this.#insertWorkEventStmt = db.prepare(
      `INSERT INTO task_events (task_id, actor, actor_kind, kind, ts)
       VALUES (?, ?, ?, 'created', ?)`,
    );
    this.#byIdStmt = db.prepare(`SELECT ${ITEM_COLS} FROM ${ITEM_FROM} WHERE b.id = ?`);
    this.#listStmt = db.prepare(
      `SELECT ${ITEM_COLS} FROM ${ITEM_FROM}
       WHERE rp.name = ?
         AND (? IS NULL OR b.status = ? OR (? = 'active' AND b.status IN ('open', 'ready')))
         AND (? IS NULL OR b.type = ?)
         AND (? IS NULL OR b.position > ?)
       ORDER BY b.position ASC, b.id ASC
       LIMIT ?`,
    );
    // Created-at keyset paging: the cursor is the (created_at, id) PAIR in the
    // sort direction, so rows sharing a timestamp page deterministically.
    this.#listNewestStmt = db.prepare(
      `SELECT ${ITEM_COLS} FROM ${ITEM_FROM}
       WHERE rp.name = ?
         AND (? IS NULL OR b.status = ? OR (? = 'active' AND b.status IN ('open', 'ready')))
         AND (? IS NULL OR b.type = ?)
         AND (? IS NULL OR b.created_at < ? OR (b.created_at = ? AND b.id < ?))
       ORDER BY b.created_at DESC, b.id DESC
       LIMIT ?`,
    );
    this.#listOldestStmt = db.prepare(
      `SELECT ${ITEM_COLS} FROM ${ITEM_FROM}
       WHERE rp.name = ?
         AND (? IS NULL OR b.status = ? OR (? = 'active' AND b.status IN ('open', 'ready')))
         AND (? IS NULL OR b.type = ?)
         AND (? IS NULL OR b.created_at > ? OR (b.created_at = ? AND b.id > ?))
       ORDER BY b.created_at ASC, b.id ASC
       LIMIT ?`,
    );
    this.#setTitleStmt = db.prepare('UPDATE backlog_items SET title = ?, updated_at = ? WHERE id = ?');
    this.#setDescriptionStmt = db.prepare(
      'UPDATE backlog_items SET description = ?, updated_at = ? WHERE id = ?',
    );
    this.#setAcceptanceStmt = db.prepare(
      'UPDATE backlog_items SET acceptance_criteria = ?, updated_at = ? WHERE id = ?',
    );
    this.#setTypeStmt = db.prepare('UPDATE backlog_items SET type = ?, updated_at = ? WHERE id = ?');
    this.#setEstimateStmt = db.prepare('UPDATE backlog_items SET estimate = ?, updated_at = ? WHERE id = ?');
    this.#movePositionStmt = db.prepare('UPDATE backlog_items SET position = ?, updated_at = ? WHERE id = ?');
    this.#maxPositionOnlyStmt = db.prepare(
      'SELECT MAX(position) AS p FROM backlog_items WHERE project_id = ?',
    );
    this.#shiftPositionsStmt = db.prepare(
      'UPDATE backlog_items SET position = position + ? WHERE project_id = ?',
    );
    this.#setReadyStmt = db.prepare(
      "UPDATE backlog_items SET status = 'ready', updated_at = ? WHERE id = ?",
    );
    this.#setDroppedStmt = db.prepare(
      "UPDATE backlog_items SET status = 'dropped', dropped_at = ?, dropped_reason = ?, updated_at = ? WHERE id = ?",
    );
    this.#setDoneStmt = db.prepare(
      "UPDATE backlog_items SET status = 'done', updated_at = ? WHERE id = ?",
    );
    this.#setDoneOverrideStmt = db.prepare(
      `UPDATE backlog_items SET status = 'done', done_override_actor = ?, done_override_reason = ?,
         done_override_at = ?, updated_at = ? WHERE id = ?`,
    );
    this.#setOpenStmt = db.prepare(
      `UPDATE backlog_items SET status = 'open', done_override_actor = NULL,
         done_override_reason = NULL, done_override_at = NULL, dropped_at = NULL, dropped_reason = NULL,
         updated_at = ? WHERE id = ?`,
    );
    this.#rolesStmt = db.prepare('SELECT role, capability FROM role_permissions ORDER BY rowid');
    this.#membershipsStmt = db.prepare(
      'SELECT id, removed_at AS removedAt FROM sprint_items WHERE backlog_item_id = ?',
    );
    this.#countStmt = db.prepare(
      `SELECT COUNT(*) AS n FROM backlog_items b JOIN registered_projects rp ON rp.id = b.project_id
       WHERE rp.name = ?`,
    );
  }

  transaction<T>(fn: () => T): T {
    return this.#db.transaction(fn).immediate();
  }

  findById(id: number): BacklogItemRecord | null {
    const row = this.#byIdStmt.get(id) as BacklogRow | undefined;
    return row === undefined ? null : toRecord(row);
  }

  list(filter: BacklogFilter): BacklogItemRecord[] {
    return (
      this.#listStmt.all(
        filter.project,
        filter.status ?? null,
        filter.status ?? null,
        filter.status ?? null,
        filter.type ?? null,
        filter.type ?? null,
        filter.afterPosition ?? null,
        filter.afterPosition ?? null,
        filter.limit,
      ) as BacklogRow[]
    ).map(toRecord);
  }

  /** Created-at keyset page; the cursor is the (created_at, id) pair. */
  listByCreated(filter: BacklogCreatedFilter): BacklogItemRecord[] {
    const statement = filter.order === 'newest' ? this.#listNewestStmt : this.#listOldestStmt;
    return (
      statement.all(
        filter.project,
        filter.status ?? null,
        filter.status ?? null,
        filter.status ?? null,
        filter.type ?? null,
        filter.type ?? null,
        filter.afterCreatedAt ?? null,
        filter.afterCreatedAt ?? null,
        filter.afterCreatedAt ?? null,
        filter.afterId ?? null,
        filter.limit,
      ) as BacklogRow[]
    ).map(toRecord);
  }

  create(input: NewBacklogItem): BacklogItemRecord {
    this.#insertCounterStmt.run(input.projectId);
    const number = (this.#nextNumberStmt.get(input.projectId) as { n: number }).n;
    const max = (this.#maxPositionStmt.get(input.projectId) as { p: number | null }).p ?? 0;
    // One identity: the item id is also its work-row id. Skip any id already
    // held by a task (for example a legacy standalone task) instead of
    // colliding with it.
    const maxItemId = (this.#maxItemIdStmt.get() as { n: number }).n;
    const backlogSeq = (this.#backlogSeqStmt.get() as { n: number }).n;
    let id = Math.max(maxItemId, backlogSeq) + 1;
    while (this.#taskIdExistsStmt.get(id) !== undefined) id += 1;
    const ts = now();
    this.#insertStmt.run(
      id,
      input.projectId,
      number,
      max + 1,
      input.title,
      input.description,
      input.acceptanceCriteria,
      input.type,
      input.estimate,
      input.createdBy,
      ts,
      ts,
    );
    const workTaskParams: unknown[] = [
      id,
      input.projectId,
      0,
      input.title,
      input.description,
      null,
      'To do',
      id,
      1,
      null,
      '',
      input.createdBy,
      ts,
      ts,
    ];
    if (this.#hasTaskAcceptance) workTaskParams.push(input.acceptanceCriteria);
    if (this.#hasTaskHandoff) workTaskParams.push(null);
    this.#insertWorkTaskStmt.run(...workTaskParams);
    const kind =
      input.createdByKind ??
      (input.createdBy === 'human' ? 'human' : input.createdBy === 'boss' ? 'boss' : 'agent');
    this.#insertWorkEventStmt.run(id, input.createdBy, kind, ts);
    return this.findById(id)!;
  }

  update(id: number, patch: BacklogPatch): void {
    const ts = now();
    const current = this.findById(id);
    if (patch.title !== undefined) this.#setTitleStmt.run(patch.title, ts, id);
    if (patch.description !== undefined) this.#setDescriptionStmt.run(patch.description, ts, id);
    if (patch.acceptanceCriteria !== undefined) {
      this.#setAcceptanceStmt.run(patch.acceptanceCriteria, ts, id);
    }
    if (patch.type !== undefined) this.#setTypeStmt.run(patch.type, ts, id);
    if (patch.estimate !== undefined) this.#setEstimateStmt.run(patch.estimate, ts, id);
    // After the one-shot merge the backlog item and its canonical task row are
    // one object: mirror only into the own work row (task id = item id), and
    // bump its revision only when that row's artifact values actually change.
    if (this.#ownTaskArtifactStmt !== null && current !== null) {
      const task = this.#ownTaskArtifactStmt.get(id) as
        | { title: string; description: string | null; acceptanceCriteria: string | null }
        | undefined;
      if (task !== undefined) {
        const sets: string[] = [];
        const params: unknown[] = [];
        if (patch.title !== undefined && patch.title !== task.title) {
          sets.push('title = ?');
          params.push(patch.title);
        }
        if (patch.description !== undefined && patch.description !== task.description) {
          sets.push('description = ?');
          params.push(patch.description);
        }
        if (
          patch.acceptanceCriteria !== undefined &&
          patch.acceptanceCriteria !== task.acceptanceCriteria
        ) {
          sets.push('acceptance_criteria = ?');
          params.push(patch.acceptanceCriteria);
        }
        if (sets.length > 0) {
          sets.push('revision = revision + 1', 'updated_at = ?');
          params.push(ts, id);
          try {
            this.#db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...params);
          } catch (err) {
            const message = err instanceof Error ? err.message : '';
            if (message.includes('revision guard')) {
              throw new AppError(
                409,
                'revision_conflict',
                'the work row revision could not be bumped for this backlog change',
              );
            }
            throw err;
          }
        }
      }
    }
  }

  applyPositions(projectId: number, ids: readonly number[]): void {
    const max = (this.#maxPositionOnlyStmt.get(projectId) as { p: number | null }).p ?? 0;
    const offset = max + 1;
    this.#shiftPositionsStmt.run(offset, projectId);
    const ts = now();
    ids.forEach((id, index) => this.#movePositionStmt.run(index + 1, ts, id));
  }

  setReady(id: number): void {
    this.#setReadyStmt.run(now(), id);
  }

  setDropped(id: number, reason: string | null): void {
    const ts = now();
    this.#setDroppedStmt.run(ts, reason, ts, id);
  }

  setDone(id: number, override: CompletionOverride | null): void {
    const ts = now();
    if (override === null) {
      this.#setDoneStmt.run(ts, id);
    } else {
      this.#setDoneOverrideStmt.run(override.actor, override.reason, ts, ts, id);
    }
  }

  setOpen(id: number): void {
    this.#setOpenStmt.run(now(), id);
  }

  /** Every sprint membership for the item; the lifecycle gate refuses a drop or
   *  reopen while one is still open (removedAt null). */
  membershipsOf(itemId: number): Array<{ removedAt: string | null }> {
    return this.#membershipsStmt.all(itemId) as Array<{ removedAt: string | null }>;
  }

  /** Planning items a project holds; a non-zero count blocks project removal. */
  countByProject(project: string): number {
    return (this.#countStmt.get(project) as { n: number }).n;
  }

  roles(): Record<string, readonly Capability[]> {
    const out = Object.create(null) as Record<string, Capability[]>;
    for (const row of this.#rolesStmt.all() as Array<{ role: string; capability: string }>) {
      (out[row.role] ??= []).push(row.capability as Capability);
    }
    return out;
  }
}
