import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';

export interface SessionRowEvidence {
  readonly id: string;
  readonly sessionId: string;
  readonly text: string;
  readonly createdAt: string;
}

export interface SessionRowRequest {
  readonly sessionId: string;
  readonly sinceIso: string;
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
    return this.recentUserRowsBatch([{ sessionId, sinceIso }])[0] ?? [];
  }

  /** One open for the whole sweep; one query per distinct session inside it. */
  recentUserRowsBatch(requests: readonly SessionRowRequest[]): SessionRowEvidence[][] {
    if (requests.length === 0 || !this.available()) return requests.map(() => []);
    const sinceBySession = new Map<string, number>();
    const requestSince = requests.map((request) => {
      const since = Date.parse(request.sinceIso);
      const ms = Number.isNaN(since) ? 0 : since;
      const current = sinceBySession.get(request.sessionId);
      if (current === undefined || ms < current) sinceBySession.set(request.sessionId, ms);
      return ms;
    });
    let db: Database.Database;
    try {
      db = new Database(this.#path, { readonly: true, fileMustExist: true });
    } catch (err) {
      console.error(`[coordination] OpenCode session-row database unavailable: ${String(err)}`);
      return requests.map(() => []);
    }
    try {
      const statement = db.prepare(
        `SELECT id, data, time_created FROM session_message
         WHERE session_id = ? AND type = 'user' AND time_created >= ?
         ORDER BY time_created, id`,
      );
      const rowsBySession = new Map<string, Array<{ evidence: SessionRowEvidence; time: number }>>();
      for (const [sessionId, since] of sinceBySession) {
        try {
          const rows = statement.all(sessionId, since) as Array<{
            id: string;
            data: string;
            time_created: number;
          }>;
          rowsBySession.set(
            sessionId,
            rows
              .map((row) => ({
                evidence: {
                  id: row.id,
                  sessionId,
                  text: textOf(row.data),
                  createdAt: new Date(row.time_created).toISOString(),
                },
                time: row.time_created,
              }))
              .filter((row) => row.evidence.text !== ''),
          );
        } catch (err) {
          console.error(`[coordination] OpenCode session-row read failed: ${String(err)}`);
          rowsBySession.set(sessionId, []);
        }
      }
      return requests.map((request, index) =>
        (rowsBySession.get(request.sessionId) ?? [])
          .filter((row) => row.time >= requestSince[index]!)
          .map((row) => row.evidence),
      );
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
