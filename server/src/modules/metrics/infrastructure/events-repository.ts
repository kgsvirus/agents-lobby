// Metrics infrastructure - the recent-events feed reader (spec 6.4). Read-only
// SQL over the existing tables: each source is capped at its 100 newest
// matching rows, merged by ts descending then id descending, sliced to limit.
// Titles come from one lookup per call - never a query per row.
import type Database from 'better-sqlite3';
import {
  approvalText,
  messagePreview,
  taskEventText,
  type TaskEventInput,
} from '../domain/events.js';
import type { RecentEventRow } from '../domain/types.js';

/** Each source contributes at most its 100 newest matching rows to the merge. */
const SOURCE_CAP = 100;
/** The route validates 1..50; the repository clamps defensively too. */
const MAX_LIMIT = 50;

const TASK_EVENT_TYPES = [
  'task.created',
  'task.moved',
  'task.commented',
  'task.deleted',
  'task.blocker.raised',
  'task.blocker.resolved',
  'task.blocker.escalated',
] as const;
const TYPE_LIST = TASK_EVENT_TYPES.map(() => '?').join(', ');

/** The payload fields the feed uses (payload JSON on the `events` row). */
interface FeedPayload extends TaskEventInput {
  taskId?: number;
}

interface EventRow {
  id: number;
  type: string;
  payload: string;
  ts: string;
}

interface ApprovalRow {
  id: number;
  decision: string;
  actor: string;
  revision: number;
  ts: string;
  title: string;
}

interface MessageRow {
  id: number;
  ts: string;
  sender: string;
  receiver: string | null;
  body: string;
}

export interface RecentEventsInput {
  project: string | null;
  limit: number;
  includeMessages: boolean;
}

/** One candidate row in the merge, with its numeric sort keys. */
interface Candidate extends RecentEventRow {
  rowId: number;
  atMs: number;
}

export class MetricsEventsRepository {
  readonly #eventsAll: Database.Statement;
  readonly #eventsInProject: Database.Statement;
  readonly #approvalsAll: Database.Statement;
  readonly #approvalsInProject: Database.Statement;
  readonly #messages: Database.Statement;
  readonly #titles: Database.Statement;

  constructor(db: Database.Database) {
    // Project filter for events: the payload's `project` when the event carries
    // one, otherwise the task's registered project via `payload.taskId` - so a
    // `task.moved` event whose task row is gone falls out of a filtered list.
    this.#eventsAll = db.prepare(
      `SELECT id, type, payload, ts FROM events WHERE type IN (${TYPE_LIST}) ORDER BY id DESC LIMIT ${SOURCE_CAP}`,
    );
    this.#eventsInProject = db.prepare(
      `SELECT e.id, e.type, e.payload, e.ts
         FROM events e
         LEFT JOIN tasks t ON t.id = json_extract(e.payload, '$.taskId')
         LEFT JOIN registered_projects rp ON rp.id = t.project_id
        WHERE e.type IN (${TYPE_LIST})
          AND COALESCE(json_extract(e.payload, '$.project'), rp.name) = ?
        ORDER BY e.id DESC LIMIT ${SOURCE_CAP}`,
    );
    this.#approvalsAll = db.prepare(
      `SELECT a.id, a.decision, a.actor, a.revision, a.ts, t.title
         FROM task_approvals a
         JOIN tasks t ON t.id = a.task_id
         JOIN registered_projects rp ON rp.id = t.project_id
        WHERE a.decision IN ('approved', 'rejected')
        ORDER BY a.id DESC LIMIT ${SOURCE_CAP}`,
    );
    this.#approvalsInProject = db.prepare(
      `SELECT a.id, a.decision, a.actor, a.revision, a.ts, t.title
         FROM task_approvals a
         JOIN tasks t ON t.id = a.task_id
         JOIN registered_projects rp ON rp.id = t.project_id
        WHERE a.decision IN ('approved', 'rejected') AND rp.name = ?
        ORDER BY a.id DESC LIMIT ${SOURCE_CAP}`,
    );
    this.#messages = db.prepare(
      `SELECT id, ts, sender, receiver, body FROM messages ORDER BY id DESC LIMIT ${SOURCE_CAP}`,
    );
    this.#titles = db.prepare(`SELECT id, title FROM tasks`);
  }

  recentEvents(input: RecentEventsInput): RecentEventRow[] {
    const limit = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(input.limit) || 20));
    const project = input.project;

    // One lookup map per call resolves every task title; a gone row shows
    // `#<taskId>` (spec 6.4).
    const titleById = new Map<number, string>(
      (this.#titles.all() as Array<{ id: number; title: string }>).map((row) => [row.id, row.title]),
    );

    const candidates: Candidate[] = [];

    const eventRows =
      project === null
        ? (this.#eventsAll.all(...TASK_EVENT_TYPES) as EventRow[])
        : (this.#eventsInProject.all(...TASK_EVENT_TYPES, project) as EventRow[]);
    for (const row of eventRows) {
      const payload = JSON.parse(row.payload) as FeedPayload;
      // taskEventText returns null for types outside the seven (defensive; the
      // query already filters to them).
      const text = taskEventText(row.type, payload, titleById.get(payload.taskId ?? 0) ?? `#${payload.taskId ?? 0}`);
      if (text === null) continue;
      candidates.push({
        id: `events:${row.id}`,
        ts: row.ts,
        category: row.type.startsWith('task.blocker') ? 'blocker' : 'task',
        text,
        rowId: row.id,
        atMs: Date.parse(row.ts),
      });
    }

    const approvalRows =
      project === null ? (this.#approvalsAll.all() as ApprovalRow[]) : (this.#approvalsInProject.all(project) as ApprovalRow[]);
    for (const row of approvalRows) {
      candidates.push({
        id: `approval:${row.id}`,
        ts: row.ts,
        category: 'approval',
        text: approvalText(row.decision as 'approved' | 'rejected', row.actor, row.title, row.revision),
        rowId: row.id,
        atMs: Date.parse(row.ts),
      });
    }

    // Messages have no project: they flow only without a filter, and only when
    // the caller asked for them.
    if (project === null && input.includeMessages) {
      for (const row of this.#messages.all() as MessageRow[]) {
        candidates.push({
          id: `message:${row.id}`,
          ts: row.ts,
          category: 'message',
          text: messagePreview(row.sender, row.receiver, row.body),
          rowId: row.id,
          atMs: Date.parse(row.ts),
        });
      }
    }

    // Newest first by ts, then id descending within a tie (spec 6.4).
    candidates.sort((a, b) => b.atMs - a.atMs || b.rowId - a.rowId);
    return candidates.slice(0, limit).map(({ rowId: _rowId, atMs: _atMs, ...row }) => row);
  }
}
