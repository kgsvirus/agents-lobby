// Projects application - the shared registry shapes (modules/projects/application).
// Infrastructure rows keep only the identity columns; created_at/created_by
// are write-only audit fields.
export interface RegisteredProject {
  id: number;
  name: string;
  path: string;
}

export interface ProjectCandidate {
  name: string;
  path: string;
}

/** The registry the application depends on (implemented by the SQLite
 *  repository); only the operations ProjectsService uses. */
export interface ProjectRegistry {
  all(): RegisteredProject[];
  names(): string[];
  byId(id: number): RegisteredProject | null;
  byName(name: string): RegisteredProject | null;
  byPath(path: string): RegisteredProject | null;
  insert(row: { name: string; path: string; createdBy: string; createdAt: string }): number;
  remove(id: number): boolean;
}
