export const STATUSES = [
  'To do',
  'On-going',
  'Ready for testing',
  'Testing',
  'For approval',
  'Done',
] as const;

export type Status = (typeof STATUSES)[number];

export function statusIndex(s: Status): number {
  return STATUSES.indexOf(s);
}

export function isStatus(v: unknown): v is Status {
  return (STATUSES as readonly string[]).includes(v as string);
}
