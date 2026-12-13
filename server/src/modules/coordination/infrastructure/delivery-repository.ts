import type Database from 'better-sqlite3';
import { AppError } from '../../../shared/errors/index.js';
import {
  deliveryKey,
  projectDeliveryState,
  requiresReason,
  resolutionAuthorization,
  resolutionOutcome,
  type Confidence,
  type DeadCause,
  type EvidenceSource,
  type TransportState,
} from '../domain/delivery.js';
import type {
  AttemptRow,
  CancelCreatedInput,
  ClaimOptions,
  DeliveryRepository,
  DeliveryRow,
  ExpiredLease,
  NewDelivery,
  RecoverExpiredLeaseInput,
  RequeueInput,
  ResolveInput,
  ResolutionRow,
} from '../application/ports.js';

type Raw = Record<string, unknown>;

function mapDelivery(row: Raw): DeliveryRow {
  return {
    id: Number(row.id),
    deliveryKey: String(row.delivery_key),
    messageId: row.message_id === null ? null : Number(row.message_id),
    sender: String(row.sender),
    recipient: String(row.recipient),
    recipientSession: (row.recipient_session as string | null) ?? null,
    channel: row.channel as DeliveryRow['channel'],
    project: (row.project as string | null) ?? null,
    taskId: row.task_id === null ? null : Number(row.task_id),
    taskTitle: (row.task_title as string | null) ?? null,
    round: row.round === null ? null : Number(row.round),
    kind: String(row.kind),
    correlationKey: (row.correlation_key as string | null) ?? null,
    correlationState: String(row.correlation_state),
    correlationConfidence: (row.correlation_confidence as Confidence | null) ?? null,
    transportState: row.transport_state as TransportState,
    transportConfidence: row.transport_confidence as Confidence,
    processingState: String(row.processing_state),
    processingConfidence: (row.processing_confidence as Confidence | null) ?? null,
    ackState: String(row.ack_state),
    ackConfidence: (row.ack_confidence as Confidence | null) ?? null,
    claimedAt: (row.claimed_at as string | null) ?? null,
    claimedBy: (row.claimed_by as string | null) ?? null,
    leaseExpiresAt: (row.lease_expires_at as string | null) ?? null,
    lastAttemptAt: (row.last_attempt_at as string | null) ?? null,
    attemptGeneration: Number(row.attempt_generation),
    artifactPath: (row.artifact_path as string | null) ?? null,
    artifactVersion: (row.artifact_version as string | null) ?? null,
    attempts: Number(row.attempts),
    nextAttemptAt: (row.next_attempt_at as string | null) ?? null,
    lastError: (row.last_error as string | null) ?? null,
    deadCause: (row.dead_cause as DeadCause | null) ?? null,
    unknownSince: (row.unknown_since as string | null) ?? null,
    acceptedAt: (row.accepted_at as string | null) ?? null,
    inboxAt: (row.inbox_at as string | null) ?? null,
    processingAt: (row.processing_at as string | null) ?? null,
    processingEndedAt: (row.processing_ended_at as string | null) ?? null,
    ackedAt: (row.acked_at as string | null) ?? null,
    expiresAt: (row.expires_at as string | null) ?? null,
    cancelledBy: (row.cancelled_by as string | null) ?? null,
    cancelReason: (row.cancel_reason as string | null) ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapAttempt(row: Raw): AttemptRow {
  return {
    id: Number(row.id),
    deliveryId: Number(row.delivery_id),
    generation: Number(row.generation),
    attemptNo: Number(row.attempt_no),
    worker: String(row.worker),
    claimedAt: String(row.claimed_at),
    leaseExpiresAt: String(row.lease_expires_at),
    result: String(row.result),
    error: (row.error as string | null) ?? null,
    createdAt: String(row.created_at),
  };
}

function mapResolution(row: Raw): ResolutionRow {
  return {
    id: Number(row.id),
    deliveryId: Number(row.delivery_id),
    kind: String(row.kind),
    actor: String(row.actor),
    actorKind: String(row.actor_kind),
    authorization: String(row.authorization),
    evidenceSource: (row.evidence_source as EvidenceSource | null) ?? null,
    evidenceRef: (row.evidence_ref as string | null) ?? null,
    reason: String(row.reason),
    previousState: row.previous_state as TransportState,
    newState: row.new_state as TransportState,
    generation: Number(row.generation),
    createdAt: String(row.created_at),
  };
}

function addMs(iso: string, ms: number): string {
  return new Date(Date.parse(iso) + ms).toISOString();
}

/** One group member refused its conditional write, so the group writes nothing. */
class GroupRefused extends Error {}

export class CoordinationDeliveryRepository implements DeliveryRepository {
  readonly #db: Database.Database;

  constructor(db: Database.Database) {
    this.#db = db;
  }

  #raw(id: number): Raw | undefined {
    return this.#db.prepare('SELECT * FROM coordination_deliveries WHERE id = ?').get(id) as Raw | undefined;
  }

  insert(input: NewDelivery): DeliveryRow {
    const now = input.now ?? new Date().toISOString();
    const row: Record<string, unknown> = {
      delivery_key: input.deliveryKey,
      message_id: input.messageId ?? null,
      sender: input.sender,
      recipient: input.recipient,
      recipient_session: input.recipientSession ?? null,
      channel: input.channel,
      project: input.project ?? null,
      task_id: input.taskId ?? null,
      task_title: input.taskTitle ?? null,
      round: input.round ?? null,
      kind: input.kind,
      correlation_key: input.correlationKey ?? null,
      correlation_state: input.correlationState ?? 'unmatched',
      correlation_confidence: input.correlationConfidence ?? null,
      transport_state: input.transportState ?? 'created',
      transport_confidence: input.transportConfidence,
      processing_state: input.processingState ?? 'none',
      processing_confidence: input.processingConfidence ?? null,
      ack_state: input.ackState ?? 'not_required',
      ack_confidence: input.ackConfidence ?? null,
      claimed_at: null,
      claimed_by: null,
      lease_expires_at: null,
      last_attempt_at: null,
      attempt_generation: 1,
      artifact_path: null,
      artifact_version: null,
      attempts: 0,
      next_attempt_at: null,
      last_error: null,
      dead_cause: input.deadCause ?? null,
      unknown_since: input.unknownSince ?? null,
      accepted_at: input.transportState === 'accepted' || input.transportState === 'inbox' ? now : null,
      inbox_at: input.transportState === 'inbox' ? now : null,
      processing_at: null,
      processing_ended_at: null,
      acked_at: null,
      expires_at: null,
      created_at: now,
      updated_at: now,
    };
    if (input.transportState === 'outcome_unknown' && row.unknown_since === null) {
      row.unknown_since = now;
    }
    const cols = Object.keys(row);
    const info = this.#db
      .prepare(
        `INSERT INTO coordination_deliveries (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
      )
      .run(...cols.map((c) => row[c]));
    const created = this.#raw(Number(info.lastInsertRowid));
    if (created === undefined) throw new Error('delivery insert did not return a row');
    return mapDelivery(created);
  }

  findByKey(key: string): DeliveryRow | null {
    const row = this.#db.prepare('SELECT * FROM coordination_deliveries WHERE delivery_key = ?').get(key) as Raw | undefined;
    return row === undefined ? null : mapDelivery(row);
  }

  findById(id: number): DeliveryRow | null {
    const row = this.#raw(id);
    return row === undefined ? null : mapDelivery(row);
  }

  claim(id: number, options: ClaimOptions): DeliveryRow | null {
    return this.#db.transaction(() => {
      const now = options.now;
      const lease = addMs(now, options.leaseMs);
      const info = this.#db
        .prepare(
          `UPDATE coordination_deliveries
           SET transport_state = 'sending', claimed_at = ?, claimed_by = ?, lease_expires_at = ?,
               last_attempt_at = ?, attempts = attempts + 1, updated_at = ?
           WHERE id = ? AND transport_state = 'created' AND attempt_generation = ?`,
        )
        .run(now, options.worker, lease, now, now, id, this.#raw(id)?.attempt_generation ?? -1);
      if (info.changes === 0) return null;
      const row = this.#raw(id);
      if (row === undefined) return null;
      const mapped = mapDelivery(row);
      this.#db
        .prepare(
          `INSERT INTO coordination_delivery_attempts
             (delivery_id, generation, attempt_no, worker, claimed_at, lease_expires_at, result, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'sending', ?)`,
        )
        .run(id, mapped.attemptGeneration, mapped.attempts, options.worker, now, lease, now);
      return mapped;
    })();
  }

  recordResult(
    id: number,
    generation: number,
    state: 'accepted' | 'failed' | 'outcome_unknown',
    options: { error?: string | null; now: string },
  ): DeliveryRow | null {
    return this.#db.transaction(() => {
      const now = options.now;
      const unknownSince = state === 'outcome_unknown' ? now : null;
      const acceptedAt = state === 'accepted' ? now : null;
      const confidence = state === 'outcome_unknown' ? 'estimated' : 'observed';
      const info = this.#db
        .prepare(
          `UPDATE coordination_deliveries
           SET transport_state = ?, transport_confidence = ?, unknown_since = ?,
               accepted_at = COALESCE(?, accepted_at), last_error = ?, updated_at = ?
           WHERE id = ? AND attempt_generation = ? AND transport_state = 'sending'`,
        )
        .run(state, confidence, unknownSince, acceptedAt, options.error ?? null, now, id, generation);
      if (info.changes === 0) return null;
      const row = this.#raw(id);
      if (row === undefined) return null;
      const mapped = mapDelivery(row);
      this.#db
        .prepare(
          `UPDATE coordination_delivery_attempts SET result = ?, error = ?
           WHERE delivery_id = ? AND generation = ? AND attempt_no = ?`,
        )
        .run(state, options.error ?? null, id, generation, mapped.attempts);
      return mapped;
    })();
  }

  expireLeases(now: string, generation: number): number {    const info = this.#db
      .prepare(
        `UPDATE coordination_deliveries
         SET transport_state = 'outcome_unknown', transport_confidence = 'estimated',
             unknown_since = ?, updated_at = ?
         WHERE transport_state = 'sending' AND lease_expires_at <= ? AND unknown_since IS NULL
           AND attempt_generation = ?`,
      )
      .run(now, now, now, generation);
    return info.changes;
  }

  listExpiredLeases(now: string, limit: number): ExpiredLease[] {
    return (
      this.#db
        .prepare(
          `SELECT id, attempt_generation AS attemptGeneration, attempts AS attemptNo,
                  claimed_by AS claimedBy, lease_expires_at AS leaseExpiresAt
           FROM coordination_deliveries
           WHERE transport_state = 'sending' AND lease_expires_at <= ? AND claimed_by IS NOT NULL
           ORDER BY lease_expires_at, id
           LIMIT ?`,
        )
        .all(now, limit) as ExpiredLease[]
    );
  }

  /**
   * D9: one transaction for the delivery update and the stale-attempt mark. The
   * fence names the exact claim read by listExpiredLeases, so a row re-claimed or
   * requeued in between matches nothing.
   */
  recoverExpiredLease(input: RecoverExpiredLeaseInput): DeliveryRow | null {
    return this.#db.transaction(() => {
      const info = this.#db
        .prepare(
          `UPDATE coordination_deliveries
           SET transport_state = 'outcome_unknown', transport_confidence = 'estimated',
               unknown_since = ?, updated_at = ?
           WHERE id = ? AND attempt_generation = ? AND attempts = ? AND claimed_by = ?
             AND transport_state = 'sending' AND lease_expires_at <= ?`,
        )
        .run(
          input.now,
          input.now,
          input.id,
          input.generation,
          input.attemptNo,
          input.claimedBy,
          input.now,
        );
      if (info.changes === 0) return null;
      this.recordStaleAttempt(
        input.id,
        input.generation,
        input.attemptNo,
        input.claimedBy,
        'lease_expired',
        input.now,
      );
      return this.findById(input.id);
    })();
  }

  resolve(id: number, input: ResolveInput): DeliveryRow {
    return this.#db.transaction(() => {
      const row = this.#raw(id);
      if (row === undefined) throw new AppError(404, 'delivery_not_found', `delivery ${id} not found`);
      const current = mapDelivery(row);
      if (current.transportState !== 'outcome_unknown') {
        throw new AppError(409, 'not_resolvable', 'only outcome_unknown can be resolved');
      }
      const outcome = resolutionOutcome(input.resolution, input.evidenceSource);
      if (outcome === null) {
        throw new AppError(400, 'validation_error', 'invalid resolution and evidence combination');
      }
      const reason = input.reason.trim();
      if (requiresReason(input.resolution) && reason === '') {
        throw new AppError(400, 'validation_error', 'a reason is required for this resolution');
      }
      const mode = resolutionAuthorization(input.resolution, input.evidenceSource);
      const human = input.actorKind === 'human' && input.authorization === 'human';
      const automatic = input.actorKind === 'system' && input.authorization === 'automatic';
      if (mode === 'human' && !human) {
        throw new AppError(403, 'human_only', 'this resolution requires a human decision');
      }
      if (mode === 'human_or_automatic' && !human && !automatic) {
        throw new AppError(403, 'human_only', 'this resolution requires a human or automatic system decision');
      }
      let next = outcome.state;
      let deadCause: DeadCause | null = null;
      if (input.resolution === 'failed' && outcome.state === 'failed' && current.attempts >= 2) {
        next = 'dead';
        deadCause = 'attempt_cap';
      } else if (input.resolution === 'dead') {
        deadCause = 'human_no_evidence';
      }
      const unknownSince = next === 'outcome_unknown' ? (current.unknownSince ?? input.now) : null;
      const acceptedAt =
        next === 'accepted' || next === 'inbox' ? (current.acceptedAt ?? input.now) : current.acceptedAt;
      const inboxAt = next === 'inbox' ? (current.inboxAt ?? input.now) : current.inboxAt;
      const info = this.#db
        .prepare(
          `UPDATE coordination_deliveries
           SET transport_state = ?, transport_confidence = ?, unknown_since = ?, dead_cause = ?,
               accepted_at = ?, inbox_at = ?, updated_at = ?
           WHERE id = ? AND transport_state = 'outcome_unknown'`,
        )
        .run(next, outcome.confidence, unknownSince, deadCause, acceptedAt, inboxAt, input.now, id);
      if (info.changes === 0) throw new AppError(409, 'not_resolvable', 'the delivery changed during resolution');
      this.#db
        .prepare(
          `INSERT INTO coordination_delivery_resolutions
             (delivery_id, kind, actor, actor_kind, authorization, evidence_source, evidence_ref,
              reason, previous_state, new_state, generation, created_at)
           VALUES (?, 'resolve', ?, ?, ?, ?, ?, ?, 'outcome_unknown', ?, ?, ?)`,
        )
        .run(
          id,
          input.actor,
          input.actorKind,
          input.authorization,
          input.evidenceSource,
          input.evidenceRef ?? null,
          reason,
          next,
          current.attemptGeneration,
          input.now,
        );
      return mapDelivery(this.#raw(id) as Raw);
    })();
  }

  requeue(id: number, input: RequeueInput): DeliveryRow {
    return this.#db.transaction(() => {
      const row = this.#raw(id);
      if (row === undefined) throw new AppError(404, 'delivery_not_found', `delivery ${id} not found`);
      const current = mapDelivery(row);
      if (current.transportState === 'sending') {
        throw new AppError(409, 'claim_active', 'the delivery has an active claim');
      }
      if (!['dead', 'outcome_unknown', 'expired', 'failed'].includes(current.transportState)) {
        throw new AppError(409, 'not_requeueable', `the delivery is ${current.transportState}`);
      }
      const reason = input.reason.trim();
      if (reason === '') throw new AppError(400, 'validation_error', 'a reason is required');
      const nextGeneration = current.attemptGeneration + 1;
      this.#db
        .prepare(
          `UPDATE coordination_deliveries
           SET transport_state = 'created', transport_confidence = 'observed',
               claimed_at = NULL, claimed_by = NULL, lease_expires_at = NULL,
               accepted_at = NULL, inbox_at = NULL,
               attempts = 0, dead_cause = NULL, unknown_since = NULL,
               next_attempt_at = NULL, last_error = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .run(input.now, id);
      this.#db
        .prepare(
          `INSERT INTO coordination_delivery_resolutions
             (delivery_id, kind, actor, actor_kind, authorization, evidence_source, evidence_ref,
              reason, previous_state, new_state, generation, created_at)
           VALUES (?, 'requeue', ?, 'human', 'human', NULL, NULL, ?, ?, 'created', ?, ?)`,
        )
        .run(id, input.actor, reason, current.transportState, nextGeneration, input.now);
      this.#db
        .prepare('UPDATE coordination_deliveries SET attempt_generation = ? WHERE id = ?')
        .run(nextGeneration, id);
      return mapDelivery(this.#raw(id) as Raw);
    })();
  }

  recordStaleAttempt(
    id: number,
    generation: number,
    attemptNo: number,
    worker: string,
    error: string,
    now: string,
  ): boolean {
    const info = this.#db
      .prepare(
        `UPDATE coordination_delivery_attempts SET result = 'stale', error = ?
         WHERE delivery_id = ? AND generation = ? AND attempt_no = ?`,
      )
      .run(`${worker}: ${error}`, id, generation, attemptNo);
    if (info.changes === 0) {
      console.warn(`[coordination] stale attempt row missing: delivery=${id} generation=${generation} attempt=${attemptNo} at=${now}`);
      return false;
    }
    return true;
  }

  touch(id: number, options: { lastError?: string | null; now: string }): void {
    this.#db
      .prepare('UPDATE coordination_deliveries SET last_error = ?, updated_at = ? WHERE id = ?')
      .run(options.lastError ?? null, options.now, id);
  }

  refreshMessageProjection(messageId: number, options: { noIntended?: boolean } = {}): number {
    const rows = this.#db
      .prepare('SELECT transport_state FROM coordination_deliveries WHERE message_id = ?')
      .all(messageId) as Array<{ transport_state: TransportState }>;
    const message = this.#db.prepare('SELECT delivery_state FROM messages WHERE id = ?').get(messageId) as
      | { delivery_state: number }
      | undefined;
    if (message === undefined) return 0;
    if (rows.length === 0) {
      // A missing-row message is not zero-intended; reconciliation owns it.
      // The send path passes noIntended only when there truly are no recipients.
      if (options.noIntended !== true) return message.delivery_state;
      this.#db.prepare('UPDATE messages SET delivery_state = 2 WHERE id = ?').run(messageId);
      return 2;
    }
    const next = projectDeliveryState(
      rows.map((r) => r.transport_state),
      message.delivery_state,
    );
    if (next !== message.delivery_state) {
      this.#db.prepare('UPDATE messages SET delivery_state = ? WHERE id = ?').run(next, messageId);
    }
    return next;
  }

  listAttempts(id: number): AttemptRow[] {
    return (
      this.#db
        .prepare('SELECT * FROM coordination_delivery_attempts WHERE delivery_id = ? ORDER BY id')
        .all(id) as Raw[]
    ).map(mapAttempt);
  }

  listResolutions(id: number): ResolutionRow[] {
    return (
      this.#db
        .prepare('SELECT * FROM coordination_delivery_resolutions WHERE delivery_id = ? ORDER BY id')
        .all(id) as Raw[]
    ).map(mapResolution);
  }

  listByMessage(messageId: number): DeliveryRow[] {
    return (
      this.#db
        .prepare('SELECT * FROM coordination_deliveries WHERE message_id = ? ORDER BY id')
        .all(messageId) as Raw[]
    ).map(mapDelivery);
  }

  deliveryKeysByMessage(): Map<number, string[]> {
    const rows = this.#db
      .prepare(
        `SELECT message_id, delivery_key FROM coordination_deliveries
         WHERE message_id IS NOT NULL ORDER BY message_id, id`,
      )
      .all() as Array<{ message_id: number; delivery_key: string }>;
    const grouped = new Map<number, string[]>();
    for (const row of rows) {
      const keys = grouped.get(row.message_id);
      if (keys === undefined) grouped.set(row.message_id, [row.delivery_key]);
      else keys.push(row.delivery_key);
    }
    return grouped;
  }

  refreshAllMessageProjections(): void {
    // Same formula as projectDeliveryState, aggregated per message in one pass.
    this.#db
      .prepare(
        `WITH agg AS (
           SELECT message_id AS id, COUNT(*) AS total,
             SUM(CASE WHEN transport_state IN ('created','sending','outcome_unknown') THEN 1 ELSE 0 END) AS pending,
             SUM(CASE WHEN transport_state IN ('accepted','inbox','expired') THEN 1 ELSE 0 END) AS success,
             SUM(CASE WHEN transport_state IN ('failed','dead','cancelled','superseded') THEN 1 ELSE 0 END) AS non_success
           FROM coordination_deliveries WHERE message_id IS NOT NULL GROUP BY message_id
         ), next AS (
           SELECT m.id,
             CASE
               WHEN m.delivery_state = 1 THEN 1
               WHEN a.pending > 0 THEN 0
               WHEN a.success = a.total THEN 1
               WHEN a.non_success = a.total THEN 2
               ELSE 3
             END AS next_state
           FROM messages m JOIN agg a ON a.id = m.id
         )
         UPDATE messages SET delivery_state = next.next_state
         FROM next
         WHERE messages.id = next.id AND next.next_state != messages.delivery_state`,
      )
      .run();
  }

  findByCorrelationKey(key: string): DeliveryRow[] {
    return (
      this.#db
        .prepare(
          `SELECT * FROM coordination_deliveries
           WHERE correlation_key = ? AND transport_state IN ('accepted','expired') AND inbox_at IS NULL
           ORDER BY id`,
        )
        .all(key) as Raw[]
    ).map(mapDelivery);
  }

  reconciliationCandidates(): DeliveryRow[] {
    return (
      this.#db
        .prepare(
          `SELECT * FROM coordination_deliveries
           WHERE transport_state IN ('accepted','expired') AND inbox_at IS NULL
             AND correlation_state NOT IN ('matched','ambiguous')
           ORDER BY id`,
        )
        .all() as Raw[]
    ).map(mapDelivery);
  }

  markCorrelation(
    id: number,
    generation: number,
    state: string,
    confidence: 'observed' | 'estimated',
  ): DeliveryRow | null {
    // The target state and confidence are part of the predicate: a settled row
    // matches nothing, so no timestamp is rewritten and no event can follow.
    const info = this.#db
      .prepare(
        `UPDATE coordination_deliveries
         SET correlation_state = ?, correlation_confidence = ?, updated_at = ?
         WHERE id = ? AND attempt_generation = ?
           AND transport_state IN ('accepted','expired') AND inbox_at IS NULL
           AND (correlation_state IS NOT ? OR correlation_confidence IS NOT ?)`,
      )
      .run(state, confidence, new Date().toISOString(), id, generation, state, confidence);
    return info.changes === 0 ? null : this.findById(id);
  }

  /**
   * D13: one transaction per ambiguity group. A member that no longer satisfies
   * its conditional write refuses the whole group, so no partial group is ever
   * left behind for a later sweep to match on incomplete evidence.
   */
  markCorrelationGroup(
    members: readonly { id: number; generation: number }[],
    state: string,
    confidence: 'observed' | 'estimated',
  ): DeliveryRow[] {
    try {
      return this.#db
        .transaction(() => {
          const changed: DeliveryRow[] = [];
          for (const member of members) {
            const row = this.markCorrelation(member.id, member.generation, state, confidence);
            if (row === null) throw new GroupRefused();
            changed.push(row);
          }
          return changed;
        })
        .immediate();
    } catch (err) {
      if (err instanceof GroupRefused) return [];
      throw err;
    }
  }

  cancelCreated(id: number, input: CancelCreatedInput): DeliveryRow | null {    // One conditional update: `created` and the generation are the whole fence,
    // so a claim that wins first leaves this matching zero rows (CN-05, CN-08).
    const info = this.#db
      .prepare(
        `UPDATE coordination_deliveries
         SET transport_state = 'cancelled', cancelled_by = ?, cancel_reason = ?, updated_at = ?
         WHERE id = ? AND transport_state = 'created' AND attempt_generation = ?`,
      )
      .run(input.actor, input.reason, input.now, id, input.generation);
    return info.changes === 0 ? null : this.findById(id);
  }

  listByState(state: string, afterId: number, limit: number): DeliveryRow[] {
    return (
      this.#db
        .prepare(
          `SELECT * FROM coordination_deliveries
           WHERE transport_state = ? AND id > ?
           ORDER BY id
           LIMIT ?`,
        )
        .all(state, afterId, limit) as Raw[]
    ).map(mapDelivery);
  }

  markInbox(id: number, generation: number, evidenceRef: string, now: string): DeliveryRow | null {    void evidenceRef;
    const info = this.#db
      .prepare(
        `UPDATE coordination_deliveries
         SET transport_state = 'inbox', transport_confidence = 'observed',
             inbox_at = ?, correlation_state = 'matched', correlation_confidence = 'observed',
             last_error = NULL, updated_at = ?
         WHERE id = ? AND attempt_generation = ?
           AND transport_state IN ('accepted','expired') AND inbox_at IS NULL`,
      )
      .run(now, now, id, generation);
    if (info.changes === 0) return null;
    return this.findById(id);
  }

  setCorrelationKey(id: number, generation: number, key: string): DeliveryRow | null {
    const info = this.#db
      .prepare(
        `UPDATE coordination_deliveries SET correlation_key = ?, updated_at = ?
         WHERE id = ? AND attempt_generation = ? AND correlation_key IS NULL`,
      )
      .run(key, new Date().toISOString(), id, generation);
    return info.changes === 0 ? null : this.findById(id);
  }

  pendingForSession(sessionId: string): DeliveryRow[] {
    return (
      this.#db
        .prepare(
          `SELECT * FROM coordination_deliveries
           WHERE recipient_session = ? AND inbox_at IS NULL
             AND transport_state IN ('created','sending','accepted','outcome_unknown','expired')
           ORDER BY id`,
        )
        .all(sessionId) as Raw[]
    ).map(mapDelivery);
  }
}

export { deliveryKey };
