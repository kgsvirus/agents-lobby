// Metrics module - usage refresh worker (spec 6.3). Additive per-session
// backfill and incremental watermark refresh: every tick reads the live
// session list once, selects candidates (no state row, or the watermark
// differs from the session's updatedAt), and processes at most `batch`
// sessions sequentially. Fetches are awaited OUTSIDE any transaction (writes
// are synchronous, so no transaction is ever open across an await).
import type { OpenCodeMessageUsage, OpenCodeTokenCounts, OpenCodeUsagePort, OpenCodeUsageSession } from '../../../integrations/opencode/index.js';
import type { UsageDailyRow, UsageRepository, UsageSessionStateRow, UsageStateWrite } from '../infrastructure/usage-repository.js';

type RefreshPort = Pick<OpenCodeUsagePort, 'listAllSessions' | 'listSessionMessages'>;

export interface UsageRefreshServiceOptions {
  port: RefreshPort;
  repo: UsageRepository;
  now?: () => Date;
  /** Sessions processed per tick (spec 6.3 METRICS_USAGE_BATCH). */
  batch?: number;
  /** Interval between automatic ticks. */
  tickMs?: number;
  /** Minimum interval between requestTick()-triggered ticks. */
  requestMinIntervalMs?: number;
}

/** Aggregate one session's messages into per-(UTC day, model) usage rows.
 *  Messages without tokens (user messages) and messages without a usable
 *  timestamp are skipped; a missing counter counts as zero; model '' when the
 *  message has no model. */
export function aggregateMessages(messages: readonly OpenCodeMessageUsage[]): Omit<UsageDailyRow, 'sessionId'>[] {
  const acc = new Map<string, Omit<UsageDailyRow, 'sessionId'>>();
  for (const message of messages) {
    if (message.tokens === null || message.createdMs === null) continue;
    const day = new Date(message.createdMs).toISOString().slice(0, 10);
    const model = message.model ?? '';
    const key = `${day}\u0000${model}`;
    const row = acc.get(key) ?? { day, model, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
    const t: OpenCodeTokenCounts = message.tokens;
    row.input += t.input ?? 0;
    row.output += t.output ?? 0;
    row.reasoning += t.reasoning ?? 0;
    row.cacheRead += t.cacheRead ?? 0;
    row.cacheWrite += t.cacheWrite ?? 0;
    acc.set(key, row);
  }
  return [...acc.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.model < b.model ? -1 : a.model > b.model ? 1 : 0));
}

export class UsageRefreshService {
  readonly #port: RefreshPort;
  readonly #repo: UsageRepository;
  readonly #now: () => Date;
  readonly #batch: number;
  readonly #tickMs: number;
  readonly #requestMinIntervalMs: number;
  #running = false;
  #lastFinishedAt = Number.NEGATIVE_INFINITY;
  #interval: NodeJS.Timeout | null = null;
  #startupTimer: NodeJS.Timeout | null = null;

  constructor(options: UsageRefreshServiceOptions) {
    this.#port = options.port;
    this.#repo = options.repo;
    this.#now = options.now ?? (() => new Date());
    this.#batch = options.batch ?? 10;
    this.#tickMs = options.tickMs ?? 60_000;
    this.#requestMinIntervalMs = options.requestMinIntervalMs ?? 60_000;
  }

  /** Unref'd interval every `tickMs`, plus one tick shortly after startup
   *  (spec 6.3). Safe to call twice. */
  start(): void {
    if (this.#interval !== null) return;
    this.#interval = setInterval(() => {
      void this.tick();
    }, this.#tickMs);
    this.#interval.unref();
    this.#startupTimer = setTimeout(() => {
      void this.tick();
    }, 1_000);
    this.#startupTimer.unref();
  }

  stop(): void {
    if (this.#interval !== null) {
      clearInterval(this.#interval);
      this.#interval = null;
    }
    if (this.#startupTimer !== null) {
      clearTimeout(this.#startupTimer);
      this.#startupTimer = null;
    }
  }

  /** Fire-and-forget trigger for the overview GET (spec 6.3): rate-limited to
   *  one tick per `requestMinIntervalMs` and skipped while a run is active. */
  requestTick(): void {
    if (this.#running) return;
    if (this.#now().getTime() - this.#lastFinishedAt < this.#requestMinIntervalMs) return;
    void this.tick();
  }

  /** One refresh run. Coalesced: a call while a run is active returns
   *  immediately without starting a second run. */
  async tick(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      const window = await this.#port.listAllSessions();
      const states = new Map<string, UsageSessionStateRow>(this.#repo.listStates().map((state) => [state.sessionId, state]));
      const candidates = window.sessions.filter((session) => {
        const state = states.get(session.id);
        if (state === undefined) return true;
        // A session with no updatedAt is only processed while it has no state
        // row; afterwards its null watermark equals its null updatedAt.
        return state.watermarkUpdated !== session.updatedAt;
      });
      // Oldest refreshed_at first; a session with no state row has never been
      // refreshed and sorts as the oldest (empty string < any timestamp).
      candidates.sort((a, b) => {
        const ra = states.get(a.id)?.refreshedAt ?? '';
        const rb = states.get(b.id)?.refreshedAt ?? '';
        return ra < rb ? -1 : ra > rb ? 1 : 0;
      });
      for (const session of candidates.slice(0, this.#batch)) {
        await this.#refreshOne(session, states.get(session.id) ?? null);
      }
    } finally {
      this.#running = false;
      this.#lastFinishedAt = this.#now().getTime();
    }
  }

  async #refreshOne(session: OpenCodeUsageSession, existing: UsageSessionStateRow | null): Promise<void> {
    const refreshedAt = this.#now().toISOString();
    try {
      const { messages, truncated } = await this.#port.listSessionMessages(session.id);
      const rows = aggregateMessages(messages).map((row) => ({ sessionId: session.id, ...row }));
      const state: UsageStateWrite = {
        directory: session.directory,
        // Truncated paging keeps what was read but still advances the
        // watermark: no retry while the session itself is unchanged.
        watermarkUpdated: session.updatedAt,
        status: truncated ? 'truncated' : 'ok',
        error: null,
        refreshedAt,
      };
      this.#repo.writeSession(session.id, rows, state);
    } catch (error) {
      // Fetch error: record the error text only, keep the watermark unchanged
      // (so the session is retried) and keep the previous usage rows.
      this.#repo.recordFetchError(session.id, {
        directory: session.directory,
        watermarkUpdated: existing?.watermarkUpdated ?? null,
        status: existing?.status ?? 'ok',
        error: error instanceof Error ? error.message : String(error),
        refreshedAt,
      });
    }
  }
}
