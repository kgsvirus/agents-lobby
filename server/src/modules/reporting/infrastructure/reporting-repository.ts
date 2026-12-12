// Reporting infrastructure - read-only SQL over the existing tables. No writes,
// no new tables; every field is derived from a stored row.
import type Database from 'better-sqlite3';
import type { Capability } from '../../tasks/domain/capabilities.js';
import type { Status } from '../../tasks/domain/statuses.js';
import { gateSatisfied } from '../../tasks/domain/gates.js';
import {
  REPORT_GAPS,
  type ActivityEntry,
  type ActiveSprintReport,
  type ApprovalAuditEntry,
  type AuthorizationAuditEntry,
  type BacklogReport,
  type OperationsReport,
  type ReviewHistoryEntry,
  type ScrumsReport,
  type SprintReport,
} from '../domain/report.js';
import type { ReportStore } from '../application/ports.js';

const DB_NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const ACTIVITY_LIMIT = 100;

type Row = Record<string, unknown>;

export class ReportingRepository implements ReportStore {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
  }

  scrums(project: string): ScrumsReport {
    return {
      project,
      backlog: this.#backlog(project),
      active_sprint: this.#activeSprint(project),
      sprints: this.#sprints(project),
      review_history: this.#reviewHistory(project),
      approvals: this.#approvals(project),
      authorizations: this.#authorizations(project),
      activity: this.#activity(project),
      operations: this.#operations(project),
      gaps: [...REPORT_GAPS],
    };
  }

  /**
   * Task-level operations. `blocked` uses the same predicate as the move gate
   * (parent status index < gate status index), so the report and the refusal
   * cannot diverge for a pending move. `stale` is a wall-clock age, not a stored fact: it is
   * derived from `updated_at` and can only say the row has not been written.
   */
  #operations(project: string): OperationsReport {
    const STALE_DAYS = 7;
    const rows = this.#db
      .prepare(
        `SELECT t.id, t.title, t.status, t.assignee, t.updated_at AS updatedAt,
                t.revision, t.implementation_ref AS implementationRef
           FROM tasks t
           JOIN registered_projects rp ON rp.id = t.project_id
          WHERE rp.name = ?
          ORDER BY t.id`,
      )
      .all(project) as Array<{
      id: number;
      title: string;
      status: Status;
      assignee: string | null;
      updatedAt: string;
      revision: number;
      implementationRef: string | null;
    }>;

    const byStatus: Record<string, number> = Object.create(null);
    for (const row of rows) byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;

    const dependencyStmt = this.#db.prepare(
      `SELECT d.depends_on_task_id AS id, p.status, d.gate_status AS gateStatus
         FROM task_dependencies d
         JOIN tasks p ON p.id = d.depends_on_task_id
        WHERE d.task_id = ?
        ORDER BY d.depends_on_task_id`,
    );

    const blocked: OperationsReport['blocked'] = [];
    const reviewQueue: OperationsReport['review_queue'] = [];
    const stale: OperationsReport['stale'] = [];
    const now = Date.now();

    for (const row of rows) {
      const blockers = (
        dependencyStmt.all(row.id) as Array<{ id: number; status: Status; gateStatus: Status }>
      ).filter((dep) => !gateSatisfied(dep.status, dep.gateStatus));
      if (row.status !== 'Done' && blockers.length > 0) {
        blocked.push({
          id: row.id,
          title: row.title,
          status: row.status,
          assignee: row.assignee,
          blocked_by: blockers.map((dep) => ({
            id: dep.id,
            status: dep.status,
            gate_status: dep.gateStatus,
          })),
        });
      }
      if (row.status === 'For approval') {
        reviewQueue.push({
          id: row.id,
          title: row.title,
          assignee: row.assignee,
          revision: row.revision,
          implementation_ref: row.implementationRef,
          updated_at: row.updatedAt,
        });
      }
      if (row.status !== 'Done') {
        const updated = Date.parse(row.updatedAt);
        const ageDays = Number.isFinite(updated)
          ? Math.floor((now - updated) / 86_400_000)
          : 0;
        if (ageDays >= STALE_DAYS) {
          stale.push({
            id: row.id,
            title: row.title,
            status: row.status,
            assignee: row.assignee,
            updated_at: row.updatedAt,
            age_days: ageDays,
          });
        }
      }
    }

    return {
      tasks: {
        total: rows.length,
        by_status: byStatus,
        unassigned: rows.filter((row) => row.assignee === null).length,
      },
      blocked,
      review_queue: reviewQueue,
      stale,
      stale_after_days: STALE_DAYS,
    };
  }

  roles(): Record<string, readonly Capability[]> {
    const out = Object.create(null) as Record<string, Capability[]>;
    for (const row of this.#db
      .prepare('SELECT role, capability FROM role_permissions ORDER BY rowid')
      .all() as Array<{ role: string; capability: string }>) {
      (out[row.role] ??= []).push(row.capability as Capability);
    }
    return out;
  }

  #backlog(project: string): BacklogReport {
    const row = this.#db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN b.status = 'open' THEN 1 ELSE 0 END), 0) AS open,
           COALESCE(SUM(CASE WHEN b.status = 'ready' THEN 1 ELSE 0 END), 0) AS ready,
           COALESCE(SUM(CASE WHEN b.status = 'done' THEN 1 ELSE 0 END), 0) AS done,
           COALESCE(SUM(CASE WHEN b.status = 'dropped' THEN 1 ELSE 0 END), 0) AS dropped,
           COALESCE(SUM(CASE WHEN EXISTS (
             SELECT 1 FROM tasks t WHERE t.backlog_item_id = b.id
           ) THEN 1 ELSE 0 END), 0) AS linked_to_tasks,
           COALESCE(SUM(CASE WHEN EXISTS (
             SELECT 1 FROM tasks t WHERE t.backlog_item_id = b.id AND t.status <> 'Done'
           ) THEN 1 ELSE 0 END), 0) AS with_incomplete_linked_tasks,
           COALESCE(SUM(CASE WHEN EXISTS (
             SELECT 1 FROM sprint_items si WHERE si.backlog_item_id = b.id AND si.removed_at IS NULL
           ) THEN 1 ELSE 0 END), 0) AS scheduled_now,
           COALESCE(SUM(CASE WHEN EXISTS (
             SELECT 1 FROM sprint_items si
             WHERE si.backlog_item_id = b.id AND si.removed_at IS NOT NULL AND si.outcome = 'carried'
           ) THEN 1 ELSE 0 END), 0) AS carried_ever
         FROM backlog_items b
         JOIN registered_projects rp ON rp.id = b.project_id
         WHERE rp.name = ?`,
      )
      .get(project) as Row;
    return {
      total: Number(row.total),
      open: Number(row.open),
      ready: Number(row.ready),
      done: Number(row.done),
      dropped: Number(row.dropped),
      linked_to_tasks: Number(row.linked_to_tasks),
      with_incomplete_linked_tasks: Number(row.with_incomplete_linked_tasks),
      scheduled_now: Number(row.scheduled_now),
      carried_ever: Number(row.carried_ever),
    };
  }

  #activeSprint(project: string): ActiveSprintReport | null {
    const sprint = this.#db
      .prepare(
        `SELECT s.id, s.number, s.name, s.goal, s.start_date, s.end_date, s.started_at
         FROM sprints s JOIN registered_projects rp ON rp.id = s.project_id
         WHERE rp.name = ? AND s.status = 'active'
         LIMIT 1`,
      )
      .get(project) as Row | undefined;
    if (sprint === undefined) return null;
    const openItems = (
      this.#db
        .prepare('SELECT COUNT(*) AS n FROM sprint_items WHERE sprint_id = ? AND removed_at IS NULL')
        .get(sprint.id) as { n: number }
    ).n;
    const linked = this.#db
      .prepare(
        `SELECT COUNT(*) AS linked,
                COALESCE(SUM(CASE WHEN t.status = 'Done' THEN 1 ELSE 0 END), 0) AS done
         FROM sprint_items si
         JOIN tasks t ON t.backlog_item_id = si.backlog_item_id
         WHERE si.sprint_id = ? AND si.removed_at IS NULL`,
      )
      .get(sprint.id) as { linked: number; done: number };
    return {
      id: Number(sprint.id),
      number: Number(sprint.number),
      name: String(sprint.name),
      goal: (sprint.goal as string | null) ?? null,
      start_date: (sprint.start_date as string | null) ?? null,
      end_date: (sprint.end_date as string | null) ?? null,
      started_at: (sprint.started_at as string | null) ?? null,
      open_items: openItems,
      linked_tasks: linked.linked,
      linked_tasks_done: linked.done,
    };
  }

  #sprints(project: string): SprintReport[] {
    const rows = this.#db
      .prepare(
        `SELECT s.id, s.number, s.name, s.goal, s.status, s.start_date, s.end_date,
                s.started_at, s.ended_at,
                c.id AS carryoverId, c.number AS carryoverNumber,
                (SELECT COUNT(*) FROM sprint_items si WHERE si.sprint_id = s.id AND si.removed_at IS NULL) AS openMemberships,
                (SELECT COUNT(*) FROM sprint_items si WHERE si.sprint_id = s.id AND si.removed_at IS NOT NULL AND si.outcome = 'completed') AS completed,
                (SELECT COUNT(*) FROM sprint_items si WHERE si.sprint_id = s.id AND si.removed_at IS NOT NULL AND si.outcome = 'carried') AS carried,
                (SELECT COUNT(*) FROM sprint_items si WHERE si.sprint_id = s.id AND si.removed_at IS NOT NULL AND si.outcome = 'dropped') AS dropped,
                (SELECT r.review_date FROM sprint_reviews r WHERE r.sprint_id = s.id) AS reviewDate,
                (SELECT r.participants_json FROM sprint_reviews r WHERE r.sprint_id = s.id) AS reviewParticipants,
                (SELECT COUNT(*) FROM sprint_retrospectives r WHERE r.sprint_id = s.id) AS retroPresent
         FROM sprints s
         JOIN registered_projects rp ON rp.id = s.project_id
         LEFT JOIN sprints c ON c.id = s.carryover_to_sprint_id
         WHERE rp.name = ?
         ORDER BY s.number DESC`,
      )
      .all(project) as Row[];
    return rows.map((row) => {
      const reviewDate = (row.reviewDate as string | null) ?? null;
      return {
        id: Number(row.id),
        number: Number(row.number),
        name: String(row.name),
        goal: (row.goal as string | null) ?? null,
        status: String(row.status),
        start_date: (row.start_date as string | null) ?? null,
        end_date: (row.end_date as string | null) ?? null,
        started_at: (row.started_at as string | null) ?? null,
        ended_at: (row.ended_at as string | null) ?? null,
        planned_dates: {
          start_date: (row.start_date as string | null) ?? null,
          end_date: (row.end_date as string | null) ?? null,
        },
        actual_timestamps: {
          started_at: (row.started_at as string | null) ?? null,
          ended_at: (row.ended_at as string | null) ?? null,
        },
        outcomes: {
          completed: Number(row.completed),
          carried: Number(row.carried),
          dropped: Number(row.dropped),
        },
        open_memberships: Number(row.openMemberships),
        carryover_to:
          row.carryoverId === null
            ? null
            : { id: Number(row.carryoverId), number: Number(row.carryoverNumber) },
        review:
          reviewDate === null
            ? null
            : {
                present: true,
                review_date: reviewDate,
                participants: JSON.parse(String(row.reviewParticipants)) as string[],
              },
        retrospective: Number(row.retroPresent) > 0 ? { present: true } : null,
      };
    });
  }

  #reviewHistory(project: string): ReviewHistoryEntry[] {
    const terminal = this.#db
      .prepare(
        `SELECT s.id, s.number, s.name
         FROM sprints s JOIN registered_projects rp ON rp.id = s.project_id
         WHERE rp.name = ? AND s.status IN ('completed','cancelled')
         ORDER BY s.number DESC`,
      )
      .all(project) as Array<{ id: number; number: number; name: string }>;
    const reviews = this.#db
      .prepare(
        `SELECT r.id, r.sprint_id AS sprintId, r.outcome, r.completed_summary AS completedSummary,
                r.incomplete_summary AS incompleteSummary, r.stakeholder_feedback AS stakeholderFeedback,
                r.review_date AS reviewDate, r.participants_json AS participantsJson,
                r.author, r.created_at AS createdAt
         FROM sprint_reviews r
         JOIN sprints s ON s.id = r.sprint_id
         JOIN registered_projects rp ON rp.id = s.project_id
         WHERE rp.name = ?`,
      )
      .all(project) as Row[];
    const retros = this.#db
      .prepare(
        `SELECT r.id, r.sprint_id AS sprintId, r.went_well AS wentWell,
                r.did_not_go_well AS didNotGoWell, r.author, r.created_at AS createdAt
         FROM sprint_retrospectives r
         JOIN sprints s ON s.id = r.sprint_id
         JOIN registered_projects rp ON rp.id = s.project_id
         WHERE rp.name = ?`,
      )
      .all(project) as Row[];
    const actions = this.#db
      .prepare(
        `SELECT a.id, a.sprint_id AS sprintId, a.text, a.owner, a.status,
                a.backlog_item_id AS backlogItemId, a.created_by AS createdBy,
                a.created_at AS createdAt, a.updated_at AS updatedAt,
                b.number AS itemNumber, b.title AS itemTitle
         FROM sprint_retro_actions a
         JOIN sprints s ON s.id = a.sprint_id
         JOIN registered_projects rp ON rp.id = s.project_id
         LEFT JOIN backlog_items b ON b.id = a.backlog_item_id
         WHERE rp.name = ? ORDER BY a.id ASC`,
      )
      .all(project) as Row[];
    const reviewBySprint = new Map(reviews.map((row) => [Number(row.sprintId), row]));
    const retroBySprint = new Map(retros.map((row) => [Number(row.sprintId), row]));
    const actionsBySprint = new Map<number, Row[]>();
    for (const row of actions) {
      const sprintId = Number(row.sprintId);
      const list = actionsBySprint.get(sprintId) ?? [];
      list.push(row);
      actionsBySprint.set(sprintId, list);
    }
    return terminal.map((sprint) => {
      const review = reviewBySprint.get(sprint.id);
      const retro = retroBySprint.get(sprint.id);
      return {
        sprint_id: sprint.id,
        number: sprint.number,
        name: sprint.name,
        review:
          review === undefined
            ? null
            : {
                id: Number(review.id),
                outcome: String(review.outcome),
                completed_summary: String(review.completedSummary),
                incomplete_summary: String(review.incompleteSummary),
                stakeholder_feedback: (review.stakeholderFeedback as string | null) ?? null,
                review_date: String(review.reviewDate),
                participants: JSON.parse(String(review.participantsJson)) as string[],
                author: String(review.author),
                created_at: String(review.createdAt),
              },
        retrospective:
          retro === undefined
            ? null
            : {
                id: Number(retro.id),
                went_well: String(retro.wentWell),
                did_not_go_well: String(retro.didNotGoWell),
                author: String(retro.author),
                created_at: String(retro.createdAt),
              },
        actions: (actionsBySprint.get(sprint.id) ?? []).map((row) => ({
          id: Number(row.id),
          text: String(row.text),
          owner: String(row.owner),
          status: String(row.status),
          backlog_item_id: (row.backlogItemId as number | null) ?? null,
          backlog_item:
            row.backlogItemId === null
              ? null
              : { number: Number(row.itemNumber), title: String(row.itemTitle) },
          created_by: String(row.createdBy),
          created_at: String(row.createdAt),
          updated_at: String(row.updatedAt),
        })),
      };
    });
  }

  #approvals(project: string): ApprovalAuditEntry[] {
    const rows = this.#db
      .prepare(
        `SELECT a.id, a.task_id AS taskId, t.title AS taskTitle, a.revision, a.decision,
                a.bypass_kind AS bypassKind, a.actor, a.actor_kind AS actorKind, a.ts,
                a.bypass_authorization_id AS bypassAuthorizationId,
                a.human_authorizer AS humanAuthorizer, a.boss_actor AS bossActor,
                (SELECT MAX(a2.id) FROM task_approvals a2
                 WHERE a2.task_id = a.task_id AND a2.revision = t.revision
                   AND a2.implementation_ref_norm = t.implementation_ref_norm) AS latestId
         FROM task_approvals a
         JOIN tasks t ON t.id = a.task_id
         JOIN registered_projects rp ON rp.id = t.project_id
         WHERE rp.name = ?
         ORDER BY a.id DESC`,
      )
      .all(project) as Row[];
    return rows.map((row) => {
      const settled = row.latestId !== null && Number(row.id) === Number(row.latestId);
      return {
        id: Number(row.id),
        task_id: Number(row.taskId),
        task_title: String(row.taskTitle),
        revision: Number(row.revision),
        decision: String(row.decision),
        bypass_kind: (row.bypassKind as string | null) ?? null,
        actor: String(row.actor),
        actor_kind: String(row.actorKind),
        ts: String(row.ts),
        bypass_authorization_id: (row.bypassAuthorizationId as number | null) ?? null,
        human_authorizer: (row.humanAuthorizer as string | null) ?? null,
        boss_actor: (row.bossActor as string | null) ?? null,
        settled,
        superseded_by: settled || row.latestId === null ? null : Number(row.latestId),
      };
    });
  }

  #authorizations(project: string): AuthorizationAuditEntry[] {
    const rows = this.#db
      .prepare(
        `SELECT a.id, a.task_id AS taskId, a.revision, a.authorized_by AS authorizedBy,
                a.authorized_boss AS authorizedBoss, a.reason, a.authorized_at AS authorizedAt,
                a.expires_at AS expiresAt, a.terminal_kind AS terminalKind,
                a.terminal_at AS terminalAt, a.consumed_approval_id AS consumedApprovalId,
                CASE WHEN a.terminal_kind IS NULL AND a.expires_at <= ${DB_NOW} THEN 1 ELSE 0 END AS expiredNow
         FROM task_bypass_authorizations a
         JOIN tasks t ON t.id = a.task_id
         JOIN registered_projects rp ON rp.id = t.project_id
         WHERE rp.name = ?
         ORDER BY a.id DESC`,
      )
      .all(project) as Row[];
    return rows.map((row) => ({
      id: Number(row.id),
      task_id: Number(row.taskId),
      revision: Number(row.revision),
      authorized_by: String(row.authorizedBy),
      authorized_boss: String(row.authorizedBoss),
      reason: String(row.reason),
      authorized_at: String(row.authorizedAt),
      expires_at: String(row.expiresAt),
      terminal_kind: (row.terminalKind as string | null) ?? null,
      terminal_at: (row.terminalAt as string | null) ?? null,
      consumed_approval_id: (row.consumedApprovalId as number | null) ?? null,
      expired_now: Number(row.expiredNow) === 1,
    }));
  }

  #activity(project: string): ActivityEntry[] {
    const entries: ActivityEntry[] = [];
    const add = (
      ts: string | null,
      kind: string,
      actor: string | null,
      actorKind: string | null,
      target: { type: string; id: number; label: string },
    ): void => {
      if (ts === null) return;
      entries.push({ ts, kind, actor, actor_kind: actorKind, target, project });
    };

    for (const row of this.#db
      .prepare(
        `SELECT b.id, b.number, b.title, b.created_by AS actor, b.created_at AS ts
         FROM backlog_items b JOIN registered_projects rp ON rp.id = b.project_id WHERE rp.name = ?`,
      )
      .all(project) as Row[]) {
      add(String(row.ts), 'backlog_item_created', String(row.actor), null, {
        type: 'backlog_item',
        id: Number(row.id),
        label: `#${row.number} ${row.title}`,
      });
    }

    for (const row of this.#db
      .prepare(
        `SELECT s.id, s.number, s.name, s.created_by AS createdBy, s.created_at AS createdAt,
                s.started_at AS startedAt, s.ended_at AS endedAt, s.status
         FROM sprints s JOIN registered_projects rp ON rp.id = s.project_id WHERE rp.name = ?`,
      )
      .all(project) as Row[]) {
      const target = { type: 'sprint', id: Number(row.id), label: `#${row.number} ${row.name}` };
      add(String(row.createdAt), 'sprint_created', String(row.createdBy), null, target);
      add((row.startedAt as string | null) ?? null, 'sprint_started', null, null, target);
      if (row.status === 'completed') add((row.endedAt as string | null) ?? null, 'sprint_completed', null, null, target);
      if (row.status === 'cancelled') add((row.endedAt as string | null) ?? null, 'sprint_cancelled', null, null, target);
    }

    for (const row of this.#db
      .prepare(
        `SELECT b.id AS itemId, b.number, b.title, si.added_at AS addedAt, si.added_by AS addedBy,
                si.removed_at AS removedAt, si.removed_by AS removedBy,
                si.removed_reason AS removedReason, si.outcome
         FROM sprint_items si
         JOIN backlog_items b ON b.id = si.backlog_item_id
         JOIN sprints s ON s.id = si.sprint_id
         JOIN registered_projects rp ON rp.id = s.project_id
         WHERE rp.name = ?`,
      )
      .all(project) as Row[]) {
      const target = {
        type: 'backlog_item',
        id: Number(row.itemId),
        label: `#${row.number} ${row.title}`,
      };
      add(String(row.addedAt), 'item_scheduled', String(row.addedBy), null, target);
      if (row.removedAt !== null) {
        if (row.removedReason === 'unscheduled') {
          add(String(row.removedAt), 'item_unscheduled', String(row.removedBy), null, target);
        } else if (row.outcome === 'carried') {
          add(String(row.removedAt), 'item_carryovered', String(row.removedBy), null, target);
        } else {
          add(String(row.removedAt), 'item_outcome_recorded', String(row.removedBy), null, {
            type: 'backlog_item',
            id: Number(row.itemId),
            label: `#${row.number} ${row.title} (${row.outcome})`,
          });
        }
      }
    }

    for (const row of this.#db
      .prepare(
        `SELECT r.id, r.created_at AS ts, r.author, s.number, s.name
         FROM sprint_reviews r JOIN sprints s ON s.id = r.sprint_id
         JOIN registered_projects rp ON rp.id = s.project_id WHERE rp.name = ?`,
      )
      .all(project) as Row[]) {
      add(String(row.ts), 'review_recorded', String(row.author), null, {
        type: 'review',
        id: Number(row.id),
        label: `Review for #${row.number} ${row.name}`,
      });
    }
    for (const row of this.#db
      .prepare(
        `SELECT r.id, r.created_at AS ts, r.author, s.number, s.name
         FROM sprint_retrospectives r JOIN sprints s ON s.id = r.sprint_id
         JOIN registered_projects rp ON rp.id = s.project_id WHERE rp.name = ?`,
      )
      .all(project) as Row[]) {
      add(String(row.ts), 'retrospective_recorded', String(row.author), null, {
        type: 'retrospective',
        id: Number(row.id),
        label: `Retrospective for #${row.number} ${row.name}`,
      });
    }
    for (const row of this.#db
      .prepare(
        `SELECT a.id, a.text, a.created_by AS createdBy, a.created_at AS createdAt, a.updated_at AS updatedAt
         FROM sprint_retro_actions a JOIN sprints s ON s.id = a.sprint_id
         JOIN registered_projects rp ON rp.id = s.project_id WHERE rp.name = ?`,
      )
      .all(project) as Row[]) {
      const target = { type: 'retro_action', id: Number(row.id), label: `Action: ${row.text}` };
      add(String(row.createdAt), 'retro_action_created', String(row.createdBy), null, target);
      if (row.updatedAt !== row.createdAt) {
        add(String(row.updatedAt), 'retro_action_updated', null, null, target);
      }
    }

    const taskEventKinds: Record<string, string> = {
      created: 'task_created',
      updated: 'task_updated',
      assigned: 'task_assigned',
      moved: 'task_moved',
      commented: 'task_commented',
    };
    for (const row of this.#db
      .prepare(
        `SELECT e.id, e.task_id AS taskId, t.title, e.ts, e.actor, e.actor_kind AS actorKind, e.kind
         FROM task_events e JOIN tasks t ON t.id = e.task_id
         JOIN registered_projects rp ON rp.id = t.project_id WHERE rp.name = ?`,
      )
      .all(project) as Row[]) {
      const kind = taskEventKinds[String(row.kind)];
      if (kind === undefined) continue;
      add(String(row.ts), kind, String(row.actor), String(row.actorKind), {
        type: 'task',
        id: Number(row.taskId),
        label: `#${row.taskId} ${row.title}`,
      });
    }

    for (const row of this.#db
      .prepare(
        `SELECT a.id, a.task_id AS taskId, t.title, a.decision, a.ts, a.actor, a.actor_kind AS actorKind
         FROM task_approvals a JOIN tasks t ON t.id = a.task_id
         JOIN registered_projects rp ON rp.id = t.project_id
         WHERE rp.name = ? AND a.decision <> 'bypass'`,
      )
      .all(project) as Row[]) {
      add(String(row.ts), 'approval_decided', String(row.actor), String(row.actorKind), {
        type: 'task',
        id: Number(row.taskId),
        label: `#${row.taskId} ${row.title} (${row.decision})`,
      });
    }

    for (const row of this.#db
      .prepare(
        `SELECT a.id, a.task_id AS taskId, t.title, a.authorized_at AS authorizedAt,
                a.authorized_by AS authorizedBy, a.terminal_kind AS terminalKind,
                a.terminal_at AS terminalAt, a.revoked_by AS revokedBy,
                ap.boss_actor AS consumedBy, ap.actor_kind AS consumedKind
         FROM task_bypass_authorizations a
         JOIN tasks t ON t.id = a.task_id
         JOIN registered_projects rp ON rp.id = t.project_id
         LEFT JOIN task_approvals ap ON ap.id = a.consumed_approval_id
         WHERE rp.name = ?`,
      )
      .all(project) as Row[]) {
      const target = { type: 'task', id: Number(row.taskId), label: `#${row.taskId} ${row.title}` };
      add(String(row.authorizedAt), 'bypass_authorized', String(row.authorizedBy), null, target);
      if (row.terminalKind === 'consumed') {
        add(
          (row.terminalAt as string | null) ?? null,
          'bypass_consumed',
          (row.consumedBy as string | null) ?? null,
          (row.consumedKind as string | null) ?? null,
          target,
        );
      } else if (row.terminalKind === 'revoked') {
        add((row.terminalAt as string | null) ?? null, 'bypass_revoked', String(row.revokedBy), null, target);
      } else if (row.terminalKind === 'superseded') {
        add((row.terminalAt as string | null) ?? null, 'bypass_superseded', null, null, target);
      }
    }

    entries.sort((a, b) => (a.ts === b.ts ? a.kind.localeCompare(b.kind) : b.ts.localeCompare(a.ts)));
    return entries.slice(0, ACTIVITY_LIMIT);
  }
}
