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
