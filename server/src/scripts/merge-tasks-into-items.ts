// Workflow 1:1 T6 - the explicit ONE-SHOT task/backlog merge.
//
// This script is deliberately OUTSIDE the startup drizzle migration runner:
// the server never applies it on boot. The operator stops the server, takes a
// verified backup, names a rollback point, and runs:
//
//   npx tsx server/src/scripts/merge-tasks-into-items.ts \
//     --db .data/dev.db --backup .data/backups/<verified>.db \
//     --rollback <named rollback point>
//
// Rollback point: restore the named verified backup file; there is no
// down-migration. The script is transactional and idempotent-refusing: a row
// in task_item_merge makes a second run answer "already_applied" and write
// nothing. Verification runs on a COPY of a verified backup, never live.
//
// Merge rule (documented policy):
// - Canonical id = backlog_items.id. Every linked task folds into its item's
//   id; the representative task row (latest task id) carries the execution
//   columns under that id, and approvals, bypass authorisations, task events,
//   verdicts, deliveries, handoffs, blockers and dependencies are re-pointed.
//   task_item_map keeps every old task id -> canonical item/task id for audit.
// - Orphan task with status <> 'Done' (live/in-flight work, such as the S16
//   deploy task and the programme task #61): derived into a new backlog item
//   and canonical task row, so the live record stays resolvable.
// - Orphan task with status = 'Done' (completed planning, probe, sprint-plan
//   and historical deploy records): archived. It gets no backlog item; the
//   row is kept under a fresh audit id in tasks and task_item_map records
//   disposition='archived', item_id NULL and the canonical_task_id, so every
//   event, approval and delivery still resolves.
import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface MergeOptions {
  /** Path of the verified backup used as the rollback point. */
  backupPath: string;
  /** Human-readable name of the rollback point (recorded in the marker). */
  rollbackPoint: string;
  now?: string;
}

export interface MergeResult {
  status: 'merged' | 'already_applied';
  marker: Record<string, unknown>;
}

interface TaskRow {
  id: number;
  project_id: number;
  phase: number;
  title: string;
  description: string | null;
  assignee: string | null;
  status: string;
  tag_id: number | null;
  external_ref: string | null;
  created_at: string;
  updated_at: string;
  backlog_item_id: number | null;
  revision: number;
  implementation_ref: string | null;
  implementation_ref_norm: string;
  created_by: string | null;
  handoff_note?: string | null;
  [key: string]: unknown;
}

interface BacklogRow {
  id: number;
  project_id: number;
  number: number;
  position: number;
  title: string;
  description: string | null;
  acceptance_criteria: string | null;
  type: string;
  estimate: number | null;
  status: string;
  done_override_actor: string | null;
  done_override_reason: string | null;
  done_override_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  dropped_at: string | null;
  dropped_reason: string | null;
  [key: string]: unknown;
}

function verifyVerifiedBackup(path: string): void {
  if (!existsSync(path)) {
    throw new Error(`verified backup not found: ${path}`);
  }
  const db = new Database(path, { readonly: true });
  try {
    const integrity = db.pragma('integrity_check') as Array<{ integrity_check: string }>;
    if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok') {
      throw new Error(`backup integrity_check failed: ${path}`);
    }
    const fk = db.pragma('foreign_key_check') as unknown[];
    if (fk.length > 0) {
      throw new Error(`backup foreign_key_check failed: ${path}`);
    }
  } finally {
    db.close();
  }
}

function tableExists(db: Database.Database, name: string): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined
  );
}

function columnExists(db: Database.Database, table: string, column: string): boolean {
  return (
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some(
      (row) => row.name === column,
    )
  );
}

function tableColumns(db: Database.Database, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
    (row) => row.name,
  );
}

function inferType(task: TaskRow): string {
  if (/\b(proposal|plan|programme|research|docs?)\b/i.test(task.title)) return 'research';
  return 'chore';
}

function repointColumn(
  db: Database.Database,
  table: string,
  column: string,
  mapping: Map<number, number>,
): void {
  if (!tableExists(db, table) || !columnExists(db, table, column)) return;
  const entries = [...mapping.entries()].filter(([oldId, newId]) => oldId !== newId);
  if (entries.length === 0) return;
  const cases = entries.map(() => 'WHEN ? THEN ?').join(' ');
  const inList = entries.map(() => '?').join(', ');
  db.prepare(
    `UPDATE ${table}
     SET ${column} = CASE ${column} ${cases} ELSE ${column} END
     WHERE ${column} IN (${inList})`,
  ).run(...entries.flatMap(([oldId, newId]) => [oldId, newId]), ...entries.map(([oldId]) => oldId));
}

export function mergeTasksIntoItems(dbPath: string, options: MergeOptions): MergeResult {
  const sourcePath = resolve(dbPath);
  const backupPath = resolve(options.backupPath);
  if (sourcePath === backupPath) {
    throw new Error('refusing to merge the backup file itself; use a copy or the live DB after backup');
  }
  if (!options.rollbackPoint || options.rollbackPoint.trim() === '') {
    throw new Error('a named rollback point is required');
  }
  verifyVerifiedBackup(backupPath);

  const readOnly = new Database(sourcePath, { readonly: true });
  try {
    if (tableExists(readOnly, 'task_item_merge')) {
      const existing = readOnly.prepare('SELECT * FROM task_item_merge WHERE id = 1').get() as
        | Record<string, unknown>
        | undefined;
      if (existing !== undefined) {
        return { status: 'already_applied', marker: existing };
      }
    }
  } finally {
    readOnly.close();
  }

  const db = new Database(sourcePath);
  db.pragma('foreign_keys = OFF');
  try {
    const result = db
      .transaction((): MergeResult => {
        const triggers = db
          .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND sql IS NOT NULL")
          .all() as Array<{ name: string; sql: string }>;
        for (const trigger of triggers) {
          db.prepare(`DROP TRIGGER IF EXISTS ${trigger.name}`).run();
        }
        if (!columnExists(db, 'tasks', 'acceptance_criteria')) {
          db.exec('ALTER TABLE tasks ADD COLUMN acceptance_criteria text');
        }

        db.exec(`
          CREATE TABLE IF NOT EXISTS task_item_merge (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            applied_at TEXT NOT NULL,
            backup_path TEXT NOT NULL,
            rollback_point TEXT NOT NULL,
            original_tasks INTEGER NOT NULL,
            linked_tasks INTEGER NOT NULL,
            merged_items INTEGER NOT NULL,
            derived_items INTEGER NOT NULL,
            archived_tasks INTEGER NOT NULL,
            mapping_rows INTEGER NOT NULL
          );
          CREATE TABLE IF NOT EXISTS task_item_map (
            old_task_id INTEGER PRIMARY KEY,
            old_title TEXT NOT NULL,
            disposition TEXT NOT NULL CHECK (disposition IN ('merged', 'derived', 'archived')),
            item_id INTEGER REFERENCES backlog_items(id),
            canonical_task_id INTEGER NOT NULL REFERENCES tasks(id)
          );
        `);

        const tasks = db.prepare('SELECT * FROM tasks ORDER BY id').all() as TaskRow[];
        const items = db.prepare('SELECT * FROM backlog_items ORDER BY id').all() as BacklogRow[];
        const itemById = new Map(items.map((item) => [item.id, item]));
        const linkedByItem = new Map<number, TaskRow[]>();
        const orphans: TaskRow[] = [];
        for (const task of tasks) {
          if (task.backlog_item_id !== null && itemById.has(task.backlog_item_id)) {
            const list = linkedByItem.get(task.backlog_item_id) ?? [];
            list.push(task);
            linkedByItem.set(task.backlog_item_id, list);
          } else {
            orphans.push(task);
          }
        }

        const maxTaskId = tasks.reduce((max, row) => Math.max(max, row.id), 0);
        const maxItemId = items.reduce((max, row) => Math.max(max, row.id), 0);
        let nextId = Math.max(maxTaskId, maxItemId) + 1;

        const taskColumns = tableColumns(db, 'tasks');
        const backlogColumns = tableColumns(db, 'backlog_items');
        const newTasks: Array<Record<string, unknown>> = [];
        const newItems: Array<Record<string, unknown>> = [];
        const mapping: Array<{
          old_task_id: number;
          old_title: string;
          disposition: 'merged' | 'derived' | 'archived';
          item_id: number | null;
          canonical_task_id: number;
        }> = [];
        const idMap = new Map<number, number>();

        for (const [itemId, linked] of linkedByItem) {
          const item = itemById.get(itemId)!;
          const representative = [...linked].sort((a, b) => {
            const at = (a.updated_at ?? '').localeCompare(b.updated_at ?? '');
            return at !== 0 ? at : a.id - b.id;
          })[linked.length - 1]!;
          const row: Record<string, unknown> = { ...representative };
          row.id = itemId;
          row.backlog_item_id = itemId;
          row.title = item.title;
          row.description = item.description ?? representative.description;
          row.acceptance_criteria = item.acceptance_criteria;
          newTasks.push(row);
          for (const task of linked) {
            idMap.set(task.id, itemId);
            mapping.push({
              old_task_id: task.id,
              old_title: task.title,
              disposition: 'merged',
              item_id: itemId,
              canonical_task_id: itemId,
            });
          }
        }

        const maxNumber = new Map<number, number>();
        const maxPosition = new Map<number, number>();
        for (const item of items) {
          maxNumber.set(item.project_id, Math.max(maxNumber.get(item.project_id) ?? 0, item.number));
          maxPosition.set(
            item.project_id,
            Math.max(maxPosition.get(item.project_id) ?? 0, item.position),
          );
        }

        let derivedItems = 0;
        let archivedTasks = 0;
        for (const task of orphans.filter((row) => row.status !== 'Done')) {
          const itemId = nextId++;
          const projectId = task.project_id;
          const number = (maxNumber.get(projectId) ?? 0) + 1;
          const position = (maxPosition.get(projectId) ?? 0) + 1;
          maxNumber.set(projectId, number);
          maxPosition.set(projectId, position);
          const item: Record<string, unknown> = {
            id: itemId,
            project_id: projectId,
            number,
            position,
            title: task.title,
            description: task.description,
            acceptance_criteria:
              task.description !== null && task.description.trim() !== ''
                ? task.description
                : `Derived from task #${task.id} during the one-shot merge.`,
            type: inferType(task),
            estimate: null,
            status: 'open',
            done_override_actor: null,
            done_override_reason: null,
            done_override_at: null,
            created_by: task.created_by ?? 'merge',
            created_at: task.created_at,
            updated_at: task.updated_at,
            dropped_at: null,
            dropped_reason: null,
          };
          newItems.push(item);
          const row: Record<string, unknown> = { ...task };
          row.id = itemId;
          row.backlog_item_id = itemId;
          row.title = item.title;
          row.description = item.description ?? task.description;
          row.acceptance_criteria = item.acceptance_criteria;
          newTasks.push(row);
          idMap.set(task.id, itemId);
          mapping.push({
            old_task_id: task.id,
            old_title: task.title,
            disposition: 'derived',
            item_id: itemId,
            canonical_task_id: itemId,
          });
          derivedItems += 1;
        }

        for (const task of orphans.filter((row) => row.status === 'Done')) {
          const archivedId = nextId++;
          const row: Record<string, unknown> = { ...task };
          row.id = archivedId;
          row.backlog_item_id = null;
          row.acceptance_criteria = null;
          newTasks.push(row);
          idMap.set(task.id, archivedId);
          mapping.push({
            old_task_id: task.id,
            old_title: task.title,
            disposition: 'archived',
            item_id: null,
            canonical_task_id: archivedId,
          });
          archivedTasks += 1;
        }

        db.prepare('DELETE FROM tasks').run();
        if (newItems.length > 0) {
          const cols = backlogColumns.filter((col) => col in newItems[0]!);
          const insertItem = db.prepare(
            `INSERT INTO backlog_items (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
          );
          for (const item of newItems) {
            insertItem.run(...cols.map((col) => item[col] ?? null));
          }
        }
        const taskCols = taskColumns.filter((col) => newTasks.length === 0 || col in newTasks[0]!);
        const insertTask = db.prepare(
          `INSERT INTO tasks (${taskCols.join(', ')}) VALUES (${taskCols.map(() => '?').join(', ')})`,
        );
        for (const task of newTasks) {
          insertTask.run(...taskCols.map((col) => task[col] ?? null));
        }

        const insertMap = db.prepare(
          `INSERT INTO task_item_map (old_task_id, old_title, disposition, item_id, canonical_task_id)
           VALUES (?, ?, ?, ?, ?)`,
        );
        for (const row of mapping) {
          insertMap.run(
            row.old_task_id,
            row.old_title,
            row.disposition,
            row.item_id,
            row.canonical_task_id,
          );
        }

        for (const table of [
          'task_events',
          'task_approvals',
          'task_bypass_authorizations',
          'task_verdicts',
          'task_deliveries',
          'task_handoffs',
          'task_blockers',
          'coordination_deliveries',
          'coordination_rounds',
        ]) {
          repointColumn(db, table, 'task_id', idMap);
        }
        if (tableExists(db, 'task_dependencies')) {
          const deps = db
            .prepare('SELECT task_id, depends_on_task_id, gate_status FROM task_dependencies')
            .all() as Array<{ task_id: number; depends_on_task_id: number; gate_status: string }>;
          db.prepare('DELETE FROM task_dependencies').run();
          const insertDep = db.prepare(
            'INSERT OR IGNORE INTO task_dependencies (task_id, depends_on_task_id, gate_status) VALUES (?, ?, ?)',
          );
          for (const dep of deps) {
            const taskId = idMap.get(dep.task_id) ?? dep.task_id;
            const dependsOn = idMap.get(dep.depends_on_task_id) ?? dep.depends_on_task_id;
            if (taskId === dependsOn) continue;
            insertDep.run(taskId, dependsOn, dep.gate_status);
          }
        }

        for (const [projectId, number] of maxNumber) {
          db.prepare(
            `INSERT INTO project_counters (project_id, next_item_number, next_sprint_number)
             VALUES (?, ?, 1)
             ON CONFLICT(project_id) DO UPDATE SET
               next_item_number = MAX(next_item_number, excluded.next_item_number)`,
          ).run(projectId, number + 1);
        }

        for (const trigger of triggers) {
          if (trigger.name === 'T18_revision_guard') continue;
          db.exec(trigger.sql);
        }
        // After the merge acceptance_criteria is an artifact bump field too.
        db.exec(`
          CREATE TRIGGER T18_revision_guard
          BEFORE UPDATE ON tasks
          WHEN (
            (NEW.title IS NOT OLD.title
             OR NEW.description IS NOT OLD.description
             OR NEW.acceptance_criteria IS NOT OLD.acceptance_criteria
             OR NEW.implementation_ref IS NOT OLD.implementation_ref)
            AND NEW.revision <> OLD.revision + 1
          ) OR (
            NEW.title IS OLD.title
            AND NEW.description IS OLD.description
            AND NEW.acceptance_criteria IS OLD.acceptance_criteria
            AND NEW.implementation_ref IS OLD.implementation_ref
            AND NEW.revision <> OLD.revision
          )
          BEGIN
            SELECT RAISE(ABORT, 'revision guard');
          END;
        `);

        if (tableExists(db, 'task_approvals') && columnExists(db, 'task_approvals', 'verdict_id')) {
          // no-op: verdict_id references stay valid because verdict task ids moved together.
        }
        const fk = db.pragma('foreign_key_check') as unknown[];
        if (fk.length > 0) {
          throw new Error(`merge produced foreign key violations: ${JSON.stringify(fk)}`);
        }
        const integrity = db.pragma('integrity_check') as Array<{ integrity_check: string }>;
        if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok') {
          throw new Error(`merge failed integrity_check: ${JSON.stringify(integrity)}`);
        }

        const marker: Record<string, unknown> = {
          id: 1,
          applied_at: options.now ?? new Date().toISOString(),
          backup_path: backupPath,
          rollback_point: options.rollbackPoint,
          original_tasks: tasks.length,
          linked_tasks: tasks.length - orphans.length,
          merged_items: linkedByItem.size,
          derived_items: derivedItems,
          archived_tasks: archivedTasks,
          mapping_rows: mapping.length,
        };
        db.prepare(
          `INSERT INTO task_item_merge
             (id, applied_at, backup_path, rollback_point, original_tasks, linked_tasks,
              merged_items, derived_items, archived_tasks, mapping_rows)
           VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          marker.applied_at,
          marker.backup_path,
          marker.rollback_point,
          marker.original_tasks,
          marker.linked_tasks,
          marker.merged_items,
          marker.derived_items,
          marker.archived_tasks,
          marker.mapping_rows,
        );
        return { status: 'merged', marker };
      })
      .immediate();
    db.pragma('foreign_keys = ON');
    return result;
  } catch (err) {
    try {
      db.pragma('foreign_keys = ON');
    } catch {
      /* connection may already be unusable */
    }
    throw err;
  } finally {
    db.close();
  }
}

function parseArgs(argv: string[]): { db: string; backup: string; rollback: string } {
  const args = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`missing value for --${key}`);
      args.set(key, value);
      i += 1;
    }
  }
  const db = args.get('db') ?? process.env.LOBBY_DB_PATH ?? resolve(process.cwd(), '.data', 'dev.db');
  const backup = args.get('backup');
  const rollback = args.get('rollback') ?? args.get('rollback-point');
  if (!backup) throw new Error('--backup <verified backup path> is required');
  if (!rollback) throw new Error('--rollback <named rollback point> is required');
  return { db, backup, rollback };
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '';
if (import.meta.url === invokedPath) {
  try {
    const { db, backup, rollback } = parseArgs(process.argv.slice(2));
    const result = mergeTasksIntoItems(db, { backupPath: backup, rollbackPoint: rollback });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}
