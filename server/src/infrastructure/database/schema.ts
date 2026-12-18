// Baseline schema (Phase 2) - reproduces the EXISTING legacy tables exactly
// (store.mjs:7-15 / assessment §5: columns are sender/receiver/body, NOT from/to -
// the `from`/`to`/`text` names are wire aliases only), plus the adjudicated
// `events` table: one shared monotonic sequence used as the single
// `Last-Event-ID` cursor for ALL SSE event types (assessment §7).
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';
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
    // 0014: a task may be linked to a backlog item of the SAME project. T5a/T5b
    // enforce that scope on INSERT and UPDATE; RESTRICT keeps item history.
    backlogItemId: integer('backlog_item_id').references(() => backlogItems.id, {
      onDelete: 'restrict',
    }),
    // 0015: revision-bound approvals. The pair (revision, implementation_ref_norm)
    // is what an approval or bypass authorisation binds to.
    revision: integer('revision').notNull().default(1),
    implementationRef: text('implementation_ref'),
    implementationRefNorm: text('implementation_ref_norm').notNull().default(''),
    // 0022 (Workflow 1:1 T3): the last stage handoff note; additive nullable.
    handoffNote: text('handoff_note'),
    createdBy: text('created_by'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_tasks_project_external_ref').on(table.projectId, table.externalRef),
    check(
      'chk_tasks_implementation_ref_norm',
      sql`${table.implementationRefNorm} = coalesce(${table.implementationRef}, '')`,
    ),
    check(
      'chk_tasks_implementation_ref_nonempty',
      sql`${table.implementationRef} IS NULL OR length(trim(${table.implementationRef})) > 0`,
    ),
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
    index('idx_coord_message').on(table.messageId),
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

// Phase 1 planning foundation (0012). Storage keys on the registered project
// row, exactly like tasks; the wire keeps the project name.
export const projectCounters = sqliteTable(
  'project_counters',
  {
    projectId: integer('project_id')
      .primaryKey()
      .references(() => registeredProjects.id, { onDelete: 'cascade' }),
    nextItemNumber: integer('next_item_number').notNull(),
    nextSprintNumber: integer('next_sprint_number').notNull(),
  },
  (table) => [
    check('chk_project_counters_item', sql`${table.nextItemNumber} >= 1`),
    check('chk_project_counters_sprint', sql`${table.nextSprintNumber} >= 1`),
  ],
);

export const backlogItems = sqliteTable(
  'backlog_items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    projectId: integer('project_id')
      .notNull()
      .references(() => registeredProjects.id, { onDelete: 'restrict' }),
    number: integer('number').notNull(),
    position: integer('position').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    acceptanceCriteria: text('acceptance_criteria'),
    type: text('type').notNull(),
    estimate: integer('estimate'),
    status: text('status').notNull(),
    doneOverrideActor: text('done_override_actor'),
    doneOverrideReason: text('done_override_reason'),
    doneOverrideAt: text('done_override_at'),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    droppedAt: text('dropped_at'),
    droppedReason: text('dropped_reason'),
  },
  (table) => [
    uniqueIndex('idx_backlog_project_number').on(table.projectId, table.number),
    uniqueIndex('idx_backlog_project_position').on(table.projectId, table.position),
    check('chk_backlog_type', sql`${table.type} IN ('feature','bug','chore','research','deploy')`),
    check(
      'chk_backlog_estimate',
      sql`${table.estimate} IS NULL OR (${table.estimate} >= 1 AND ${table.estimate} <= 13)`,
    ),
    check('chk_backlog_status', sql`${table.status} IN ('open','ready','done','dropped')`),
    check(
      'chk_backlog_override_trio',
      sql`(${table.doneOverrideActor} IS NULL AND ${table.doneOverrideReason} IS NULL AND ${table.doneOverrideAt} IS NULL) OR (${table.doneOverrideActor} IS NOT NULL AND ${table.doneOverrideReason} IS NOT NULL AND ${table.doneOverrideAt} IS NOT NULL)`,
    ),
    // The IS NOT NULL arm is required: SQLite passes a CHECK that evaluates to NULL.
    check(
      'chk_backlog_ready_ac',
      sql`${table.status} <> 'ready' OR (${table.acceptanceCriteria} IS NOT NULL AND length(trim(${table.acceptanceCriteria})) > 0)`,
    ),
  ],
);

// Operator decisions layered over the code default matrix, so an upgrade never
// silently restores a capability the operator removed (0012 pre-data snapshot).
export const roleSeatOverrides = sqliteTable(
  'role_seat_overrides',
  {
    role: text('role').notNull(),
    capability: text('capability').notNull(),
    granted: integer('granted').notNull(),
    changedBy: text('changed_by').notNull(),
    changedAt: text('changed_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.role, table.capability] }),
    check('chk_role_seat_overrides_granted', sql`${table.granted} IN (0,1)`),
  ],
);

// Sprint foundation (0013). The number comes from the same project counter as
// backlog items; one project may hold at most one active sprint (partial unique
// index). The carryover target is a self-reference so the completed sprint keeps
// the successor it named.
export const sprints = sqliteTable(
  'sprints',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    projectId: integer('project_id')
      .notNull()
      .references(() => registeredProjects.id, { onDelete: 'restrict' }),
    number: integer('number').notNull(),
    name: text('name').notNull(),
    goal: text('goal'),
    startDate: text('start_date'),
    endDate: text('end_date'),
    status: text('status').notNull(),
    startedAt: text('started_at'),
    endedAt: text('ended_at'),
    carryoverToSprintId: integer('carryover_to_sprint_id').references(
      (): AnySQLiteColumn => sprints.id,
      { onDelete: 'restrict' },
    ),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_sprints_project_number').on(table.projectId, table.number),
    uniqueIndex('idx_sprints_project_active')
      .on(table.projectId)
      .where(sql`${table.status} = 'active'`),
    check('chk_sprints_status', sql`${table.status} IN ('planned','active','completed','cancelled')`),
    check(
      'chk_sprints_dates',
      sql`((${table.startDate} IS NULL AND ${table.endDate} IS NULL) OR (${table.startDate} IS NOT NULL AND ${table.endDate} IS NOT NULL AND date(${table.startDate}) IS NOT NULL AND date(${table.startDate}) = ${table.startDate} AND date(${table.endDate}) IS NOT NULL AND date(${table.endDate}) = ${table.endDate} AND ${table.endDate} >= ${table.startDate}))`,
    ),
  ],
);

export const sprintItems = sqliteTable(
  'sprint_items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sprintId: integer('sprint_id')
      .notNull()
      .references(() => sprints.id, { onDelete: 'restrict' }),
    backlogItemId: integer('backlog_item_id')
      .notNull()
      .references(() => backlogItems.id, { onDelete: 'restrict' }),
    addedAt: text('added_at').notNull(),
    addedBy: text('added_by').notNull(),
    removedAt: text('removed_at'),
    removedBy: text('removed_by'),
    removedReason: text('removed_reason'),
    outcome: text('outcome'),
    outcomeAt: text('outcome_at'),
  },
  (table) => [
    uniqueIndex('idx_sprint_items_open_item')
      .on(table.backlogItemId)
      .where(sql`${table.removedAt} IS NULL`),
    check(
      'chk_sprint_items_removed_reason',
      sql`${table.removedReason} IS NULL OR ${table.removedReason} IN ('unscheduled','sprint_ended')`,
    ),
    check(
      'chk_sprint_items_outcome',
      sql`${table.outcome} IS NULL OR ${table.outcome} IN ('completed','carried','dropped')`,
    ),
    // A membership is open (all five NULL) or closed (all five set).
    check(
      'chk_sprint_items_closed',
      sql`((${table.removedAt} IS NULL AND ${table.removedBy} IS NULL AND ${table.removedReason} IS NULL AND ${table.outcome} IS NULL AND ${table.outcomeAt} IS NULL) OR (${table.removedAt} IS NOT NULL AND ${table.removedBy} IS NOT NULL AND ${table.removedReason} IS NOT NULL AND ${table.outcome} IS NOT NULL AND ${table.outcomeAt} IS NOT NULL))`,
    ),
  ],
);

// 0023 (Workflow 1:1 T4): append-only pass/fail verdicts bound to a task pair.
export const taskVerdicts = sqliteTable(
  'task_verdicts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'restrict' }),
    revision: integer('revision').notNull(),
    implementationRef: text('implementation_ref'),
    implementationRefNorm: text('implementation_ref_norm').notNull().default(''),
    decision: text('decision').notNull(),
    criteriaJson: text('criteria_json').notNull(),
    notes: text('notes'),
    actor: text('actor').notNull(),
    actorKind: text('actor_kind').notNull(),
    ts: text('ts').notNull(),
  },
  (table) => [
    uniqueIndex('uq_verdict_pair_decision').on(
      table.taskId,
      table.revision,
      table.implementationRefNorm,
      table.decision,
    ),
    check('chk_verdict_decision', sql`${table.decision} IN ('pass','fail')`),
    check(
      'chk_verdict_ref_norm',
      sql`${table.implementationRefNorm} = coalesce(${table.implementationRef}, '')`,
    ),
    check(
      'chk_verdict_ref_nonempty',
      sql`${table.implementationRef} IS NULL OR length(trim(${table.implementationRef})) > 0`,
    ),
  ],
);

// 0015: revision-bound approvals. The two composite foreign keys between
// task_approvals and task_bypass_authorizations are hand-authored in the
// migration (drizzle's foreignKey builder cannot express the circular pair);
// the columns, CHECKs and unique targets are declared here.
export const taskApprovals = sqliteTable(
  'task_approvals',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'restrict' }),
    revision: integer('revision').notNull(),
    implementationRef: text('implementation_ref'),
    implementationRefNorm: text('implementation_ref_norm').notNull().default(''),
    decision: text('decision').notNull(),
    bypassKind: text('bypass_kind'),
    bypassAuthorizationId: integer('bypass_authorization_id'),
    humanAuthorizer: text('human_authorizer'),
    bossActor: text('boss_actor'),
    overriddenApprovalId: integer('overridden_approval_id').references(
      (): AnySQLiteColumn => taskApprovals.id,
      { onDelete: 'restrict' },
    ),
    // 0023 (Workflow 1:1 T4): the cited verdict, null for bypass/legacy rows.
    verdictId: integer('verdict_id').references(() => taskVerdicts.id, {
      onDelete: 'restrict',
    }),
    actor: text('actor').notNull(),
    actorKind: text('actor_kind').notNull(),
    body: text('body'),
    ts: text('ts').notNull(),
  },
  (table) => [
    uniqueIndex('uq_approval_id_target').on(
      table.id,
      table.bypassAuthorizationId,
      table.taskId,
      table.revision,
      table.implementationRefNorm,
    ),
    index('idx_approval_task_revision').on(table.taskId, table.revision),
    index('idx_approval_authorization').on(table.bypassAuthorizationId),
    check(
      'chk_approval_decision',
      sql`${table.decision} IN ('approved','rejected','bypass')`,
    ),
    check(
      'chk_approval_bypass_kind',
      sql`${table.bypassKind} IS NULL OR ${table.bypassKind} IN ('missing','rejected','stale','ref_mismatch','self_approval')`,
    ),
    check(
      'chk_approval_bypass_block',
      sql`${table.decision} <> 'bypass' OR (${table.bypassKind} IS NOT NULL AND ${table.bypassAuthorizationId} IS NOT NULL AND ${table.humanAuthorizer} IS NOT NULL AND ${table.bossActor} IS NOT NULL)`,
    ),
    check(
      'chk_approval_normal_block',
      sql`${table.decision} = 'bypass' OR (${table.bypassKind} IS NULL AND ${table.bypassAuthorizationId} IS NULL AND ${table.humanAuthorizer} IS NULL AND ${table.bossActor} IS NULL AND ${table.overriddenApprovalId} IS NULL)`,
    ),
    check(
      'chk_approval_kind_matrix',
      sql`${table.decision} <> 'bypass' OR ${table.bypassKind} IS 'missing' OR ${table.bypassKind} IS 'self_approval' OR ${table.overriddenApprovalId} IS NOT NULL`,
    ),
    check(
      'chk_approval_actor_tie',
      sql`${table.decision} <> 'bypass' OR (${table.actor} = ${table.bossActor} AND ${table.actorKind} = 'boss')`,
    ),
    check(
      'chk_approval_ref_norm',
      sql`${table.implementationRefNorm} = coalesce(${table.implementationRef}, '')`,
    ),
    check(
      'chk_approval_ref_nonempty',
      sql`${table.implementationRef} IS NULL OR length(trim(${table.implementationRef})) > 0`,
    ),
  ],
);

export const taskBypassAuthorizations = sqliteTable(
  'task_bypass_authorizations',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'restrict' }),
    revision: integer('revision').notNull(),
    implementationRef: text('implementation_ref'),
    implementationRefNorm: text('implementation_ref_norm').notNull().default(''),
    authorizedBoss: text('authorized_boss').notNull(),
    reason: text('reason').notNull(),
    authorizedBy: text('authorized_by').notNull(),
    authorizedAt: text('authorized_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    terminalKind: text('terminal_kind'),
    terminalAt: text('terminal_at'),
    consumedApprovalId: integer('consumed_approval_id'),
    revokedBy: text('revoked_by'),
  },
  (table) => [
    uniqueIndex('uq_bypass_id_target').on(
      table.id,
      table.taskId,
      table.revision,
      table.implementationRefNorm,
    ),
    uniqueIndex('uq_bypass_identity').on(
      table.id,
      table.taskId,
      table.revision,
      table.implementationRefNorm,
      table.authorizedBy,
      table.authorizedBoss,
    ),
    uniqueIndex('k21_one_live')
      .on(table.taskId, table.revision, table.implementationRefNorm)
      .where(sql`${table.terminalKind} IS NULL`),
    check('chk_bypass_expiry', sql`${table.expiresAt} > ${table.authorizedAt}`),
    check(
      'chk_bypass_terminal_kind',
      sql`${table.terminalKind} IS NULL OR ${table.terminalKind} IN ('consumed','revoked','superseded')`,
    ),
    check(
      'chk_bypass_terminal_at',
      sql`(${table.terminalKind} IS NULL) = (${table.terminalAt} IS NULL)`,
    ),
    check(
      'chk_bypass_consumed_id',
      sql`(${table.terminalKind} IS 'consumed') = (${table.consumedApprovalId} IS NOT NULL)`,
    ),
    check(
      'chk_bypass_revoked_by',
      sql`(${table.terminalKind} IS 'revoked') = (${table.revokedBy} IS NOT NULL)`,
    ),
    check(
      'chk_bypass_live_clean',
      sql`${table.terminalKind} IS NOT NULL OR (${table.consumedApprovalId} IS NULL AND ${table.revokedBy} IS NULL)`,
    ),
    check(
      'chk_bypass_ref_norm',
      sql`${table.implementationRefNorm} = coalesce(${table.implementationRef}, '')`,
    ),
    check(
      'chk_bypass_ref_nonempty',
      sql`${table.implementationRef} IS NULL OR length(trim(${table.implementationRef})) > 0`,
    ),
  ],
);

// 0015 review and retrospective records (v4 2.6). T6/T8 protect immutability
// and deletion; the service allows them only on terminal sprints.
export const sprintReviews = sqliteTable(
  'sprint_reviews',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sprintId: integer('sprint_id')
      .notNull()
      .references(() => sprints.id, { onDelete: 'restrict' }),
    outcome: text('outcome').notNull(),
    completedSummary: text('completed_summary').notNull(),
    incompleteSummary: text('incomplete_summary').notNull(),
    stakeholderFeedback: text('stakeholder_feedback'),
    reviewDate: text('review_date').notNull(),
    participantsJson: text('participants_json').notNull(),
    author: text('author').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_review_sprint').on(table.sprintId),
    check(
      'chk_review_date',
      sql`date(${table.reviewDate}) IS NOT NULL AND date(${table.reviewDate}) = ${table.reviewDate}`,
    ),
    check(
      'chk_review_participants',
      sql`json_valid(${table.participantsJson}) AND json_type(${table.participantsJson}) = 'array'`,
    ),
  ],
);

export const sprintRetrospectives = sqliteTable(
  'sprint_retrospectives',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sprintId: integer('sprint_id')
      .notNull()
      .references(() => sprints.id, { onDelete: 'restrict' }),
    wentWell: text('went_well').notNull(),
    didNotGoWell: text('did_not_go_well').notNull(),
    author: text('author').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [uniqueIndex('uq_retro_sprint').on(table.sprintId)],
);

export const sprintRetroActions = sqliteTable(
  'sprint_retro_actions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sprintId: integer('sprint_id')
      .notNull()
      .references(() => sprints.id, { onDelete: 'restrict' }),
    text: text('text').notNull(),
    owner: text('owner').notNull(),
    status: text('status').notNull(),
    backlogItemId: integer('backlog_item_id').references(() => backlogItems.id, {
      onDelete: 'set null',
    }),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    check(
      'chk_retro_action_status',
      sql`${table.status} IN ('open','in_progress','done','dropped')`,
    ),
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
      sql`${table.subjectKind} IN ('delivery','ack','claim','panel','authority','round','blocker')`,
    ),
    check('chk_coord_tier', sql`${table.tier} IN (1,2,3)`),
    // ACM: at most one escalation per blocker and tier. Other subject kinds are
    // outside the partial index and keep their existing semantics.
    uniqueIndex('uq_coord_blocker_subject_tier')
      .on(table.subjectKind, table.subjectId, table.tier)
      .where(sql`${table.subjectKind} = 'blocker'`),
  ],
);

// ACM (Agent Coordination Management) foundation. These tables record the
// coordination artifacts around a task; task state itself stays in `tasks`.
export const taskDeliveries = sqliteTable(
  'task_deliveries',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    project: text('project').notNull(),
    toAgent: text('to_agent').notNull(),
    session: text('session'),
    state: text('state').notNull(),
    error: text('error'),
    latencyMs: integer('latency_ms'),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    ackedAt: text('acked_at'),
    processedAt: text('processed_at'),
  },
  (table) => [
    index('idx_task_deliveries_task').on(table.taskId, table.id),
    index('idx_task_deliveries_agent').on(table.toAgent),
    check(
      'chk_task_deliveries_state',
      sql`${table.state} IN ('accepted','failed','acked','processed','completed')`,
    ),
  ],
);

export const taskHandoffs = sqliteTable(
  'task_handoffs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    project: text('project').notNull(),
    fromAgent: text('from_agent').notNull(),
    toAgent: text('to_agent').notNull(),
    note: text('note').notNull(),
    state: text('state').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
    resolvedAt: text('resolved_at'),
    resolvedBy: text('resolved_by'),
  },
  (table) => [
    index('idx_task_handoffs_task_state').on(table.taskId, table.state),
    // ACM: at most one pending handoff per task. Resolved handoffs are outside
    // the partial index, so they never block a later handoff.
    uniqueIndex('uq_task_handoffs_pending')
      .on(table.taskId)
      .where(sql`${table.state} = 'pending'`),
    check(
      'chk_task_handoffs_state',
      sql`${table.state} IN ('pending','accepted','declined','cancelled')`,
    ),
  ],
);

export const taskBlockers = sqliteTable(
  'task_blockers',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    taskId: integer('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    project: text('project').notNull(),
    reason: text('reason').notNull(),
    severity: text('severity').notNull(),
    responsible: text('responsible'),
    raisedBy: text('raised_by').notNull(),
    raisedByKind: text('raised_by_kind').notNull(),
    status: text('status').notNull(),
    resolution: text('resolution'),
    createdAt: text('created_at').notNull(),
    resolvedAt: text('resolved_at'),
    escalatedTo: text('escalated_to'),
    escalatedAt: text('escalated_at'),
  },
  (table) => [
    index('idx_task_blockers_task_status').on(table.taskId, table.status),
    index('idx_task_blockers_status_created').on(table.status, table.createdAt),
    check('chk_task_blockers_severity', sql`${table.severity} IN ('low','medium','high')`),
    check('chk_task_blockers_status', sql`${table.status} IN ('open','resolved')`),
    check(
      'chk_task_blockers_escalation',
      sql`(${table.status} = 'resolved' AND ${table.resolution} IS NOT NULL AND ${table.resolvedAt} IS NOT NULL) OR (${table.status} = 'open' AND ${table.resolution} IS NULL AND ${table.resolvedAt} IS NULL)`,
    ),
  ],
);

// Metrics module usage storage (spec 6.3, migration 0024). Pure additive
// tables, filled from the upstream per-message usage and replaced per session
// on re-aggregation - nothing else in the schema is touched.
//
// shortcut: no index on `day` - the table holds sessions x days x models
// (thousands of rows); add one if it passes ~100k rows.
export const usageDaily = sqliteTable(
  'usage_daily',
  {
    sessionId: text('session_id').notNull(),
    day: text('day').notNull(),
    model: text('model').notNull(),
    input: integer('input').notNull().default(0),
    output: integer('output').notNull().default(0),
    reasoning: integer('reasoning').notNull().default(0),
    cacheRead: integer('cache_read').notNull().default(0),
    cacheWrite: integer('cache_write').notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.day, table.model] })],
);

export const usageSessionState = sqliteTable('usage_session_state', {
  sessionId: text('session_id').primaryKey().notNull(),
  // Session location.directory, raw; mapped to a project at read time.
  directory: text('directory'),
  // Session time.updated (ISO) last processed; null = never processed.
  watermarkUpdated: text('watermark_updated'),
  status: text('status').notNull(),
  // Last fetch error text (null when none).
  error: text('error'),
  refreshedAt: text('refreshed_at').notNull(),
});
