// Verdicts infrastructure - prepared statements over the shared better-sqlite3
// handle (modules/verdicts/infrastructure). Append-only: no update or delete.
import type Database from 'better-sqlite3';
import type { NewVerdict, VerdictCriterion, VerdictRecord } from '../domain/verdict.js';
import type { VerdictStore } from '../application/ports.js';

const VERDICT_COLS = `id, task_id AS taskId, revision, implementation_ref AS implementationRef,
  implementation_ref_norm AS implementationRefNorm, decision, criteria_json AS criteriaJson,
  notes, actor, actor_kind AS actorKind, ts`;

const DB_NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

interface VerdictRow {
  id: number;
  taskId: number;
  revision: number;
  implementationRef: string | null;
  implementationRefNorm: string;
  decision: VerdictRecord['decision'];
  criteriaJson: string;
  notes: string | null;
  actor: string;
  actorKind: string;
  ts: string;
}

function toRecord(row: VerdictRow): VerdictRecord {
  return {
    id: row.id,
    taskId: row.taskId,
    revision: row.revision,
    implementationRef: row.implementationRef,
    implementationRefNorm: row.implementationRefNorm,
    decision: row.decision,
    criteria: JSON.parse(row.criteriaJson) as VerdictCriterion[],
    notes: row.notes,
    actor: row.actor,
    actorKind: row.actorKind,
    ts: row.ts,
  };
}

export class VerdictRepository implements VerdictStore {
  readonly #byIdStmt: Database.Statement;
  readonly #insertStmt: Database.Statement;
  readonly #passStmt: Database.Statement;
  readonly #failStmt: Database.Statement;

  constructor(db: Database.Database) {
    this.#byIdStmt = db.prepare(`SELECT ${VERDICT_COLS} FROM task_verdicts WHERE id = ?`);
    this.#insertStmt = db.prepare(
      `INSERT INTO task_verdicts
        (task_id, revision, implementation_ref, implementation_ref_norm, decision,
         criteria_json, notes, actor, actor_kind, ts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ${DB_NOW})`,
    );
    this.#passStmt = db.prepare(
      `SELECT 1 AS ok FROM task_verdicts
       WHERE task_id = ? AND revision = ? AND implementation_ref_norm = ? AND decision = 'pass'
       LIMIT 1`,
    );
    this.#failStmt = db.prepare(
      `SELECT 1 AS ok FROM task_verdicts
       WHERE task_id = ? AND revision = ? AND implementation_ref_norm = ? AND decision = 'fail'
       LIMIT 1`,
    );
  }

  insert(input: NewVerdict): VerdictRecord {
    const created = this.#insertStmt.run(
      input.taskId,
      input.revision,
      input.implementationRef,
      input.implementationRefNorm,
      input.decision,
      JSON.stringify(input.criteria),
      input.notes,
      input.actor,
      input.actorKind,
    );
    return this.findById(Number(created.lastInsertRowid))!;
  }

  findById(id: number): VerdictRecord | null {
    const row = this.#byIdStmt.get(id) as VerdictRow | undefined;
    return row === undefined ? null : toRecord(row);
  }

  hasPassVerdict(taskId: number, revision: number, implementationRefNorm: string): boolean {
    return this.#passStmt.get(taskId, revision, implementationRefNorm) !== undefined;
  }

  hasFailedVerdict(taskId: number, revision: number, implementationRefNorm: string): boolean {
    return this.#failStmt.get(taskId, revision, implementationRefNorm) !== undefined;
  }
}
