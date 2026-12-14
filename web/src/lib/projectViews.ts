/** The five views a selected project can show. Flowboard is the default. */
export const PROJECT_VIEWS = [
  { id: 'flowboard', label: 'Flowboard' },
  { id: 'coordination', label: 'Coordination' },
  { id: 'backlog', label: 'Backlog' },
  { id: 'sprints', label: 'Sprints' },
  { id: 'reports', label: 'Reports' },
] as const;

export type ProjectView = (typeof PROJECT_VIEWS)[number]['id'];
