import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';

export interface SessionRowEvidence {
  readonly id: string;
  readonly sessionId: string;
  readonly text: string;
  readonly createdAt: string;
}

/**
 * Read-only OpenCode session_message reader. This is the P0.0-proven
 * session-row evidence source, not the live inbox event body. Missing database
 * or table means no evidence, never a thrown reconciliation.
 */
export class OpenCodeSessionRowReader {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  available(): boolean {
    return existsSync(this.#path);
  }

  recentUserRows(sessionId: string, sinceIso: string): SessionRowEvidence[] {
    if (!this.available()) return [];
    let db: Database.Database;
    try {
      db = new Database(this.#path, { readonly: true, fileMustExist: true });
    } catch (err) {
      console.error(`[coordination] OpenCode session-row database unavailable: ${String(err)}`);
      return [];
    }
    try {
      const since = Date.parse(sinceIso);
      const rows = db
        .prepare(
          `SELECT id, data, time_created FROM session_message
           WHERE session_id = ? AND type = 'user' AND time_created >= ?
           ORDER BY time_created, id`,
        )
        .all(sessionId, Number.isNaN(since) ? 0 : since) as Array<{
        id: string;
        data: string;
        time_created: number;
      }>;
      return rows
        .map((row) => ({
          id: row.id,
          sessionId,
          text: textOf(row.data),
          createdAt: new Date(row.time_created).toISOString(),
        }))
        .filter((row) => row.text !== '');
    } catch (err) {
      console.error(`[coordination] OpenCode session-row read failed: ${String(err)}`);
      return [];
    } finally {
      db.close();
    }
  }
}

function textOf(data: string): string {
  try {
    const parsed = JSON.parse(data) as { text?: unknown };
    return typeof parsed.text === 'string' ? parsed.text : '';
  } catch {
    return '';
  }
}
