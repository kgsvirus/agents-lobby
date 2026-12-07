// @vitest-environment jsdom
// Typing line: "Boss is typing ..." above the composer, filtered to the view
// the sidebar has selected, several agents joined side by side.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { TypingIndicator } from '../src/components/TypingIndicator';
import { typingInView } from '../src/lib/typing';
import type { Agent, TypingEntry } from '../src/lib/api';

afterEach(cleanup);

const entries: TypingEntry[] = [
  { name: 'boss', phase: 'thinking' },
  { name: 'ruben', phase: 'working' },
];

const agents: Agent[] = [
  { name: 'ruben', project: 'TaskFlow' },
  { name: 'marvin', project: 'ImmigApp' },
];

describe('TypingIndicator', () => {
  it('renders nothing when no agent is active', () => {
    const { container } = render(<TypingIndicator entries={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it('shows the display name, the phase and three animated dots', () => {
    const { container } = render(<TypingIndicator entries={[{ name: 'boss', phase: 'typing' }]} />);
    expect(screen.getByText('Boss')).toBeTruthy();
    expect(screen.getByText('is typing')).toBeTruthy();
    expect(container.querySelectorAll('.typing-dots > span')).toHaveLength(3);
  });

  it('separates the name and phase with real whitespace for screen readers', () => {
    const { container } = render(<TypingIndicator entries={[{ name: 'boss', phase: 'working' }]} />);
    expect(container.textContent).toContain('Boss is working');
  });

  it('lists several agents side by side with their own phase', () => {
    render(<TypingIndicator entries={entries} />);
    expect(screen.getByText('Boss')).toBeTruthy();
    expect(screen.getByText('Ruben')).toBeTruthy();
    expect(screen.getByText('is thinking')).toBeTruthy();
    expect(screen.getByText('is working')).toBeTruthy();
  });
});

describe('typingInView', () => {
  it('shows everyone in the all view', () => {
    expect(typingInView(entries, { kind: 'all' }, agents)).toEqual(entries);
  });

  it('shows only the boss in the boss view', () => {
    expect(typingInView(entries, { kind: 'boss' }, agents)).toEqual([entries[0]]);
  });

  it('shows only the selected agent in an agent view', () => {
    expect(typingInView(entries, { kind: 'agent', name: 'ruben' }, agents)).toEqual([entries[1]]);
  });

  it("shows only that project's agents in a project view", () => {
    expect(typingInView(entries, { kind: 'project', name: 'TaskFlow' }, agents)).toEqual([
      entries[1],
    ]);
    expect(typingInView(entries, { kind: 'project', name: 'ImmigApp' }, agents)).toEqual([]);
  });
});
