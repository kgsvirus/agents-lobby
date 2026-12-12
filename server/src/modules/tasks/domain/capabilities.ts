export const CAPABILITIES = [
  'read',
  'create',
  'update',
  'assign',
  'claim',
  'move',
  'comment',
  'plan',
  'approve',
] as const;

export type Capability = (typeof CAPABILITIES)[number];

export const ALL_CAPABILITIES: readonly Capability[] = CAPABILITIES;
