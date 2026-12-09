import type Database from 'better-sqlite3';
import type {
  EscalationRepository,
  EscalationRow,
  NewEscalation,
} from '../application/ports.js';

type Raw = Record<string, unknown>;

function mapEscalation(row: Raw): EscalationRow {
  return {
    id: Number(row.id),
    subjectKind: String(row.subject_kind),
    subjectId: row.subject_id === null ? null : Number(row.subject_id),
    reason: String(row.reason),
    tier: Number(row.tier),
    raisedBy: String(row.raised_by),
    raisedAt: String(row.raised_at),
    resolvedAt: (row.resolved_at as string | null) ?? null,
    details: (row.details as string | null) ?? null,
  };
}

export class CoordinationEscalationRepository implements EscalationRepository {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
  }

  create(input: NewEscalation): EscalationRow {
    const now = input.now ?? new Date().toISOString();
    const info = this.#db
      .prepare(
        `INSERT INTO coordination_escalations
           (subject_kind, subject_id, reason, tier, raised_by, raised_at, details)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.subjectKind,
        input.subjectId ?? null,
        input.reason,
        input.tier,
        input.raisedBy,
        now,
        input.details ?? null,
      );
    const row = this.#db
      .prepare('SELECT * FROM coordination_escalations WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as Raw;
    return mapEscalation(row);
  }

  list(): EscalationRow[] {
    return (
      this.#db.prepare('SELECT * FROM coordination_escalations ORDER BY id').all() as Raw[]
    ).map(mapEscalation);
  }
}
