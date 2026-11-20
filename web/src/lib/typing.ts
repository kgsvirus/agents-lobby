import type { Agent, TypingEntry, View } from './api';

/** Which typing entries belong to the sidebar's current view. Same membership
 *  rule as isVisible(): boss view = the boss; project view = its agents. */
export const typingInView = (
  entries: TypingEntry[],
  view: View,
  agents: Agent[],
): TypingEntry[] => {
  if (view.kind === 'all') return entries;
  if (view.kind === 'boss') return entries.filter((e) => e.name === 'boss');
  if (view.kind === 'agent') return entries.filter((e) => e.name === view.name);
  const members = new Set(
    agents.filter((a) => a.project === view.name).map((a) => a.name),
  );
  return entries.filter((e) => members.has(e.name));
};
