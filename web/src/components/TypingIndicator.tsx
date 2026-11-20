import type { TypingEntry } from '../lib/api';

const displayName = (name: string): string =>
  name === 'boss' ? 'Boss' : name.charAt(0).toUpperCase() + name.slice(1);

/** Bottom-left of the conversation, just above the composer. Several agents in
 *  the current view are listed side by side. Ephemeral: driven by SSE `typing`
 *  frames, never by message rows. */
export function TypingIndicator({ entries }: { entries: TypingEntry[] }) {
  if (entries.length === 0) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="-mb-3.5 flex flex-wrap items-baseline gap-x-4 py-1 text-xs text-muted-foreground"
    >
      {entries.map((entry) => (
        <span key={entry.name} className="inline-flex items-baseline gap-1">
          <span>
            <span className="font-medium text-foreground">{displayName(entry.name)}</span>
            {' '}is {entry.phase}
          </span>
          <span className="typing-dots" aria-hidden="true">
            <span>.</span>
            <span>.</span>
            <span>.</span>
          </span>
        </span>
      ))}
    </div>
  );
}
