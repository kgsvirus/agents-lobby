// Review/retrospective repository (modules/planning/infrastructure).
import type Database from 'better-sqlite3';
import type { Capability } from '../../tasks/domain/capabilities.js';
import type {
  RetroActionRecord,
  RetroActionStatus,
  SprintRetrospectiveRecord,
  SprintReviewRecord,
} from '../domain/review.js';
import type { NewRetroAction, NewRetrospective, NewReview, ReviewStore } from '../application/review-ports.js';

const REVIEW_COLS = `id, sprint_id AS sprintId, outcome, completed_summary AS completedSummary,
  incomplete_summary AS incompleteSummary, stakeholder_feedback AS stakeholderFeedback,
  review_date AS reviewDate, participants_json AS participantsJson, author, created_at AS createdAt`;

const RETRO_COLS = `id, sprint_id AS sprintId, went_well AS wentWell,
  did_not_go_well AS didNotGoWell, author, created_at AS createdAt`;

const ACTION_COLS = `id, sprint_id AS sprintId, text, owner, status,
  backlog_item_id AS backlogItemId, created_by AS createdBy,
  created_at AS createdAt, updated_at AS updatedAt`;

type ReviewRow = Omit<SprintReviewRecord, 'participants'> & { participantsJson: string };
type ActionRow = Omit<RetroActionRecord, 'status'> & { status: string };

function toReview(row: ReviewRow): SprintReviewRecord {
  const { participantsJson, ...record } = row;
  return { ...record, participants: JSON.parse(participantsJson) as string[] };
}

function toAction(row: ActionRow): RetroActionRecord {
  return { ...row, status: row.status as RetroActionStatus };
}

export class ReviewRepository implements ReviewStore {
  readonly #db: Database.Database;
  readonly #reviewStmt: Database.Statement;
  readonly #insertReviewStmt: Database.Statement;
  readonly #retroStmt: Database.Statement;
  readonly #insertRetroStmt: Database.Statement;
  readonly #actionsStmt: Database.Statement;
  readonly #actionStmt: Database.Statement;
  readonly #insertActionStmt: Database.Statement;
  readonly #setStatusStmt: Database.Statement;
  readonly #deleteActionStmt: Database.Statement;
  readonly #linkStmt: Database.Statement;
  readonly #rolesStmt: Database.Statement;

  constructor(db: Database.Database) {
    this.#db = db;
    this.#reviewStmt = db.prepare(`SELECT ${REVIEW_COLS} FROM sprint_reviews WHERE sprint_id = ?`);
    this.#insertReviewStmt = db.prepare(
      `INSERT INTO sprint_reviews
        (sprint_id, outcome, completed_summary, incomplete_summary, stakeholder_feedback,
         review_date, participants_json, author, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.#retroStmt = db.prepare(
      `SELECT ${RETRO_COLS} FROM sprint_retrospectives WHERE sprint_id = ?`,
    );
    this.#insertRetroStmt = db.prepare(
      `INSERT INTO sprint_retrospectives
        (sprint_id, went_well, did_not_go_well, author, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    this.#actionsStmt = db.prepare(
      `SELECT ${ACTION_COLS} FROM sprint_retro_actions WHERE sprint_id = ? ORDER BY id ASC`,
    );
    this.#actionStmt = db.prepare(
      `SELECT ${ACTION_COLS} FROM sprint_retro_actions WHERE sprint_id = ? AND id = ?`,
    );
    this.#insertActionStmt = db.prepare(
      `INSERT INTO sprint_retro_actions
        (sprint_id, text, owner, status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, 'open', ?, ?, ?)`,
    );
    this.#setStatusStmt = db.prepare(
      `UPDATE sprint_retro_actions SET status = ?, updated_at = ? WHERE sprint_id = ? AND id = ?`,
    );
    this.#linkStmt = db.prepare(
      `UPDATE sprint_retro_actions SET backlog_item_id = ?, updated_at = ?
       WHERE sprint_id = ? AND id = ? AND backlog_item_id IS NULL`,
    );
    // T11 used to abort this at the store; the audit is the event the service
    // publishes with the delete (#8). A linked backlog item is untouched.
    this.#deleteActionStmt = db.prepare(
      'DELETE FROM sprint_retro_actions WHERE sprint_id = ? AND id = ?',
    );
    this.#rolesStmt = db.prepare('SELECT role, capability FROM role_permissions ORDER BY rowid');
  }

  transaction<T>(fn: () => T): T {
    return this.#db.transaction(fn).immediate();
  }

  findReview(sprintId: number): SprintReviewRecord | null {
    const row = this.#reviewStmt.get(sprintId) as ReviewRow | undefined;
    return row === undefined ? null : toReview(row);
  }

  insertReview(input: NewReview): SprintReviewRecord {
    this.#insertReviewStmt.run(
      input.sprintId,
      input.outcome,
      input.completedSummary,
      input.incompleteSummary,
      input.stakeholderFeedback,
      input.reviewDate,
      input.participantsJson,
      input.author,
      input.createdAt,
    );
    return this.findReview(input.sprintId)!;
  }

  findRetro(sprintId: number): SprintRetrospectiveRecord | null {
    return (this.#retroStmt.get(sprintId) as SprintRetrospectiveRecord | undefined) ?? null;
  }

  insertRetro(input: NewRetrospective): SprintRetrospectiveRecord {
    this.#insertRetroStmt.run(
      input.sprintId,
      input.wentWell,
      input.didNotGoWell,
      input.author,
      input.createdAt,
    );
    return this.findRetro(input.sprintId)!;
  }

  actionsOf(sprintId: number): RetroActionRecord[] {
    return (this.#actionsStmt.all(sprintId) as ActionRow[]).map(toAction);
  }

  findAction(sprintId: number, actionId: number): RetroActionRecord | null {
    const row = this.#actionStmt.get(sprintId, actionId) as ActionRow | undefined;
    return row === undefined ? null : toAction(row);
  }

  insertAction(input: NewRetroAction): RetroActionRecord {
    this.#insertActionStmt.run(
      input.sprintId,
      input.text,
      input.owner,
      input.createdBy,
      input.createdAt,
      input.updatedAt,
    );
    const created = this.#db
      .prepare(`SELECT ${ACTION_COLS} FROM sprint_retro_actions WHERE rowid = last_insert_rowid()`)
      .get() as ActionRow;
    return toAction(created);
  }

  setActionStatus(sprintId: number, actionId: number, status: RetroActionStatus): void {
    this.#setStatusStmt.run(status, new Date().toISOString(), sprintId, actionId);
  }

  linkAction(sprintId: number, actionId: number, backlogItemId: number): void {
    this.#linkStmt.run(backlogItemId, new Date().toISOString(), sprintId, actionId);
  }

  /** False when the row was already gone; the service reports the 404. */
  deleteAction(sprintId: number, actionId: number): boolean {
    return this.#deleteActionStmt.run(sprintId, actionId).changes === 1;
  }

  roles(): Record<string, readonly Capability[]> {
    const out = Object.create(null) as Record<string, Capability[]>;
    for (const row of this.#rolesStmt.all() as Array<{ role: string; capability: string }>) {
      (out[row.role] ??= []).push(row.capability as Capability);
    }
    return out;
  }
}
