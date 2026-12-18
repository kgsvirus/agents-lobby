import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const CORE = [
  'scrum-master',
  'product-architect',
  'developer',
  'senior-developer',
  'qa-reviewer',
  'devops-maintainer',
];
const template = (name: string): URL => new URL(`../../.templates/agents/${name}.md`, import.meta.url);
const opencode = (name: string): URL => new URL(`../../.opencode/agents/${name}.md`, import.meta.url);

const section = (path: URL): string => {
  const text = readFileSync(path, 'utf8');
  const start = text.indexOf('<!-- task-board-ops:start -->');
  const end = text.indexOf('<!-- task-board-ops:end -->');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return text.slice(start, end);
};

describe('agent templates', () => {
  it('carry a byte-identical task board section that documents backlog, verdicts and bump fields', () => {
    const first = section(template(CORE[0]!));
    for (const name of CORE.slice(1)) expect(section(template(name))).toBe(first);
    expect(first).toContain('/api/tasks');
    expect(first).toContain('/api/backlog');
    expect(first).toContain('expected_status');
    expect(first).toContain('verdict');
    expect(first).toContain('verdict_id');
    expect(first).toContain('item_already_has_work_row');
  });

  it('keeps the six .opencode copies byte-identical to their templates', () => {
    for (const name of CORE) {
      expect(readFileSync(opencode(name), 'utf8')).toBe(readFileSync(template(name), 'utf8'));
    }
  });
});
