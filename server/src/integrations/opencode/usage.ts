// OpenCode integration - usage operations (integrations/opencode/usage.ts).
//
// The full-paging reads the metrics module needs: one complete session list,
// the model catalog and a per-session message list. Separate from the presence
// port (sessions.ts), whose 300-session window is a liveness probe, not an
// audit read. Loose parsing: a wrong-typed or absent known field becomes null
// without failing the page; the page itself fails only when `data` is not an
// array or an item lacks a non-empty string `id`.
import { z } from 'zod';
import type { OpenCodeHttpClient } from './client.js';
import { toPortError } from './errors.js';

export type OpenCodeUsageOutcome = 'succeeded' | 'failed' | 'interrupted';

/** Per-counter token usage. `null` = the upstream did not carry that counter
 *  in a usable form (downstream treats null as 0). */
export interface OpenCodeTokenCounts {
  readonly input: number | null;
  readonly output: number | null;
  readonly reasoning: number | null;
  readonly cacheRead: number | null;
  readonly cacheWrite: number | null;
}

export interface OpenCodeUsageSession {
  readonly id: string;
  /** ISO from `time.updated` (epoch ms); null when absent/wrong-typed. */
  readonly updatedAt: string | null;
  /** The session agent FILE (a profile), not an identity. */
  readonly agent: string | null;
  /** Catalog model id, normalized from the captured shape (plain string or
   *  nested `{ id }` object). */
  readonly model: string | null;
  /** `location.directory`; null when absent/wrong-typed. */
  readonly directory: string | null;
  /** Kept only when it is one of the three known strings. */
  readonly outcome: OpenCodeUsageOutcome | null;
  /** null = no tokens object on the session. */
  readonly tokens: OpenCodeTokenCounts | null;
}

export interface OpenCodeUsageSessionWindow {
  readonly sessions: OpenCodeUsageSession[];
  /** The safety cap ended the read while the upstream still had pages. */
  readonly truncated: boolean;
  /** How many sessions the window holds at most. */
  readonly limit: number;
}

export interface OpenCodeMessageUsage {
  readonly id: string;
  /** `time.created` (epoch ms); null when absent/wrong-typed. */
  readonly createdMs: number | null;
  readonly model: string | null;
  /** null for messages without usage (user messages). */
  readonly tokens: OpenCodeTokenCounts | null;
}

export interface OpenCodeModelRates {
  /** Catalog id (the id cost lookups use). */
  readonly model: string;
  /** USD per 1M tokens (the catalog fixture pins the unit). */
  readonly rateIn: number;
  readonly rateOut: number;
  readonly rateCacheRead: number;
}

export interface OpenCodeUsagePort {
  /** One full session read: every page, up to the safety cap. */
  listAllSessions(): Promise<OpenCodeUsageSessionWindow>;
  /** The model catalog, as usable list prices. */
  listModels(): Promise<OpenCodeModelRates[]>;
  /** Every message of one session, up to the safety cap. */
  listSessionMessages(sessionId: string): Promise<{
    messages: OpenCodeMessageUsage[];
    truncated: boolean;
  }>;
}

// The one required field per item is a non-empty string id; everything else
// passes through loose (extra fields ignored) and is narrowed by helpers that
// turn a wrong type into null.
const usageItemSchema = z.looseObject({ id: z.string().min(1) });
const usagePageSchema = z.looseObject({ data: z.array(usageItemSchema) });
const modelItemSchema = z.looseObject({ id: z.string().min(1) });
const modelListSchema = z.looseObject({ data: z.array(modelItemSchema) });

const SESSION_PAGE_SIZE = 100;
const SESSION_MAX_PAGES = 50;
const SESSION_WINDOW_LIMIT = SESSION_PAGE_SIZE * SESSION_MAX_PAGES; // 5000
const MESSAGE_PAGE_SIZE = 100;
const MESSAGE_MAX_PAGES = 20;

/** Epoch ms inside the Date range (new Date(...).toISOString() throws above
 *  ~8.64e15). */
function readIsoTime(value: unknown): string | null {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 8.64e15
    ? new Date(value).toISOString()
    : null;
}

function readEpochMs(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readNonNegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const OUTCOMES: ReadonlySet<string> = new Set(['succeeded', 'failed', 'interrupted']);

function readOutcome(value: unknown): OpenCodeUsageOutcome | null {
  return typeof value === 'string' && OUTCOMES.has(value)
    ? (value as OpenCodeUsageOutcome)
    : null;
}

/** Catalog-style id from the captured shape: a plain string or a nested
 *  `{ id }` object; anything else is null. */
function readModelId(value: unknown): string | null {
  return readNonEmptyString(value) ?? readNonEmptyString(readRecord(value)?.id);
}

function readTokenCounts(value: unknown): OpenCodeTokenCounts | null {
  const tokens = readRecord(value);
  if (!tokens) return null;
  const cache = readRecord(tokens.cache);
  return {
    input: readNonNegative(tokens.input),
    output: readNonNegative(tokens.output),
    reasoning: readNonNegative(tokens.reasoning),
    cacheRead: readNonNegative(cache?.read),
    cacheWrite: readNonNegative(cache?.write),
  };
}

/** `cursor.next` from the loose envelope; null when the page carries no usable
 *  cursor (end of the read). */
function readCursorNext(value: unknown): string | null {
  return readNonEmptyString(readRecord(value)?.next);
}

function readUsageSession(raw: unknown): OpenCodeUsageSession {
  const item = raw as Record<string, unknown>;
  const time = readRecord(item.time);
  return {
    id: item.id as string,
    updatedAt: time === null ? null : readIsoTime(time.updated),
    agent: readNonEmptyString(item.agent),
    model: readModelId(item.model),
    directory: readNonEmptyString(readRecord(item.location)?.directory),
    outcome: readOutcome(item.outcome),
    tokens: readTokenCounts(item.tokens),
  };
}

export function createUsagePort(client: OpenCodeHttpClient): OpenCodeUsagePort {
  return {
    async listAllSessions() {
      try {
        const sessions: OpenCodeUsageSession[] = [];
        let cursor: string | null = null;
        let truncated = false;
        for (let page = 0; page < SESSION_MAX_PAGES; page += 1) {
          const pathname =
            cursor === null
              ? `/api/session?limit=${SESSION_PAGE_SIZE}`
              : `/api/session?limit=${SESSION_PAGE_SIZE}&cursor=${encodeURIComponent(cursor)}`;
          const raw = await client.request(pathname);
          const parsed = usagePageSchema.safeParse(raw);
          if (!parsed.success) throw new Error('session usage list response failed validation');
          for (const item of parsed.data.data) sessions.push(readUsageSession(item));
          const next = readCursorNext(parsed.data.cursor);
          if (next === null) break;
          cursor = next;
          // The cap ended the read while the upstream still had pages.
          if (page + 1 === SESSION_MAX_PAGES) truncated = true;
        }
        return { sessions, truncated, limit: SESSION_WINDOW_LIMIT };
      } catch (err) {
        throw toPortError('usage session list', err);
      }
    },

    async listModels() {
      try {
        const raw = await client.request('/api/model');
        const parsed = modelListSchema.safeParse(raw);
        if (!parsed.success) throw new Error('model list response failed validation');
        const rates: OpenCodeModelRates[] = [];
        for (const item of parsed.data.data) {
          const record = item as unknown as Record<string, unknown>;
          // Captured shape: `cost` is an array of tier objects; the first tier
          // is the base price. A model with no usable base tier (e.g. a local
          // model with `cost: []`) is skipped - it has no rates, it is not a
          // malformed list.
          const base = Array.isArray(record.cost) ? readRecord(record.cost[0]) : null;
          if (!base) continue;
          const rateIn = readNonNegative(base.input);
          const rateOut = readNonNegative(base.output);
          const rateCacheRead = readNonNegative(readRecord(base.cache)?.read);
          if (rateIn === null || rateOut === null || rateCacheRead === null) continue;
          rates.push({ model: record.id as string, rateIn, rateOut, rateCacheRead });
        }
        return rates;
      } catch (err) {
        throw toPortError('usage model list', err);
      }
    },

    async listSessionMessages(sessionId: string) {
      try {
        const messages: OpenCodeMessageUsage[] = [];
        let cursor: string | null = null;
        let truncated = false;
        const base = `/api/session/${encodeURIComponent(sessionId)}/message`;
        for (let page = 0; page < MESSAGE_MAX_PAGES; page += 1) {
          const pathname =
            cursor === null
              ? `${base}?limit=${MESSAGE_PAGE_SIZE}`
              : `${base}?limit=${MESSAGE_PAGE_SIZE}&cursor=${encodeURIComponent(cursor)}`;
          const raw = await client.request(pathname);
          const parsed = usagePageSchema.safeParse(raw);
          if (!parsed.success) throw new Error('session messages response failed validation');
          for (const item of parsed.data.data) {
            const record = item as unknown as Record<string, unknown>;
            messages.push({
              id: record.id as string,
              createdMs: readEpochMs(readRecord(record.time)?.created),
              model: readModelId(record.model),
              tokens: readTokenCounts(record.tokens),
            });
          }
          const next = readCursorNext(parsed.data.cursor);
          if (next === null) break;
          cursor = next;
          if (page + 1 === MESSAGE_MAX_PAGES) truncated = true;
        }
        return { messages, truncated };
      } catch (err) {
        throw toPortError('usage session messages', err);
      }
    },
  };
}
