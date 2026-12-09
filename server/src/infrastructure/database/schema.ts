// Baseline schema (Phase 2) - reproduces the EXISTING legacy tables exactly
// (store.mjs:7-15 / assessment §5: columns are sender/receiver/body, NOT from/to -
// the `from`/`to`/`text` names are wire aliases only), plus the adjudicated
// `events` table: one shared monotonic sequence used as the single
// `Last-Event-ID` cursor for ALL SSE event types (assessment §7).
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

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
