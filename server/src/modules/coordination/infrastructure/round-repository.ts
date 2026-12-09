import type Database from 'better-sqlite3';
import type { NewRound, RoundRepository, RoundRow } from '../application/ports.js';

type Raw = Record<string, unknown>;

function mapRound(row: Raw): RoundRow {
  return {
    id: Number(row.id),
    taskId: Number(row.task_id),
    project: String(row.project),
    round: Number(row.round),
    owner: String(row.owner),
    writer: (row.writer as string | null) ?? null,
    reviewersJson: String(row.reviewers_json),
    artifactPath: (row.artifact_path as string | null) ?? null,
    frozenVersion: (row.frozen_version as string | null) ?? null,
    state: String(row.state),
    openedAt: String(row.opened_at),
    closedAt: (row.closed_at as string | null) ?? null,
    closedBy: (row.closed_by as string | null) ?? null,
    closedVersion: (row.closed_version as string | null) ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export class CoordinationRoundRepository implements RoundRepository {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
  }

  create(input: NewRound): RoundRow {
    const now = input.now ?? new Date().toISOString();
    const info = this.#db
      .prepare(
        `INSERT INTO coordination_rounds
           (task_id, project, round, owner, writer, reviewers_json, artifact_path,
            frozen_version, state, opened_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.taskId,
        input.project,
        input.round,
        input.owner,
        input.writer ?? null,
        input.reviewersJson ?? '[]',
        input.artifactPath ?? null,
        input.frozenVersion ?? null,
        input.state,
        input.openedAt,
        now,
        now,
      );
    const row = this.#db
      .prepare('SELECT * FROM coordination_rounds WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as Raw;
    return mapRound(row);
  }

  find(taskId: number, round: number): RoundRow | null {
    const row = this.#db
      .prepare('SELECT * FROM coordination_rounds WHERE task_id = ? AND round = ?')
      .get(taskId, round) as Raw | undefined;
    return row === undefined ? null : mapRound(row);
  }
}
