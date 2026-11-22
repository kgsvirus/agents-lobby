// Ephemeral typing state: the chat's "Boss is typing ..." line. No database,
// no history, no ids - one entry per active agent and a publish only when the
// phase actually changes (reasoning/text deltas are ignored upstream, so this
// map turns over a handful of times per turn).
export type TypingPhase = 'thinking' | 'typing' | 'working';

export interface TypingEntry {
  readonly name: string;
  readonly phase: TypingPhase;
}

export interface TypingTracker {
  /** Records the current phase for an agent; 'done' clears the entry. */
  note(name: string, phase: TypingPhase | 'done', at?: number): void;
  /** Drops entries that produced no event for longer than the ttl (a lost end
   *  event must never leave a permanent "typing" line). */
  sweep(now?: number): void;
  snapshot(): TypingEntry[];
  /** Listener receives (name, null) when an entry clears. */
  subscribe(listener: (name: string, phase: TypingPhase | null) => void): () => void;
}

export interface TypingTrackerOptions {
  readonly ttlMs?: number;
}

/** Liveness fallback for a LOST end event, not a duration limit on a tool: a
 *  shell or build can run silently for many minutes and must keep its line.
 *  Matches the reply buffer's stale window. */
const DEFAULT_TTL_MS = 15 * 60_000;

export function createTypingTracker(opts: TypingTrackerOptions = {}): TypingTracker {
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  const entries = new Map<string, { phase: TypingPhase; at: number }>();
  const listeners = new Set<(name: string, phase: TypingPhase | null) => void>();
  const emit = (name: string, phase: TypingPhase | null): void => {
    for (const listener of listeners) listener(name, phase);
  };

  return {
    note(name, phase, at = Date.now()) {
      if (phase === 'done') {
        if (!entries.delete(name)) return;
        emit(name, null);
        return;
      }
      const previous = entries.get(name);
      entries.set(name, { phase, at });
      if (previous?.phase !== phase) emit(name, phase);
    },
    sweep(now = Date.now()) {
      for (const [name, entry] of [...entries]) {
        if (now - entry.at > ttlMs) {
          entries.delete(name);
          emit(name, null);
        }
      }
    },
    snapshot() {
      return [...entries].map(([name, entry]) => ({ name, phase: entry.phase }));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
