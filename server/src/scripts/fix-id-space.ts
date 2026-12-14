// Post-merge id-space fix - ONE-SHOT operator script (NOT a migration).
//
// Merge-window discipline:
//   npx tsx server/src/scripts/fix-id-space.ts \
//     --db .data/dev.db --backup .data/backups/<verified>.db \
//     --rollback <named rollback point>
//
// The server must be stopped (a live DB lock is refused), the backup must pass
// integrity_check and foreign_key_check, and the script is transactional with
// a marker row. A second run answers already_applied and writes nothing.
// Rollback = restore the verified backup; there is no down-migration.
//
// What it does:
// - Re-ids every archived task (task_item_map disposition='archived') into the
//   1000+ band, updating task_item_map.canonical_task_id and recording the old
//   canonical id in previous_canonical_task_id; task_item_map.old_task_id (the
//   pre-merge id) is untouched.
// - Re-keys any linked task whose id differs from its item id to the item id
//   and any unlinked task that is the title-matched work row of an item still
//   missing one; every child reference is re-pointed as the merge did.
// - Creates a same-id work row for every backlog item that still has none.
// - Raises tasks.seq above the archive band (at least bandEnd + 1).
import Database from 'better-sqlite3';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const BAND_START = 1000;

export interface FixIdSpaceOptions {
  /** Path of the verified backup (the rollback point). */
  backupPath: string;
  /** Named rollback point recorded in the marker; defaults to the backup path. */
  rollbackPoint?: string;
  now?: string;
}

export interface FixIdSpaceResult {
  status: 'fixed' | 'already_applied';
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
  backlog_item_id: number | null;
  revision: number;
  implementation_ref: string | null;
  implementation_ref_norm: string;
  handoff_note?: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  acceptance_criteria?: string | null;
  [key: string]: unknown;
}

interface ItemRow {
  id: number;
  project_id: number;
  title: string;
  description: string | null;
  acceptance_criteria: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

interface MapRow {
  old_task_id: number;
  old_title: string;
  disposition: 'merged' | 'derived' | 'archived';
  item_id: number | null;
  canonical_task_id: number;
  previous_canonical_task_id?: number | null;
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

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function assertServerStopped(dbPath: string): void {
  const lock = `${dbPath}.lock`;
  if (!existsSync(lock)) return;
  try {
    const parsed = JSON.parse(readFileSync(lock, 'utf8')) as { pid?: unknown };
    if (typeof parsed.pid === 'number' && parsed.pid > 0 && pidAlive(parsed.pid)) {
      throw new Error(
        `a lobby server is still running (pid ${parsed.pid}); stop it before running the id-space fix`,
      );
    }
  } catch (err) {
    if (err instanceof Error && /still running/.test(err.message)) throw err;
    // Malformed/stale lock: treat as stale, like the single-instance lock.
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
    db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
  ).some((row) => row.name === column);
}

function tableColumns(db: Database.Database, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
    (row) => row.name,
  );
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

/**
 * The binding id-space invariant (boss amendment 2026-12-15):
 * - every backlog item has exactly one work row whose id equals the item id;
 * - no other task row shares an id with a backlog item;
 * - every non-archived work row has an item (a deploy is a work item too);
 * - no archived row shares an item id or sits inside the items' id range.
 */
export function idSpaceViolations(db: Database.Database): string[] {
  const out: string[] = [];
  if (!tableExists(db, 'task_item_map')) return ['task_item_map is missing'];
  const items = db.prepare('SELECT id FROM backlog_items ORDER BY id').all() as Array<{ id: number }>;
  const itemIds = new Set(items.map((row) => row.id));
  const maxItemId = items.reduce((max, row) => Math.max(max, row.id), 0);
  const tasks = db
    .prepare('SELECT id, backlog_item_id FROM tasks ORDER BY id')
    .all() as Array<{ id: number; backlog_item_id: number | null }>;
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const archivedRows = db
    .prepare("SELECT canonical_task_id AS id FROM task_item_map WHERE disposition = 'archived'")
    .all() as Array<{ id: number }>;
  const archivedIds = new Set(archivedRows.map((row) => row.id));

  for (const item of items) {
    const work = taskById.get(item.id);
    if (work === undefined || work.backlog_item_id !== item.id) {
      out.push(`item ${item.id} has no same-id work row`);
    }
    const linked = tasks.filter((task) => task.backlog_item_id === item.id);
    if (linked.length !== 1) {
      out.push(`item ${item.id} has ${linked.length} linked work rows`);
    }
  }

  for (const task of tasks) {
    if (archivedIds.has(task.id)) {
      if (task.backlog_item_id !== null) {
        out.push(`archived task ${task.id} still links to a backlog item`);
      }
      if (itemIds.has(task.id)) {
        out.push(`archived task ${task.id} shares an id with a backlog item`);
      }
      if (task.id <= maxItemId) {
        out.push(`archived task ${task.id} sits inside the item id range 1..${maxItemId}`);
      }
      continue;
    }
    if (task.backlog_item_id === null) {
      out.push(`task ${task.id} has no work item`);
      continue;
    }
    if (!itemIds.has(task.backlog_item_id)) {
      out.push(`task ${task.id} links to missing backlog item ${task.backlog_item_id}`);
    }
    if (itemIds.has(task.id) && task.backlog_item_id !== task.id) {
      out.push(`task ${task.id} shares an id with a backlog item but is not its work row`);
    }
  }

  for (const row of archivedRows) {
    if (!taskById.has(row.id)) {
      out.push(`archived map row ${row.id} has no task row`);
    }
  }
  const mapRows = db
    .prepare('SELECT old_task_id, canonical_task_id FROM task_item_map')
    .all() as Array<{ old_task_id: number; canonical_task_id: number }>;
  for (const row of mapRows) {
    if (!taskById.has(row.canonical_task_id)) {
      out.push(`task_item_map ${row.old_task_id} targets missing task ${row.canonical_task_id}`);
    }
  }
  return out;
}

export function assertIdSpaceInvariant(db: Database.Database): void {
  const violations = idSpaceViolations(db);
  if (violations.length > 0) {
    throw new Error(`id-space invariant violated: ${violations.join('; ')}`);
  }
}

function actorKindOf(name: string): 'human' | 'boss' | 'agent' {
  if (name === 'human') return 'human';
  if (name === 'boss') return 'boss';
  return 'agent';
}

export function fixIdSpace(dbPath: string, options: FixIdSpaceOptions): FixIdSpaceResult {
  const sourcePath = resolve(dbPath);
  const backupPath = resolve(options.backupPath);
  if (!existsSync(sourcePath)) {
    throw new Error(`database not found: ${sourcePath}`);
  }
  if (sourcePath === backupPath) {
    throw new Error('refusing to fix the backup file itself; pass the live DB or a copy');
  }
  verifyVerifiedBackup(backupPath);
  assertServerStopped(sourcePath);
  const rollbackPoint =
    options.rollbackPoint !== undefined && options.rollbackPoint.trim() !== ''
      ? options.rollbackPoint
      : `restore verified backup ${backupPath}`;

  const readOnly = new Database(sourcePath, { readonly: true });
  try {
    if (tableExists(readOnly, 'task_id_space_fix')) {
      const existing = readOnly.prepare('SELECT * FROM task_id_space_fix WHERE id = 1').get() as
        | Record<string, unknown>
        | undefined;
      if (existing !== undefined) {
        return { status: 'already_applied', marker: existing };
      }
    }
    if (!tableExists(readOnly, 'task_item_map')) {
      throw new Error('task_item_map is missing; run the one-shot merge first');
    }
  } finally {
    readOnly.close();
  }

  const now = options.now ?? new Date().toISOString();
  const db = new Database(sourcePath);
  db.pragma('foreign_keys = OFF');
  try {
    const result = db
      .transaction((): FixIdSpaceResult => {
        const triggers = db
          .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND sql IS NOT NULL")
          .all() as Array<{ name: string; sql: string }>;
        for (const trigger of triggers) {
          db.prepare(`DROP TRIGGER IF EXISTS ${trigger.name}`).run();
        }

        db.exec(`
          CREATE TABLE IF NOT EXISTS task_id_space_fix (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            applied_at TEXT NOT NULL,
            backup_path TEXT NOT NULL,
            rollback_point TEXT NOT NULL,
            archived_tasks INTEGER NOT NULL,
            rekeyed_tasks INTEGER NOT NULL,
            repaired_items INTEGER NOT NULL,
            mapping_rows INTEGER NOT NULL,
            band_start INTEGER NOT NULL,
            band_end INTEGER NOT NULL,
            tasks_seq INTEGER NOT NULL,
            items_seq INTEGER NOT NULL
          );
        `);
        if (!columnExists(db, 'task_item_map', 'previous_canonical_task_id')) {
          db.exec('ALTER TABLE task_item_map ADD COLUMN previous_canonical_task_id INTEGER');
        }

        const mapRows = db
          .prepare('SELECT * FROM task_item_map ORDER BY canonical_task_id, old_task_id')
          .all() as MapRow[];
        const archivedMap = mapRows
          .filter((row) => row.disposition === 'archived')
          .sort((a, b) => a.canonical_task_id - b.canonical_task_id);
        if (archivedMap.length === 0) {
          throw new Error('no archived rows found in task_item_map');
        }
        const archivedIds = new Set(archivedMap.map((row) => row.canonical_task_id));
        if (archivedIds.size !== archivedMap.length) {
          throw new Error('task_item_map has duplicate archived canonical ids');
        }

        const tasks = db.prepare('SELECT * FROM tasks ORDER BY id').all() as TaskRow[];
        const taskById = new Map(tasks.map((task) => [task.id, task]));
        for (const row of archivedMap) {
          const task = taskById.get(row.canonical_task_id);
          if (task === undefined) {
            throw new Error(`archived task ${row.canonical_task_id} is missing from tasks`);
          }
          if (task.backlog_item_id !== null) {
            throw new Error(`archived task ${row.canonical_task_id} has a backlog item link`);
          }
        }
        const bandEnd = BAND_START + archivedMap.length - 1;
        for (let index = 0; index < archivedMap.length; index += 1) {
          const target = BAND_START + index;
          if (taskById.has(target)) {
            throw new Error(`target band id ${target} is already occupied`);
          }
        }

        const items = db.prepare('SELECT * FROM backlog_items ORDER BY id').all() as ItemRow[];
        const itemById = new Map(items.map((item) => [item.id, item]));
        const nonArchived = tasks.filter((task) => !archivedIds.has(task.id));
        const idMap = new Map<number, number>();
        archivedMap.forEach((row, index) => idMap.set(row.canonical_task_id, BAND_START + index));

        const rekeyMap = new Map<number, { newId: number; itemId: number }>();
        for (const task of nonArchived) {
          if (task.backlog_item_id === null) continue;
          const item = itemById.get(task.backlog_item_id);
          if (item === undefined) {
            throw new Error(`task ${task.id} links to missing backlog item ${task.backlog_item_id}`);
          }
          if (task.id !== item.id) {
            rekeyMap.set(task.id, { newId: item.id, itemId: item.id });
          }
        }

        const workRowItemIds = new Set<number>();
        for (const task of nonArchived) {
          if (task.backlog_item_id !== null && task.id === task.backlog_item_id) {
            workRowItemIds.add(task.id);
          }
        }
        const consumedUnlinked = new Set<number>();
        const createWorkRows: ItemRow[] = [];
        let repairedItems = 0;
        for (const item of items) {
          if (workRowItemIds.has(item.id)) continue;
          const existingWork = nonArchived.find((task) => task.id === item.id) ?? null;
          if (existingWork !== null && existingWork.backlog_item_id !== item.id) {
            throw new Error(
              `task ${item.id} occupies item ${item.id} but is not its work row`,
            );
          }
          if (existingWork !== null) continue;
          const linkedCandidates = nonArchived.filter(
            (task) => task.backlog_item_id === item.id && task.id !== item.id,
          );
          if (linkedCandidates.length > 1) {
            throw new Error(`item ${item.id} has more than one linked task`);
          }
          if (linkedCandidates.length === 1) {
            const task = linkedCandidates[0]!;
            rekeyMap.set(task.id, { newId: item.id, itemId: item.id });
            continue;
          }
          const titleCandidates = nonArchived.filter(
            (task) =>
              task.backlog_item_id === null &&
              !consumedUnlinked.has(task.id) &&
              task.title === item.title,
          );
          if (titleCandidates.length > 1) {
            throw new Error(`item ${item.id} matches more than one unlinked task by title`);
          }
          if (titleCandidates.length === 1) {
            const task = titleCandidates[0]!;
            consumedUnlinked.add(task.id);
            rekeyMap.set(task.id, { newId: item.id, itemId: item.id });
            continue;
          }
          createWorkRows.push(item);
          repairedItems += 1;
        }

        // A non-archived row with no item that is not a title-matched work row
        // (for example a deploy-like row) is refused, never guessed.
        for (const task of nonArchived) {
          if (task.backlog_item_id !== null) continue;
          if (consumedUnlinked.has(task.id) || rekeyMap.has(task.id)) continue;
          throw new Error(`task ${task.id} has no work item; add/repair its item first`);
        }

        for (const [oldId, entry] of rekeyMap) {
          if (oldId === entry.newId) continue;
          const existingTarget = taskById.get(entry.newId);
          if (existingTarget !== undefined && !archivedIds.has(existingTarget.id)) {
            throw new Error(`re-key target ${entry.newId} is already occupied by task ${oldId}`);
          }
          idMap.set(oldId, entry.newId);
        }
        const targets = new Set<number>();
        for (const newId of idMap.values()) {
          if (targets.has(newId)) throw new Error(`duplicate re-key target ${newId}`);
          targets.add(newId);
        }
        for (const item of createWorkRows) {
          if (taskById.has(item.id) && !archivedIds.has(item.id)) {
            throw new Error(`work-row target ${item.id} is already occupied`);
          }
          if (targets.has(item.id)) {
            throw new Error(`work-row target ${item.id} is already a re-key target`);
          }
          targets.add(item.id);
        }

        // Move archived rows out of the items' range first, then re-key the
        // live rows into the vacated ids.
        const updateTaskId = db.prepare('UPDATE tasks SET id = ? WHERE id = ?');
        archivedMap.forEach((row, index) => {
          updateTaskId.run(BAND_START + index, row.canonical_task_id);
        });
        const updateRekeyedTask = db.prepare(
          'UPDATE tasks SET id = ?, backlog_item_id = ? WHERE id = ?',
        );
        for (const [oldId, entry] of rekeyMap) {
          if (oldId === entry.newId) {
            db.prepare('UPDATE tasks SET backlog_item_id = ? WHERE id = ?').run(entry.itemId, oldId);
          } else {
            updateRekeyedTask.run(entry.newId, entry.itemId, oldId);
          }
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

        // Insert new work rows after re-pointing so their ids are not mistaken
        // for the archived source ids just vacated.
        const taskCols = tableColumns(db, 'tasks');
        const insertTask = db.prepare(
          `INSERT INTO tasks (${taskCols.join(', ')}) VALUES (${taskCols.map(() => '?').join(', ')})`,
        );
        const insertTaskEvent = db.prepare(
          `INSERT INTO task_events (task_id, actor, actor_kind, kind, ts)
           VALUES (?, ?, ?, 'created', ?)`,
        );
        for (const item of createWorkRows) {
          const row: Record<string, unknown> = {
            id: item.id,
            project_id: item.project_id,
            phase: 0,
            title: item.title,
            description: item.description,
            assignee: null,
            status: 'To do',
            tag_id: null,
            external_ref: null,
            backlog_item_id: item.id,
            revision: 1,
            implementation_ref: null,
            implementation_ref_norm: '',
            handoff_note: null,
            created_by: item.created_by,
            created_at: item.created_at ?? now,
            updated_at: item.updated_at ?? now,
            acceptance_criteria: item.acceptance_criteria,
          };
          insertTask.run(...taskCols.map((column) => row[column] ?? null));
          insertTaskEvent.run(
            item.id,
            item.created_by,
            actorKindOf(item.created_by),
            item.created_at ?? now,
          );
        }

        // task_item_map keeps the pre-merge old_task_id untouched and records
        // the previous canonical id for every moved row.
        const updateArchivedMap = db.prepare(
          `UPDATE task_item_map
           SET canonical_task_id = ?, previous_canonical_task_id = ?
           WHERE old_task_id = ?`,
        );
        archivedMap.forEach((row, index) => {
          updateArchivedMap.run(BAND_START + index, row.canonical_task_id, row.old_task_id);
        });
        const updateMapByCanonical = db.prepare(
          `UPDATE task_item_map
           SET canonical_task_id = ?, previous_canonical_task_id = ?
           WHERE canonical_task_id = ?`,
        );
        const insertMap = db.prepare(
          `INSERT INTO task_item_map
             (old_task_id, old_title, disposition, item_id, canonical_task_id, previous_canonical_task_id)
           VALUES (?, ?, 'merged', ?, ?, ?)`,
        );
        const mapOldExists = db.prepare('SELECT 1 FROM task_item_map WHERE old_task_id = ?');
        for (const [oldId, entry] of rekeyMap) {
          if (oldId === entry.newId) continue;
          const sourceTask = taskById.get(oldId);
          const changed = updateMapByCanonical.run(entry.newId, oldId, oldId).changes;
          if (changed === 0 && sourceTask !== undefined && mapOldExists.get(oldId) === undefined) {
            insertMap.run(oldId, sourceTask.title, entry.itemId, entry.newId, oldId);
          }
        }

        const maxTaskId = (
          db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM tasks').get() as { id: number }
        ).id;
        const maxItemId = (
          db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM backlog_items').get() as { id: number }
        ).id;
        const tasksSeq = Math.max(bandEnd + 1, maxTaskId);
        const existingItemsSeq = (
          db
            .prepare("SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'backlog_items'), 0) AS seq")
            .get() as { seq: number }
        ).seq;
        const itemsSeq = Math.max(maxItemId, existingItemsSeq);
        const setSeq = (name: string, seq: number): void => {
          const changed = db
            .prepare('UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = ?')
            .run(seq, name).changes;
          if (changed === 0) {
            db.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(name, seq);
          }
        };
        setSeq('tasks', tasksSeq);
        setSeq('backlog_items', itemsSeq);

        const fk = db.pragma('foreign_key_check') as unknown[];
        if (fk.length > 0) {
          throw new Error(`id-space fix produced foreign key violations: ${JSON.stringify(fk)}`);
        }
        const integrity = db.pragma('integrity_check') as Array<{ integrity_check: string }>;
        if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok') {
          throw new Error(`id-space fix failed integrity_check: ${JSON.stringify(integrity)}`);
        }
        assertIdSpaceInvariant(db);

        for (const trigger of triggers) {
          db.exec(trigger.sql);
        }

        const marker: Record<string, unknown> = {
          id: 1,
          applied_at: now,
          backup_path: backupPath,
          rollback_point: rollbackPoint,
          archived_tasks: archivedMap.length,
          rekeyed_tasks: rekeyMap.size,
          repaired_items: repairedItems,
          mapping_rows: (
            db.prepare('SELECT COUNT(*) AS n FROM task_item_map').get() as { n: number }
          ).n,
          band_start: BAND_START,
          band_end: bandEnd,
          tasks_seq: tasksSeq,
          items_seq: itemsSeq,
        };
        db.prepare(
          `INSERT INTO task_id_space_fix
             (id, applied_at, backup_path, rollback_point, archived_tasks, rekeyed_tasks,
              repaired_items, mapping_rows, band_start, band_end, tasks_seq, items_seq)
           VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          marker.applied_at,
          marker.backup_path,
          marker.rollback_point,
          marker.archived_tasks,
          marker.rekeyed_tasks,
          marker.repaired_items,
          marker.mapping_rows,
          marker.band_start,
          marker.band_end,
          marker.tasks_seq,
          marker.items_seq,
        );
        return { status: 'fixed', marker };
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

function parseArgs(argv: string[]): {
  db: string;
  backup: string;
  rollback: string | undefined;
} {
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
  if (!backup) throw new Error('--backup <verified backup path> is required');
  const rollback = args.get('rollback') ?? args.get('rollback-point');
  return { db, backup, rollback };
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '';
if (import.meta.url === invokedPath) {
  try {
    const { db, backup, rollback } = parseArgs(process.argv.slice(2));
    const result = fixIdSpace(db, {
      backupPath: backup,
      ...(rollback === undefined ? {} : { rollbackPoint: rollback }),
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}
