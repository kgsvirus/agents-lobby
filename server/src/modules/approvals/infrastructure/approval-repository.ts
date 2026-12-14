// Approvals infrastructure - prepared statements over the shared better-sqlite3
// handle (modules/approvals/infrastructure). The service owns BEGIN IMMEDIATE.
import type Database from 'better-sqlite3';
import type { Capability } from '../../tasks/domain/capabilities.js';
import type {
  ApprovalRecord,
  ApprovalTask,
  AuthorizationRecord,
} from '../domain/approval.js';
import type { ApprovalStore, NewApproval, NewAuthorization } from '../application/ports.js';

const APPROVAL_COLS = `id, task_id AS taskId, revision, implementation_ref AS implementationRef,
  implementation_ref_norm AS implementationRefNorm, decision, bypass_kind AS bypassKind,
  bypass_authorization_id AS bypassAuthorizationId, human_authorizer AS humanAuthorizer,
  boss_actor AS bossActor, overridden_approval_id AS overriddenApprovalId,
  verdict_id AS verdictId, actor, actor_kind AS actorKind, body, ts`;

const AUTH_COLS = `id, task_id AS taskId, revision, implementation_ref AS implementationRef,
  implementation_ref_norm AS implementationRefNorm, authorized_boss AS authorizedBoss, reason,
  authorized_by AS authorizedBy, authorized_at AS authorizedAt, expires_at AS expiresAt,
  terminal_kind AS terminalKind, terminal_at AS terminalAt,
  consumed_approval_id AS consumedApprovalId, revoked_by AS revokedBy`;

const DB_NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

export class ApprovalRepository implements ApprovalStore {
  readonly #db: Database.Database;
  readonly #taskStmt: Database.Statement;
  readonly #pairStmt: Database.Statement;
  readonly #overallStmt: Database.Statement;
  readonly #approvalsStmt: Database.Statement;
  readonly #authorizationsStmt: Database.Statement;
  readonly #authorizationStmt: Database.Statement;
  readonly #liveStmt: Database.Statement;
  readonly #insertApprovalStmt: Database.Statement;
  readonly #insertAuthorizationStmt: Database.Statement;
  readonly #supersedeStmt: Database.Statement;
  readonly #consumeStmt: Database.Statement;
  readonly #revokeStmt: Database.Statement;
  readonly #rolesStmt: Database.Statement;
  readonly #nowStmt: Database.Statement;

  constructor(db: Database.Database) {
    this.#db = db;
    this.#taskStmt = db.prepare(
      `SELECT t.id, t.project_id AS projectId, rp.name AS project, t.revision,
              t.implementation_ref AS implementationRef,
              t.implementation_ref_norm AS implementationRefNorm,
              t.assignee, t.created_by AS createdBy, t.status
       FROM tasks t JOIN registered_projects rp ON rp.id = t.project_id
       WHERE t.id = ?`,
    );
    this.#pairStmt = db.prepare(
      `SELECT ${APPROVAL_COLS} FROM task_approvals
       WHERE task_id = ? AND revision = ? AND implementation_ref_norm = ?
       ORDER BY id DESC LIMIT 1`,
    );
    this.#overallStmt = db.prepare(
      `SELECT ${APPROVAL_COLS} FROM task_approvals WHERE task_id = ? ORDER BY id DESC LIMIT 1`,
    );
    this.#approvalsStmt = db.prepare(
      `SELECT ${APPROVAL_COLS} FROM task_approvals WHERE task_id = ? ORDER BY id ASC`,
    );
    this.#authorizationsStmt = db.prepare(
      `SELECT ${AUTH_COLS} FROM task_bypass_authorizations WHERE task_id = ? ORDER BY id ASC`,
    );
    this.#authorizationStmt = db.prepare(
      `SELECT ${AUTH_COLS} FROM task_bypass_authorizations WHERE id = ?`,
    );
    this.#liveStmt = db.prepare(
      `SELECT ${AUTH_COLS} FROM task_bypass_authorizations
       WHERE task_id = ? AND revision = ? AND implementation_ref_norm = ? AND terminal_kind IS NULL
       ORDER BY id DESC LIMIT 1`,
    );
    this.#insertApprovalStmt = db.prepare(
      `INSERT INTO task_approvals
        (task_id, revision, implementation_ref, implementation_ref_norm, decision, bypass_kind,
         bypass_authorization_id, human_authorizer, boss_actor, overridden_approval_id,
         verdict_id, actor, actor_kind, body, ts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${DB_NOW})`,
    );
    this.#insertAuthorizationStmt = db.prepare(
      `INSERT INTO task_bypass_authorizations
        (task_id, revision, implementation_ref, implementation_ref_norm, authorized_boss, reason,
         authorized_by, authorized_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    this.#supersedeStmt = db.prepare(
      `UPDATE task_bypass_authorizations
       SET terminal_kind = 'superseded', terminal_at = ${DB_NOW}
       WHERE id = ? AND terminal_kind IS NULL AND expires_at <= ${DB_NOW}`,
    );
    this.#consumeStmt = db.prepare(
      `UPDATE task_bypass_authorizations
       SET terminal_kind = 'consumed', terminal_at = ${DB_NOW}, consumed_approval_id = ?
       WHERE id = ? AND task_id = ? AND revision = ? AND implementation_ref_norm = ?
         AND terminal_kind IS NULL AND expires_at > ${DB_NOW} AND authorized_boss = ?`,
    );
    this.#revokeStmt = db.prepare(
      `UPDATE task_bypass_authorizations
       SET terminal_kind = 'revoked', terminal_at = ${DB_NOW}, revoked_by = ?
       WHERE id = ? AND task_id = ? AND terminal_kind IS NULL`,
    );
    this.#rolesStmt = db.prepare('SELECT role, capability FROM role_permissions ORDER BY rowid');
    this.#nowStmt = db.prepare(`SELECT ${DB_NOW} AS now`);
  }

  transaction<T>(fn: () => T): T {
    return this.#db.transaction(fn).immediate();
  }

  now(): string {
    return (this.#nowStmt.get() as { now: string }).now;
  }

  task(id: number): ApprovalTask | null {
    return (this.#taskStmt.get(id) as ApprovalTask | undefined) ?? null;
  }

  latestForPair(
    taskId: number,
    revision: number,
    implementationRefNorm: string,
  ): ApprovalRecord | null {
    return (
      (this.#pairStmt.get(taskId, revision, implementationRefNorm) as ApprovalRecord | undefined) ??
      null
    );
  }

  latestOverall(taskId: number): ApprovalRecord | null {
    return (this.#overallStmt.get(taskId) as ApprovalRecord | undefined) ?? null;
  }

  approvalsOf(taskId: number): ApprovalRecord[] {
    return this.#approvalsStmt.all(taskId) as ApprovalRecord[];
  }

  authorizationsOf(taskId: number): AuthorizationRecord[] {
    return this.#authorizationsStmt.all(taskId) as AuthorizationRecord[];
  }

  findAuthorization(id: number): AuthorizationRecord | null {
    return (this.#authorizationStmt.get(id) as AuthorizationRecord | undefined) ?? null;
  }

  latestLiveAuthorization(
    taskId: number,
    revision: number,
    implementationRefNorm: string,
  ): AuthorizationRecord | null {
    return (
      (this.#liveStmt.get(taskId, revision, implementationRefNorm) as
        | AuthorizationRecord
        | undefined) ?? null
    );
  }

  insertApproval(input: NewApproval): ApprovalRecord {
    const created = this.#insertApprovalStmt.run(
      input.taskId,
      input.revision,
      input.implementationRef,
      input.implementationRefNorm,
      input.decision,
      input.bypassKind,
      input.bypassAuthorizationId,
      input.humanAuthorizer,
      input.bossActor,
      input.overriddenApprovalId,
      input.verdictId,
      input.actor,
      input.actorKind,
      input.body,
    );
    return this.#db
      .prepare(`SELECT ${APPROVAL_COLS} FROM task_approvals WHERE id = ?`)
      .get(Number(created.lastInsertRowid)) as ApprovalRecord;
  }

  insertAuthorization(input: NewAuthorization): AuthorizationRecord {
    const created = this.#insertAuthorizationStmt.run(
      input.taskId,
      input.revision,
      input.implementationRef,
      input.implementationRefNorm,
      input.authorizedBoss,
      input.reason,
      input.authorizedBy,
      input.authorizedAt,
      input.expiresAt,
    );
    return this.findAuthorization(Number(created.lastInsertRowid))!;
  }

  supersede(id: number): number {
    return this.#supersedeStmt.run(id).changes;
  }

  consumeAuthorization(input: {
    id: number;
    taskId: number;
    revision: number;
    implementationRefNorm: string;
    authorizedBoss: string;
    approvalId: number;
  }): number {
    return this.#consumeStmt.run(
      input.approvalId,
      input.id,
      input.taskId,
      input.revision,
      input.implementationRefNorm,
      input.authorizedBoss,
    ).changes;
  }

  revokeAuthorization(input: { id: number; taskId: number; revokedBy: string }): number {
    return this.#revokeStmt.run(input.revokedBy, input.id, input.taskId).changes;
  }

  roles(): Record<string, readonly Capability[]> {
    const out = Object.create(null) as Record<string, Capability[]>;
    for (const row of this.#rolesStmt.all() as Array<{ role: string; capability: string }>) {
      (out[row.role] ??= []).push(row.capability as Capability);
    }
    return out;
  }
}
