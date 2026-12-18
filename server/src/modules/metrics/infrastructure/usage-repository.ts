// Metrics module - usage repository over the 0024 tables (spec 6.3).
// Prepared statements only; every multi-statement write runs in ONE short
// synchronous better-sqlite3 transaction.
import type BetterSqlite3 from 'better-sqlite3';

export interface UsageSessionStateRow {
  sessionId: string;
  directory: string | null;
  /** Session time.updated (ISO) last processed; null = never processed. */
  watermarkUpdated: string | null;
  status: 'ok' | 'truncated';
  error: string | null;
  refreshedAt: string;
}

export interface UsageDailyRow {
  sessionId: string;
  /** UTC YYYY-MM-DD. */
  day: string;
  /** Catalog model id; '' when the message has no model. */
  model: string;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
}

/** State fields written alongside (or without) a session's usage rows. */
export interface UsageStateWrite {
  directory: string | null;
  watermarkUpdated: string | null;
  status: 'ok' | 'truncated';
  error: string | null;
  refreshedAt: string;
}

export class UsageRepository {
  readonly #db: BetterSqlite3.Database;
  readonly #deleteSessionRows;
  readonly #insertRow;
  readonly #upsertState;
  readonly #listStates;
  readonly #readDailyAll;
  readonly #readDailyFrom;

  constructor(db: BetterSqlite3.Database) {
    this.#db = db;
    // shortcut: no index on `day` - the table holds sessions x days x models
    // (thousands of rows); add one if it passes ~100k rows.
    this.#deleteSessionRows = db.prepare('DELETE FROM usage_daily WHERE session_id = ?');
    this.#insertRow = db.prepare(
      'INSERT INTO usage_daily (session_id, day, model, input, output, reasoning, cache_read, cache_write) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    this.#upsertState = db.prepare(
      `INSERT INTO usage_session_state (session_id, directory, watermark_updated, status, error, refreshed_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET
         directory = excluded.directory,
         watermark_updated = excluded.watermark_updated,
         status = excluded.status,
         error = excluded.error,
         refreshed_at = excluded.refreshed_at`,
    );
    this.#listStates = db.prepare('SELECT session_id, directory, watermark_updated, status, error, refreshed_at FROM usage_session_state ORDER BY session_id');
    this.#readDailyAll = db.prepare('SELECT session_id, day, model, input, output, reasoning, cache_read, cache_write FROM usage_daily ORDER BY day, session_id, model');
    this.#readDailyFrom = db.prepare('SELECT session_id, day, model, input, output, reasoning, cache_read, cache_write FROM usage_daily WHERE day >= ? ORDER BY day, session_id, model');
  }

  listStates(): UsageSessionStateRow[] {
    return (this.#listStates.all() as Array<Record<string, unknown>>).map((row) => ({
      sessionId: row.session_id as string,
      directory: (row.directory as string | null) ?? null,
      watermarkUpdated: (row.watermark_updated as string | null) ?? null,
      status: row.status as 'ok' | 'truncated',
      error: (row.error as string | null) ?? null,
      refreshedAt: row.refreshed_at as string,
    }));
  }

  /** One transaction: delete only that session's usage rows, insert the new
   *  ones, upsert the state row. Rows for other sessions are never touched. */
  writeSession(sessionId: string, rows: readonly UsageDailyRow[], state: UsageStateWrite): void {
    this.#db.transaction(() => {
      this.#deleteSessionRows.run(sessionId);
      for (const row of rows) {
        this.#insertRow.run(row.sessionId, row.day, row.model, row.input, row.output, row.reasoning, row.cacheRead, row.cacheWrite);
      }
      this.#upsertState.run(sessionId, state.directory, state.watermarkUpdated, state.status, state.error, state.refreshedAt);
    })();
  }

  /** Upsert the state row only (fetch error path); usage rows stay as they are. */
  recordFetchError(sessionId: string, state: UsageStateWrite): void {
    this.#upsertState.run(sessionId, state.directory, state.watermarkUpdated, state.status, state.error, state.refreshedAt);
  }

  readDailySince(firstDay: string | null): UsageDailyRow[] {
    const raw = firstDay === null ? (this.#readDailyAll.all() as Array<Record<string, unknown>>) : (this.#readDailyFrom.all(firstDay) as Array<Record<string, unknown>>);
    return raw.map((row) => ({
      sessionId: row.session_id as string,
      day: row.day as string,
      model: row.model as string,
      input: row.input as number,
      output: row.output as number,
      reasoning: row.reasoning as number,
      cacheRead: row.cache_read as number,
      cacheWrite: row.cache_write as number,
    }));
  }
}
