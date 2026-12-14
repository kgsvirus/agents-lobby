// Planning infrastructure - sprint repository over the raw better-sqlite3
// handle, mirroring the backlog repository's prepared-statement style. Number
// allocation and every lifecycle write run inside the service's immediate
// transaction; the store only moves rows.
import type Database from 'better-sqlite3';
import type { Capability } from '../../tasks/domain/capabilities.js';
import type {
  Outcome,
  RemovalReason,
  SprintDetail,
  SprintItemRecord,
  SprintListFilter,
  SprintRecord,
  SprintSummary,
} from '../domain/sprint.js';
import type {
  NewSprint,
  OpenSprintItem,
  SprintPatch,
  SprintStore,
} from '../application/ports.js';

const SPRINT_COLS = `s.id, s.project_id AS projectId, rp.name AS project, s.number, s.name,
  s.goal, s.start_date AS startDate, s.end_date AS endDate, s.status,
  s.started_at AS startedAt, s.ended_at AS endedAt,
  s.carryover_to_sprint_id AS carryoverToSprintId,
  s.created_by AS createdBy, s.created_at AS createdAt, s.updated_at AS updatedAt`;

const SPRINT_FROM = 'sprints s JOIN registered_projects rp ON rp.id = s.project_id';

const SUMMARY_COLS = `${SPRINT_COLS},
  (SELECT COUNT(*) FROM sprint_items si WHERE si.sprint_id = s.id) AS itemCount,
  (SELECT COUNT(*) FROM sprint_items si WHERE si.sprint_id = s.id AND si.outcome = 'completed') AS completed,
  (SELECT COUNT(*) FROM sprint_items si WHERE si.sprint_id = s.id AND si.outcome = 'carried') AS carried,
  (SELECT COUNT(*) FROM sprint_items si WHERE si.sprint_id = s.id AND si.outcome = 'dropped') AS dropped`;

// Filters wrap the summary row so outcome predicates can read the carried /
// dropped tally aliases. An absent search is '' and instr(..., '') is 1, so it
// matches every row without a separate branch.
const FILTERED_BASE = `FROM (
  SELECT ${SUMMARY_COLS} FROM ${SPRINT_FROM} WHERE rp.name = ?
) f
WHERE (? IS NULL OR f.status = ?)
  AND (? IS NULL OR CASE ? WHEN 'clean' THEN f.carried = 0 WHEN 'carried' THEN f.carried > 0
       WHEN 'dropped' THEN f.dropped > 0 ELSE 0 END)
  AND (instr(lower(f.name), lower(?)) > 0 OR instr(lower(COALESCE(f.goal, '')), lower(?)) > 0)`;

const ITEM_COLS = `si.id, si.sprint_id AS sprintId, si.backlog_item_id AS backlogItemId,
  b.number, b.title, b.status, si.outcome, si.added_at AS addedAt, si.added_by AS addedBy,
  si.removed_at AS removedAt, si.removed_by AS removedBy,
  si.removed_reason AS removedReason, si.outcome_at AS outcomeAt,
  (SELECT COUNT(*) FROM tasks t WHERE t.backlog_item_id = b.id) AS linkedTaskCount,
  (SELECT COUNT(*) FROM tasks t WHERE t.backlog_item_id = b.id AND t.status = 'Done') AS linkedTaskDoneCount`;

type SummaryRow = SprintRecord & {
  itemCount: number;
  completed: number;
  carried: number;
  dropped: number;
};

const now = (): string => new Date().toISOString();

function toSummary(row: SummaryRow): SprintSummary {
  const { completed, carried, dropped, ...sprint } = row;
  return {
    ...sprint,
    outcomes: { completed, carried, dropped },
  };
}

export class SprintRepository implements SprintStore {
  readonly #db: Database.Database;
  readonly #insertCounterStmt: Database.Statement;
  readonly #nextNumberStmt: Database.Statement;
  readonly #insertStmt: Database.Statement;
  readonly #byIdStmt: Database.Statement;
  readonly #listStmt: Database.Statement;
  readonly #listLimitedStmt: Database.Statement;
  readonly #listNewestStmt: Database.Statement;
  readonly #listOldestStmt: Database.Statement;
  readonly #filteredListStmt: Database.Statement;
  readonly #filteredLimitedStmt: Database.Statement;
  readonly #filteredNewestStmt: Database.Statement;
  readonly #filteredOldestStmt: Database.Statement;
  readonly #summaryByIdStmt: Database.Statement;
  readonly #itemsStmt: Database.Statement;
  readonly #setNameStmt: Database.Statement;
  readonly #setGoalStmt: Database.Statement;
  readonly #setDatesStmt: Database.Statement;
  readonly #setStartDateStmt: Database.Statement;
  readonly #setEndDateStmt: Database.Statement;
  readonly #countActiveStmt: Database.Statement;
  readonly #setStartedStmt: Database.Statement;
  readonly #setCompletedStmt: Database.Statement;
  readonly #setCancelledStmt: Database.Statement;
  readonly #openItemsStmt: Database.Statement;
  readonly #closeMembershipStmt: Database.Statement;
  readonly #insertItemStmt: Database.Statement;
  readonly #openMembershipStmt: Database.Statement;
  readonly #openMembershipForItemStmt: Database.Statement;
  readonly #rolesStmt: Database.Statement;
  readonly #countStmt: Database.Statement;

  constructor(db: Database.Database) {
    this.#db = db;
    this.#insertCounterStmt = db.prepare(
      'INSERT OR IGNORE INTO project_counters (project_id, next_item_number, next_sprint_number) VALUES (?, 1, 1)',
    );
    this.#nextNumberStmt = db.prepare(
      'UPDATE project_counters SET next_sprint_number = next_sprint_number + 1 WHERE project_id = ? RETURNING next_sprint_number - 1 AS n',
    );
    this.#insertStmt = db.prepare(
      `INSERT INTO sprints
        (project_id, number, name, goal, start_date, end_date, status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'planned', ?, ?, ?)`,
    );
    this.#byIdStmt = db.prepare(`SELECT ${SPRINT_COLS} FROM ${SPRINT_FROM} WHERE s.id = ?`);
    this.#listStmt = db.prepare(
      `SELECT ${SUMMARY_COLS} FROM ${SPRINT_FROM} WHERE rp.name = ? ORDER BY s.number ASC, s.id ASC`,
    );
    // limit without sort bounds today's number ASC order.
    this.#listLimitedStmt = db.prepare(
      `SELECT ${SUMMARY_COLS} FROM ${SPRINT_FROM} WHERE rp.name = ? ORDER BY s.number ASC, s.id ASC LIMIT ?`,
    );
    // Created-at keyset paging: the cursor is the (created_at, id) PAIR in the
    // sort direction, so sprints sharing a timestamp page deterministically.
    this.#listNewestStmt = db.prepare(
      `SELECT ${SUMMARY_COLS} FROM ${SPRINT_FROM} WHERE rp.name = ?
         AND (? IS NULL OR s.created_at < ? OR (s.created_at = ? AND s.id < ?))
       ORDER BY s.created_at DESC, s.id DESC
       LIMIT ?`,
    );
    this.#listOldestStmt = db.prepare(
      `SELECT ${SUMMARY_COLS} FROM ${SPRINT_FROM} WHERE rp.name = ?
         AND (? IS NULL OR s.created_at > ? OR (s.created_at = ? AND s.id > ?))
       ORDER BY s.created_at ASC, s.id ASC
       LIMIT ?`,
    );
    this.#filteredListStmt = db.prepare(
      `SELECT f.* ${FILTERED_BASE} ORDER BY f.number ASC, f.id ASC`,
    );
    this.#filteredLimitedStmt = db.prepare(
      `SELECT f.* ${FILTERED_BASE} ORDER BY f.number ASC, f.id ASC LIMIT ?`,
    );
    this.#filteredNewestStmt = db.prepare(
      `SELECT f.* ${FILTERED_BASE}
         AND (? IS NULL OR f.createdAt < ? OR (f.createdAt = ? AND f.id < ?))
       ORDER BY f.createdAt DESC, f.id DESC
       LIMIT ?`,
    );
    this.#filteredOldestStmt = db.prepare(
      `SELECT f.* ${FILTERED_BASE}
         AND (? IS NULL OR f.createdAt > ? OR (f.createdAt = ? AND f.id > ?))
       ORDER BY f.createdAt ASC, f.id ASC
       LIMIT ?`,
    );
    this.#summaryByIdStmt = db.prepare(
      `SELECT ${SUMMARY_COLS} FROM ${SPRINT_FROM} WHERE s.id = ?`,
    );
    this.#itemsStmt = db.prepare(
      `SELECT ${ITEM_COLS}
       FROM sprint_items si JOIN backlog_items b ON b.id = si.backlog_item_id
       WHERE si.sprint_id = ? ORDER BY si.id ASC`,
    );
    this.#setNameStmt = db.prepare('UPDATE sprints SET name = ?, updated_at = ? WHERE id = ?');
    this.#setGoalStmt = db.prepare('UPDATE sprints SET goal = ?, updated_at = ? WHERE id = ?');
    this.#setDatesStmt = db.prepare(
      'UPDATE sprints SET start_date = ?, end_date = ?, updated_at = ? WHERE id = ?',
    );
    this.#setStartDateStmt = db.prepare(
      'UPDATE sprints SET start_date = ?, updated_at = ? WHERE id = ?',
    );
    this.#setEndDateStmt = db.prepare('UPDATE sprints SET end_date = ?, updated_at = ? WHERE id = ?');
    this.#countActiveStmt = db.prepare(
      "SELECT COUNT(*) AS n FROM sprints WHERE project_id = ? AND status = 'active'",
    );
    this.#setStartedStmt = db.prepare(
      "UPDATE sprints SET status = 'active', started_at = ?, updated_at = ? WHERE id = ?",
    );
    this.#setCompletedStmt = db.prepare(
      "UPDATE sprints SET status = 'completed', ended_at = ?, carryover_to_sprint_id = ?, updated_at = ? WHERE id = ?",
    );
    this.#setCancelledStmt = db.prepare(
      "UPDATE sprints SET status = 'cancelled', ended_at = ?, updated_at = ? WHERE id = ?",
    );
    this.#openItemsStmt = db.prepare(
      `SELECT si.id AS membershipId, si.backlog_item_id AS backlogItemId, b.status AS itemStatus,
              b.number AS itemNumber,
              (SELECT COUNT(*) FROM tasks t WHERE t.backlog_item_id = b.id) AS linkedTaskCount,
              (SELECT COUNT(*) FROM tasks t WHERE t.backlog_item_id = b.id AND t.status = 'Done') AS linkedTaskDoneCount
       FROM sprint_items si JOIN backlog_items b ON b.id = si.backlog_item_id
       WHERE si.sprint_id = ? AND si.removed_at IS NULL ORDER BY si.id ASC`,
    );
    this.#closeMembershipStmt = db.prepare(
      `UPDATE sprint_items
       SET removed_at = ?, removed_by = ?, removed_reason = ?, outcome = ?, outcome_at = ?
       WHERE id = ? AND removed_at IS NULL`,
    );
    this.#insertItemStmt = db.prepare(
      'INSERT INTO sprint_items (sprint_id, backlog_item_id, added_at, added_by) VALUES (?, ?, ?, ?)',
    );
    this.#openMembershipStmt = db.prepare(
      'SELECT id FROM sprint_items WHERE sprint_id = ? AND backlog_item_id = ? AND removed_at IS NULL',
    );
    this.#openMembershipForItemStmt = db.prepare(
      'SELECT id, sprint_id AS sprintId FROM sprint_items WHERE backlog_item_id = ? AND removed_at IS NULL',
    );
    this.#rolesStmt = db.prepare('SELECT role, capability FROM role_permissions ORDER BY rowid');
    this.#countStmt = db.prepare(
      'SELECT COUNT(*) AS n FROM sprints s JOIN registered_projects rp ON rp.id = s.project_id WHERE rp.name = ?',
    );
  }

  transaction<T>(fn: () => T): T {
    return this.#db.transaction(fn).immediate();
  }

  list(filter: SprintListFilter): SprintSummary[] {
    const filtered =
      filter.status !== undefined || filter.outcome !== undefined || filter.search !== undefined;
    if (!filtered) {
      // Absent sort keeps today's number ASC list, on the untouched statement.
      if (filter.sort === undefined) {
        if (filter.limit === undefined) {
          return (this.#listStmt.all(filter.project) as SummaryRow[]).map(toSummary);
        }
        return (this.#listLimitedStmt.all(filter.project, filter.limit) as SummaryRow[]).map(
          toSummary,
        );
      }
      const statement = filter.sort === 'newest' ? this.#listNewestStmt : this.#listOldestStmt;
      return (
        statement.all(
          filter.project,
          filter.afterCreatedAt ?? null,
          filter.afterCreatedAt ?? null,
          filter.afterCreatedAt ?? null,
          filter.afterId ?? null,
          filter.limit ?? -1,
        ) as SummaryRow[]
      ).map(toSummary);
    }
    const base = [
      filter.project,
      filter.status ?? null,
      filter.status ?? null,
      filter.outcome ?? null,
      filter.outcome ?? null,
      filter.search ?? '',
      filter.search ?? '',
    ];
    if (filter.sort === undefined) {
      const rows =
        filter.limit === undefined
          ? this.#filteredListStmt.all(...base)
          : this.#filteredLimitedStmt.all(...base, filter.limit);
      return (rows as SummaryRow[]).map(toSummary);
    }
    const statement = filter.sort === 'newest' ? this.#filteredNewestStmt : this.#filteredOldestStmt;
    return (
      statement.all(
        ...base,
        filter.afterCreatedAt ?? null,
        filter.afterCreatedAt ?? null,
        filter.afterCreatedAt ?? null,
        filter.afterId ?? null,
        filter.limit ?? -1,
      ) as SummaryRow[]
    ).map(toSummary);
  }

  findById(id: number): SprintRecord | null {
    return (this.#byIdStmt.get(id) as SprintRecord | undefined) ?? null;
  }

  detail(id: number): SprintDetail | null {
    const row = this.#summaryByIdStmt.get(id) as SummaryRow | undefined;
    if (row === undefined) return null;
    return {
      ...toSummary(row),
      items: this.#itemsStmt.all(id) as SprintItemRecord[],
    };
  }

  create(input: NewSprint): SprintRecord {
    this.#insertCounterStmt.run(input.projectId);
    const number = (this.#nextNumberStmt.get(input.projectId) as { n: number }).n;
    const ts = now();
    const created = this.#insertStmt.run(
      input.projectId,
      number,
      input.name,
      input.goal,
      input.startDate,
      input.endDate,
      input.createdBy,
      ts,
      ts,
    );
    return this.findById(Number(created.lastInsertRowid))!;
  }

  update(id: number, patch: SprintPatch): void {
    const ts = now();
    if (patch.name !== undefined) this.#setNameStmt.run(patch.name, ts, id);
    if (patch.goal !== undefined) this.#setGoalStmt.run(patch.goal, ts, id);
    const datesChanged = patch.startDate !== undefined || patch.endDate !== undefined;
    if (datesChanged) {
      if (patch.startDate !== undefined && patch.endDate !== undefined) {
        this.#setDatesStmt.run(patch.startDate, patch.endDate, ts, id);
      } else if (patch.startDate !== undefined) {
        this.#setStartDateStmt.run(patch.startDate, ts, id);
      } else {
        this.#setEndDateStmt.run(patch.endDate ?? null, ts, id);
      }
    }
  }

  countActive(projectId: number): number {
    return (this.#countActiveStmt.get(projectId) as { n: number }).n;
  }

  setStarted(id: number): void {
    const ts = now();
    this.#setStartedStmt.run(ts, ts, id);
  }

  setCompleted(id: number, carryoverToSprintId: number | null): void {
    const ts = now();
    this.#setCompletedStmt.run(ts, carryoverToSprintId, ts, id);
  }

  setCancelled(id: number): void {
    const ts = now();
    this.#setCancelledStmt.run(ts, ts, id);
  }

  openItems(sprintId: number): OpenSprintItem[] {
    return this.#openItemsStmt.all(sprintId) as OpenSprintItem[];
  }

  closeMembership(id: number, reason: RemovalReason, outcome: Outcome, actor: string): void {
    const ts = now();
    this.#closeMembershipStmt.run(ts, actor, reason, outcome, ts, id);
  }

  addItem(input: { sprintId: number; backlogItemId: number; addedBy: string }): void {
    this.#insertItemStmt.run(input.sprintId, input.backlogItemId, now(), input.addedBy);
  }

  findOpenMembership(sprintId: number, backlogItemId: number): { id: number } | null {
    return (this.#openMembershipStmt.get(sprintId, backlogItemId) as { id: number } | undefined) ?? null;
  }

  findOpenMembershipForItem(backlogItemId: number): { id: number; sprintId: number } | null {
    return (
      (this.#openMembershipForItemStmt.get(backlogItemId) as
        | { id: number; sprintId: number }
        | undefined) ?? null
    );
  }

  insertCarryover(sprintId: number, backlogItemId: number, actor: string): void {
    this.#insertItemStmt.run(sprintId, backlogItemId, now(), actor);
  }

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
