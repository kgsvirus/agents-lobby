export const PHASES = [
  'Planning',
  'Requirements',
  'System Design',
  'Implementation plan',
  'Implementation',
  'Testing',
  'Deployment',
  'Maintenance',
] as const;

export function isPhase(n: number): boolean {
  return Number.isInteger(n) && n >= 0 && n < PHASES.length;
}
