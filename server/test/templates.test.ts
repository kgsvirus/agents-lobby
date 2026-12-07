import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const FILES = ['coordinator', 'scrum-master', 'product-architect', 'developer', 'qa-reviewer', 'devops-maintainer']
  .map((n) => new URL(`../../.templates/agents/${n}.md`, import.meta.url));

const section = (path: URL): string => {
  const text = readFileSync(path, 'utf8');
  const start = text.indexOf('<!-- task-board-ops:start -->');
  const end = text.indexOf('<!-- task-board-ops:end -->');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return text.slice(start, end);
};

describe('agent templates', () => {
  it('carry a byte-identical task board section', () => {
    const first = section(FILES[0]!);
    for (const file of FILES.slice(1)) expect(section(file)).toBe(first);
    expect(first).toContain('/api/tasks');
    expect(first).toContain('expected_status');
  });
});
