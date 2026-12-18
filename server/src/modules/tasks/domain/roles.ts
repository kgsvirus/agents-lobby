// Task domain - the seeded role matrix roles (modules/tasks/domain).
// The settings listing always starts from these, so a role whose capability
// rows were emptied through PUT stays visible with `[]` and can be granted
// again. Keep in sync with the seed in infrastructure/seed.ts.
export const KNOWN_ROLES = [
  'human',
  'boss',
  'system',
  'coordinator',
  'scrum-master',
  'product-architect',
  'senior-developer',
  'developer',
  'qa-reviewer',
  'devops-maintainer',
] as const;
