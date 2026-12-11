// Projects infrastructure - repository over the raw better-sqlite3 handle
// (modules/projects/infrastructure), mirroring TaskRepository's
// prepared-statement style. Reads never expose created_at/created_by.
import type Database from 'better-sqlite3';
import type { ProjectRegistry, RegisteredProject } from '../application/ports.js';

const REGISTERED_COLS = 'id, name, path';

export class ProjectRegistryRepository implements ProjectRegistry {
  readonly #db: Database.Database;
  readonly #insertCounterStmt: Database.Statement;
  readonly #allStmt: Database.Statement;
  readonly #namesStmt: Database.Statement;
  readonly #countStmt: Database.Statement;
  readonly #byIdStmt: Database.Statement;
  readonly #byNameStmt: Database.Statement;
  readonly #byPathStmt: Database.Statement;
  readonly #insertStmt: Database.Statement;
  readonly #insertIgnoreStmt: Database.Statement;
  readonly #removeStmt: Database.Statement;

  constructor(db: Database.Database) {
    this.#db = db;
    this.#insertCounterStmt = db.prepare(
      'INSERT OR IGNORE INTO project_counters (project_id, next_item_number, next_sprint_number) VALUES (?, 1, 1)',
    );
    this.#allStmt = db.prepare(`SELECT ${REGISTERED_COLS} FROM registered_projects ORDER BY name`);
    this.#namesStmt = db.prepare('SELECT name FROM registered_projects ORDER BY name');
    this.#countStmt = db.prepare('SELECT COUNT(*) AS n FROM registered_projects');
    this.#byIdStmt = db.prepare(`SELECT ${REGISTERED_COLS} FROM registered_projects WHERE id = ?`);
    this.#byNameStmt = db.prepare(
      `SELECT ${REGISTERED_COLS} FROM registered_projects WHERE name = ?`,
    );
    this.#byPathStmt = db.prepare(
      `SELECT ${REGISTERED_COLS} FROM registered_projects WHERE path = ?`,
    );
    this.#insertStmt = db.prepare(
      'INSERT INTO registered_projects (name, path, created_at, created_by) VALUES (?, ?, ?, ?)',
    );
    this.#insertIgnoreStmt = db.prepare(
      'INSERT OR IGNORE INTO registered_projects (name, path, created_at, created_by) VALUES (?, ?, ?, ?)',
    );
    this.#removeStmt = db.prepare('DELETE FROM registered_projects WHERE id = ?');
  }

  all(): RegisteredProject[] {
    return this.#allStmt.all() as RegisteredProject[];
  }

  names(): string[] {
    return (this.#namesStmt.all() as Array<{ name: string }>).map((row) => row.name);
  }

  count(): number {
    return (this.#countStmt.get() as { n: number }).n;
  }

  byId(id: number): RegisteredProject | null {
    const row = this.#byIdStmt.get(id) as RegisteredProject | undefined;
    return row ?? null;
  }

  byName(name: string): RegisteredProject | null {
    const row = this.#byNameStmt.get(name) as RegisteredProject | undefined;
    return row ?? null;
  }

  byPath(path: string): RegisteredProject | null {
    const row = this.#byPathStmt.get(path) as RegisteredProject | undefined;
    return row ?? null;
  }

  insert(row: { name: string; path: string; createdBy: string; createdAt: string }): number {
    return this.#db.transaction(() => {
      const r = this.#insertStmt.run(row.name, row.path, row.createdAt, row.createdBy);
      const id = Number(r.lastInsertRowid);
      this.#insertCounterStmt.run(id);
      return id;
    })();
  }

  /** Insert unless the name/path is already registered; true when a row was
   *  written. Startup seeding uses this so two racing processes cannot crash. */
  insertIgnore(row: { name: string; path: string; createdBy: string; createdAt: string }): boolean {
    return this.#db.transaction(() => {
      const r = this.#insertIgnoreStmt.run(row.name, row.path, row.createdAt, row.createdBy);
      if (r.changes === 0) return false;
      this.#insertCounterStmt.run(Number(r.lastInsertRowid));
      return true;
    })();
  }

  remove(id: number): boolean {
    return this.#removeStmt.run(id).changes > 0;
  }
}
