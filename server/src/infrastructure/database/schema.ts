// Baseline schema (Phase 2) - reproduces the EXISTING legacy tables exactly
// (store.mjs:7-15 / assessment §5: columns are sender/receiver/body, NOT from/to -
// the `from`/`to`/`text` names are wire aliases only), plus the adjudicated
// `events` table: one shared monotonic sequence used as the single
// `Last-Event-ID` cursor for ALL SSE event types (assessment §7).
import { check, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

export const messages = sqliteTable(
  'messages',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    ts: text('ts').notNull(),
    sender: text('sender').notNull(),
    receiver: text('receiver'),
    body: text('body').notNull(),
    sessionId: text('session_id'),
    // Peer-messaging columns (PT-2). `message_id` is the client-supplied
    // idempotency key: unique, so a retried peer send cannot archive twice.
    messageId: text('message_id'),
    // Armed by a peer `/send`: the sender's own turn transcript must not be
    // archived as a second message. Cleared on that session's next inbound.
    captureSuppressed: integer('capture_suppressed', { mode: 'boolean' }).notNull().default(false),
    // 0 = queued but not confirmed delivered, 1 = delivered or legacy row,
    // 2 = startup reconciliation retried it and gave up (once, ever).
    deliveryState: integer('delivery_state').notNull().default(1),
  },
  (table) => [
    index('idx_msg_receiver').on(table.receiver, table.id),
    index('idx_msg_sender').on(table.sender, table.id),
    // Idempotency is SENDER-SCOPED: keys are client chosen, so the pair is the
    // identity of a logical send, never a global name one agent could squat.
    uniqueIndex('idx_msg_message_id').on(table.messageId, table.sender),
  ],
);

// Nullability note: the legacy DDL is `consumer TEXT PRIMARY KEY` - SQLite
// allows NULL in a non-integer PK on a rowid table, and pragma table_info
// reports notnull=0. Drizzle adds NOT NULL for INLINE .primaryKey() fields,
// so the PK is declared at TABLE level instead, which emits `PRIMARY KEY
// (`consumer`)` with the column left nullable - matching legacy exactly.
export const bookmarks = sqliteTable(
  'bookmarks',
  {
    consumer: text('consumer'),
    lastSeenId: integer('last_seen_id').notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.consumer] })],
);

// The single SSE cursor: every published event gets an id from this one
// AUTOINCREMENT sequence regardless of type, so a status event can never
// permanently skip a later message during Last-Event-ID replay.
export const events = sqliteTable('events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  type: text('type').notNull(),
  payload: text('payload').notNull(), // JSON
  ts: text('ts').notNull(),
});

// Phase 5 projects/agents mirror (decision 3 - read-only projection of
// agents.json, refreshed on every registry read; NO registry CRUD).
//
// `projects` is the agent → project grouping foundation. The bridge treats
// project as a PLAIN grouping string on agents (bridge.mjs:277-282 filters
// `a.project === view.slice("project:".length)`; the dashboard aggregates
// client-side, bridge.mjs:288-290), so the table holds exactly that string -
// no id, no FK, no speculative columns. Rows are the DISTINCT agent project
// values in first-appearance order; the boss entry is NOT a project source
// (it never appears in the agents.json `agents` array or /api/agents).
export const projects = sqliteTable('projects', {
  name: text('name').primaryKey(),
});

// The human-registered board list: projects a human explicitly added, unlike
// the `projects` mirror above, which is a projection of agents.json. Kept
// separate so an agents-mirror refresh never touches registered rows.
export const registeredProjects = sqliteTable('registered_projects', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  path: text('path').notNull().unique(),
  createdAt: text('created_at').notNull(),
  createdBy: text('created_by').notNull(),
});

// `agents` mirrors the agents.json `agents` ENTRIES exactly ({name, project,
// session} - agents.example.json). The boss is NOT mirrored (it is not part of
// the `agents` array); it is read from agents.json itself on every registry
// read. ROWID-KEYED (no name PK - rebuilt additively in 0003): duplicate agent
// names are valid agents.json content (the bridge maps and serves every entry,
// bridge.mjs:258) - uniqueness is NOT enforced at the boundary, so the mirror
// must insert all of them. `ordinal` is the entry's index in the agents array
// and is the one column beyond the entry shape: the mirror serves
// GET /api/agents and the bridge's response preserves FILE order
// (bridge.mjs:258), which a db query can only reproduce with an order column.
export const agents = sqliteTable('agents', {
  name: text('name').notNull(),
  project: text('project').notNull(),
  session: text('session').notNull(),
  ordinal: integer('ordinal').notNull(),
});

export const tasks = sqliteTable(
  'tasks',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    // Storage identity is the registry row (0009). The wire still carries the
    // project NAME; the repository joins registered_projects for it. New
    // planning tables link to this same id.
    projectId: integer('project_id')
      .notNull()
      .references(() => registeredProjects.id, { onDelete: 'restrict' }),
    phase: integer('phase').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    assignee: text('assignee'),
    status: text('status').notNull(),
    tagId: integer('tag_id'),
    externalRef: text('external_ref'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_tasks_project_external_ref').on(table.projectId, table.externalRef),
  ],
);

export const taskDependencies = sqliteTable(
  'task_dependencies',
  {
    taskId: integer('task_id').notNull(),
    dependsOnTaskId: integer('depends_on_task_id').notNull(),
    gateStatus: text('gate_status').notNull().default('Done'),
  },
  (table) => [primaryKey({ columns: [table.taskId, table.dependsOnTaskId] })],
);

export const taskEvents = sqliteTable('task_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  taskId: integer('task_id').notNull(),
  actor: text('actor').notNull(),
  actorKind: text('actor_kind').notNull(),
  kind: text('kind').notNull(),
  field: text('field'),
  oldValue: text('old_value'),
  newValue: text('new_value'),
  body: text('body'),
  ts: text('ts').notNull(),
});

export const tags = sqliteTable('tags', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
});

export const rolePermissions = sqliteTable(
  'role_permissions',
  {
    role: text('role').notNull(),
    capability: text('capability').notNull(),
  },
  (table) => [primaryKey({ columns: [table.role, table.capability] })],
);

const CONFIDENCE_CHECK = "IN ('observed','estimated','reported')";
const CHANNEL_CHECK = "IN ('session','notice','archive')";
const TRANSPORT_CHECK =
  "IN ('created','sending','accepted','inbox','failed','outcome_unknown','expired','cancelled','superseded','dead')";
const PROCESSING_CHECK = "IN ('none','started','ended')";
const ACK_CHECK = "IN ('not_required','pending','acked','rejected')";
const CORRELATION_CHECK = "IN ('unmatched','matched','ambiguous','matched_normalized')";
const KIND_CHECK =
  "IN ('message','assignment','unblocked','approval_request','freeze','verdict_request','handoff','blocker','reminder','escalation','notice')";
const RESOLUTION_KIND_CHECK = "IN ('resolve','requeue')";
const ACTOR_KIND_CHECK = "IN ('human','coordinator','system')";
const AUTHORIZATION_CHECK = "IN ('human','automatic','coordinator')";
const EVIDENCE_CHECK =
  "IN ('inbox_event','session_row','port_refusal','human_investigation','no_evidence')";

export const coordinationDeliveries = sqliteTable(
  'coordination_deliveries',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    deliveryKey: text('delivery_key').notNull().unique(),
    messageId: integer('message_id').references(() => messages.id, { onDelete: 'set null' }),
    sender: text('sender').notNull(),
    recipient: text('recipient').notNull(),
    recipientSession: text('recipient_session'),
    channel: text('channel').notNull(),
    project: text('project'),
    taskId: integer('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    taskTitle: text('task_title'),
    round: integer('round'),
    kind: text('kind').notNull(),
    correlationKey: text('correlation_key'),
    correlationState: text('correlation_state').notNull().default('unmatched'),
    correlationConfidence: text('correlation_confidence'),
    transportState: text('transport_state').notNull(),
    transportConfidence: text('transport_confidence').notNull(),
    processingState: text('processing_state').notNull().default('none'),
    processingConfidence: text('processing_confidence'),
    ackState: text('ack_state').notNull().default('not_required'),
    ackConfidence: text('ack_confidence'),
    claimedAt: text('claimed_at'),
    claimedBy: text('claimed_by'),
    leaseExpiresAt: text('lease_expires_at'),
    lastAttemptAt: text('last_attempt_at'),
    attemptGeneration: integer('attempt_generation').notNull().default(1),
    artifactPath: text('artifact_path'),
    artifactVersion: text('artifact_version'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: text('next_attempt_at'),
    lastError: text('last_error'),
    deadCause: text('dead_cause'),
    unknownSince: text('unknown_since'),
    acceptedAt: text('accepted_at'),
    inboxAt: text('inbox_at'),
    processingAt: text('processing_at'),
    processingEndedAt: text('processing_ended_at'),
    ackedAt: text('acked_at'),
    expiresAt: text('expires_at'),
    cancelledBy: text('cancelled_by'),
    cancelReason: text('cancel_reason'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_coord_transport_next').on(table.transportState, table.nextAttemptAt),
    index('idx_coord_transport_lease').on(table.transportState, table.leaseExpiresAt),
    index('idx_coord_session_state').on(table.recipientSession, table.transportState),
    index('idx_coord_task').on(table.taskId),
    index('idx_coord_created').on(table.createdAt),
    index('idx_coord_ack_expires').on(table.ackState, table.expiresAt),
    index('idx_coord_correlation').on(table.correlationKey, table.transportState),
    index('idx_coord_unknown').on(table.transportState, table.unknownSince),
    check('chk_coord_channel', sql`${table.channel} ${sql.raw(CHANNEL_CHECK)}`),
    check('chk_coord_transport', sql`${table.transportState} ${sql.raw(TRANSPORT_CHECK)}`),
    check('chk_coord_transport_confidence', sql`${table.transportConfidence} ${sql.raw(CONFIDENCE_CHECK)}`),
    check('chk_coord_processing', sql`${table.processingState} ${sql.raw(PROCESSING_CHECK)}`),
    check(
      'chk_coord_processing_confidence',
      sql`${table.processingConfidence} IS NULL OR ${table.processingConfidence} ${sql.raw(CONFIDENCE_CHECK)}`,
    ),
    check('chk_coord_ack', sql`${table.ackState} ${sql.raw(ACK_CHECK)}`),
    check(
      'chk_coord_ack_confidence',
      sql`${table.ackConfidence} IS NULL OR ${table.ackConfidence} ${sql.raw(CONFIDENCE_CHECK)}`,
    ),
    check('chk_coord_correlation_state', sql`${table.correlationState} ${sql.raw(CORRELATION_CHECK)}`),
    check(
      'chk_coord_correlation_confidence',
      sql`${table.correlationConfidence} IS NULL OR ${table.correlationConfidence} ${sql.raw(CONFIDENCE_CHECK)}`,
    ),
    check('chk_coord_kind', sql`${table.kind} ${sql.raw(KIND_CHECK)}`),
    check(
      'chk_coord_dead_cause',
      sql`((${table.transportState} = 'dead' AND ${table.deadCause} IS NOT NULL AND ${table.deadCause} IN ('attempt_cap','human_no_evidence')) OR (${table.transportState} <> 'dead' AND ${table.deadCause} IS NULL))`,
    ),
    check(
      'chk_coord_unknown_since',
      sql`((${table.transportState} = 'outcome_unknown' AND ${table.unknownSince} IS NOT NULL) OR (${table.transportState} <> 'outcome_unknown' AND ${table.unknownSince} IS NULL))`,
    ),
  ],
);

export const coordinationDeliveryAttempts = sqliteTable(
  'coordination_delivery_attempts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    deliveryId: integer('delivery_id')
      .notNull()
      .references(() => coordinationDeliveries.id, { onDelete: 'cascade' }),
    generation: integer('generation').notNull(),
    attemptNo: integer('attempt_no').notNull(),
    worker: text('worker').notNull(),
    claimedAt: text('claimed_at').notNull(),
    leaseExpiresAt: text('lease_expires_at').notNull(),
    result: text('result').notNull(),
    error: text('error'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_coord_attempt_unique').on(table.deliveryId, table.generation, table.attemptNo),
    check(
      'chk_coord_attempt_result',
      sql`${table.result} IN ('sending','accepted','failed','outcome_unknown','stale')`,
    ),
  ],
);

export const coordinationDeliveryResolutions = sqliteTable(
  'coordination_delivery_resolutions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    deliveryId: integer('delivery_id')
      .notNull()
      .references(() => coordinationDeliveries.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    actor: text('actor').notNull(),
    actorKind: text('actor_kind').notNull(),
    authorization: text('authorization').notNull(),
    evidenceSource: text('evidence_source'),
    evidenceRef: text('evidence_ref'),
    reason: text('reason').notNull(),
    previousState: text('previous_state').notNull(),
    newState: text('new_state').notNull(),
    generation: integer('generation').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    check('chk_coord_resolution_kind', sql`${table.kind} ${sql.raw(RESOLUTION_KIND_CHECK)}`),
    check('chk_coord_actor_kind', sql`${table.actorKind} ${sql.raw(ACTOR_KIND_CHECK)}`),
    check('chk_coord_authorization', sql`${table.authorization} ${sql.raw(AUTHORIZATION_CHECK)}`),
    check(
      'chk_coord_evidence',
      sql`${table.evidenceSource} IS NULL OR ${table.evidenceSource} ${sql.raw(EVIDENCE_CHECK)}`,
    ),
  ],
);

export const coordinationRounds = sqliteTable(
  'coordination_rounds',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    project: text('project').notNull(),
    round: integer('round').notNull(),
    owner: text('owner').notNull(),
    writer: text('writer'),
    reviewersJson: text('reviewers_json').notNull().default('[]'),
    artifactPath: text('artifact_path'),
    frozenVersion: text('frozen_version'),
    state: text('state').notNull(),
    openedAt: text('opened_at').notNull(),
    closedAt: text('closed_at'),
    closedBy: text('closed_by'),
    closedVersion: text('closed_version'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_coord_round_task_round').on(table.taskId, table.round),
    check('chk_coord_round_state', sql`${table.state} IN ('open','closed','invalidated')`),
  ],
);

export const coordinationEscalations = sqliteTable(
  'coordination_escalations',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    subjectKind: text('subject_kind').notNull(),
    subjectId: integer('subject_id'),
    reason: text('reason').notNull(),
    tier: integer('tier').notNull(),
    raisedBy: text('raised_by').notNull(),
    raisedAt: text('raised_at').notNull(),
    resolvedAt: text('resolved_at'),
    details: text('details'),
  },
  (table) => [
    check(
      'chk_coord_subject_kind',
      sql`${table.subjectKind} IN ('delivery','ack','claim','panel','authority','round')`,
    ),
    check('chk_coord_tier', sql`${table.tier} IN (1,2,3)`),
  ],
);
