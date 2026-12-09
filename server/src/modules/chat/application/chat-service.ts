// Chat application - message routing, fan-out and prompt-to-boss
// (bridge.mjs ports, post-cutover: send-only reporting). Classification policy
// lives here in domain terms only: the boss-only filter compares a normalized
// item's `to` against the boss identity, and echo detection compares the body
// against prompts THIS application itself delivered. No OpenCode wire shapes,
// no Fastify, no drizzle.
import { AppError } from '../../../shared/errors/index.js';
// Through the adapter's ENTRY SURFACE (the documented split point, exported
// consciously from index.ts): NormalizedEvent is the neutral event type.
import type { NormalizedEvent } from '../../../integrations/opencode/index.js';
import type {
  MessagePage,
  MessageQuery,
  NewMessage,
  WireMessageRow,
} from '../domain/message.js';
import { isPairAllowed } from '../domain/allowlist.js';
import { agentsWithRole, roleOfPrincipal } from '../domain/roles.js';
import { composePrompt, isComposablePeerName, parsePromptSender, type PromptSender } from '../domain/prefix.js';
import type { ChatDeliverySummary, ChatDeps, PeerAllowlist, RegistryEntry, RegistrySnapshot } from './ports.js';

/** Total ingest busy-retry budget (review round 3, final-review fix 2). The
 *  driver busy_timeout (openDatabase, 5 s) is the FIRST line: BEGIN IMMEDIATE
 *  waits for the write lock. Every attempt's driver wait is CAPPED to
 *  BUSY_ATTEMPT_CAP_MS so one contended capture cannot park the process, and
 *  the retries are separated by an ASYNC nap that yields the event loop. */
const BUSY_RETRY_BUDGET_MS = 15_000;

/** Per-attempt cap on the driver's SYNCHRONOUS busy wait (ms). better-sqlite3
 *  is synchronous: SQLite's busy handler parks the JS thread for the whole
 *  busy_timeout, so an attempt must never wait long. 250 ms bounds the
 *  worst-case stall of unrelated HTTP/SSE handling, and the async nap between
 *  attempts yields the loop (final-review fix 2). Residual bound, honestly
 *  stated: a non-busy statement can still block on an fsync-scale write, and
 *  the driver's busy-wait granularity adds its last sleep past the cap - the
 *  cap plus one such quantum is the irreducible synchronous slice. */
const BUSY_ATTEMPT_CAP_MS = 250;

/** A turn marked active but silent for longer than this is treated as idle: a
 *  lost `done` event must not keep a session "active" forever (it would block
 *  the inbound fallback that flushes a stranded answer). Longer than any normal
 *  tool run, short enough that the next inbound still cleans up. */
const STALE_ACTIVE_MS = 15 * 60_000;

/** Async backoff nap between busy retries - setTimeout, so the event loop runs
 *  (timers, HTTP, SSE) while another connection holds the write lock. */
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The SQLITE_BUSY FAMILY (review round 4): better-sqlite3 surfaces SQLite's
 *  EXTENDED result codes as `err.code` - its constants table maps
 *  SQLITE_BUSY_RECOVERY / SQLITE_BUSY_SNAPSHOT / SQLITE_BUSY_TIMEOUT
 *  (constants.cpp 101-102) - so the retry must recognize the primary code
 *  AND the `SQLITE_BUSY_` prefix, while still failing fast on non-busy
 *  errors. */
function isBusyError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === 'SQLITE_BUSY' || (code !== undefined && code.startsWith('SQLITE_BUSY_'));
}

/** The boss's fixed identity. The bridge resolves the boss session to the
 *  literal role name "boss" and never uses the registry entry's own name
 *  (bridge.mjs:162,187 - see createSessionResolver). */
const BOSS = 'boss';

/** bridge.mjs:351 - `from || "unknown"`: truthiness over ANY JSON type; the
 *  raw truthy value reaches the store AS-IS (SQLite TEXT affinity coerces
 *  truthy scalars identically on node:sqlite and better-sqlite3; values the
 *  driver cannot bind reject at the store). The cast only satisfies the
 *  repository's string contract - nothing is written for values the store
 *  rejects (the webhook path maps that to the blanket-catch 400). */
function webhookSender(from: unknown): string {
  return (from || 'unknown') as string;
}

export interface SendInput {
  readonly to: string | readonly string[];
  readonly message: string;
  readonly from?: string;
  /** True when `from` came from a credential (peer path): the allowlist,
   *  prefix reservation and idempotency rules apply. False/absent = the legacy
   *  body-`from` mode (human | boss only). */
  readonly authenticated?: boolean;
  /** Client idempotency key of an explicit peer send (`msg_...`). */
  readonly messageId?: string;
}

export interface SendResult {
  readonly sent: string[];
  readonly skipped: string[];
  /** Echo of the archived idempotency key (absent in legacy mode). */
  readonly messageId?: string;
  /** Authority D3: true when the response is the existing logical message. */
  readonly duplicate?: boolean;
  /** Recipients whose delivery is created, sending, unknown or expired. */
  readonly pending?: string[];
}

/** Peer idempotency keys: `msg_` + url-safe characters, so the same value can
 *  be handed to OpenCode's prompt id if that is ever proven idempotent. */
const PEER_MESSAGE_ID = /^msg_[A-Za-z0-9_-]+$/;

/** Everything a peer may never compose: the two authority prefixes. Matched
 *  case-insensitively and tolerating spacing (`boss:`, `BOSS:`, `Human :`). */
const RESERVED_PREFIX = /^(human|boss)\s*:/i;

function senderOf(name: string): PromptSender {
  if (name === 'human') return { kind: 'human' };
  if (name === BOSS) return { kind: 'boss' };
  return { kind: 'peer', name };
}

export class ChatService {
  /** Per-session reply buffer: an assistant turn can emit several text parts
   *  (narration, tool call, final answer). The chat archives ONE row per turn -
   *  the last part on success, all parts joined when the turn was interrupted -
   *  so the human reads answers, not narration. Only the boss's own session is
   *  buffered; agent replies are not chat messages (send-only reporting). */
  readonly #replyBuffer = new Map<string, Array<{ readonly ts: string; readonly body: string }>>();
  /** Parts whose archive failed: retried as one interrupted row, never mixed
   *  into the turn buffer. */
  readonly #stranded = new Map<string, Array<{ readonly ts: string; readonly body: string }>>();
  /** Session -> last activity stamp: a turn is "running" while it keeps
   *  emitting activity, however long. */
  readonly #lastActivity = new Map<string, number>();
  /** Recently delivered prompt texts per target session, so the inbox echo of
   *  a /send is not archived a second time. Bounded: a session keeps at most
   *  the last 20 deliveries. */
  readonly #pendingEcho = new Map<string, string[]>();
  /** Ingest serialization (final-review fix round 2). The ingest retry loop
   *  reads, temporarily caps and restores the SHARED connection's
   *  busy_timeout; with the synchronous nap gone, two overlapping saves could
   *  interleave there - one reading the other's temporary cap as its
   *  "original" and restoring that lowered value for good. Every #save queues
   *  behind the previous one, so each critical section sees the configured
   *  value. Waiters AWAIT (async queue); nothing blocks the event loop. */
  #ingestChain: Promise<unknown> = Promise.resolve();
  readonly #store: ChatDeps['store'];
  readonly #registry: ChatDeps['registry'];
  readonly #ports: ChatDeps['ports'];
  /** Optional coordination recorder; absent = legacy send behavior. */
  readonly #delivery: ChatDeps['delivery'];
  readonly #busyRetryBudgetMs: number;
  /** Allowlist reader (fresh per send). Undefined = peer messaging is off. */
  readonly #readAllowlist: ChatDeps['readAllowlist'];

  constructor(deps: ChatDeps) {
    this.#store = deps.store;
    this.#registry = deps.registry;
    this.#ports = deps.ports;
    this.#delivery = deps.delivery;
    this.#busyRetryBudgetMs = deps.busyRetryBudgetMs ?? BUSY_RETRY_BUDGET_MS;
    this.#readAllowlist = deps.readAllowlist;
  }

  // --- Queries --------------------------------------------------------------

  /** GET /api/messages (bridge.mjs:266-286): view routing; project views
   *  resolve their agent member names from the per-request registry read. */
  async queryMessages(query: MessageQuery): Promise<MessagePage> {
    let agents: string[] = [];
    if (query.view.startsWith('project:')) {
      const registry = await this.#registry.read();
      agents = registry.agents
        .filter((a) => a.project === query.view.slice('project:'.length))
        .map((a) => a.name);
    }
    return this.#store.query({ ...query, agents });
  }

  /** GET /api/last-activity (bridge.mjs:288-294): per-view latest ts over the
   *  registry's agent names; project views aggregate client-side. */
  async lastActivity(): Promise<Record<string, string | null>> {
    const registry = await this.#registry.read();
    return this.#store.lastActivity(registry.agents.map((a) => a.name));
  }

  // --- Capture (send-only reporting) -----------------------------------------

  /** Consumes one normalized OpenCode event.
   *  - inbox: only the BOSS session's input is chat history (echo-suppressed
   *    against prompts this service delivered); agent session input is not.
   *  - reply: only the BOSS's own text is buffered for the turn; an agent's
   *    answer is not a chat message - a peer reports with an explicit /send.
   *  - activity: the composition root routes it to the typing tracker and,
   *    through `noteActivity`, keeps the per-turn buffer's execution state. */
  async handleEvent(event: NormalizedEvent): Promise<void> {
    if (event.kind === 'activity') return;
    if (event.kind === 'inbox') {
      // A running turn is not a boundary (delivery: queue can enqueue mid-turn).
      // An idle session with buffered text means the turn end was lost: archive
      // it before the inbound. A failing flush must never cost the inbound.
      if (!this.#isRunning(event.sessionId)) {
        try {
          await this.flushTurn(event.sessionId, 'interrupted');
        } catch (err) {
          console.error('[chat] stranded-turn flush before inbound failed (inbound still archived):', err);
        }
      }
      if (event.to !== BOSS) return; // agent session input is not chat history
      // Skip the synthetic echo of a prompt this service delivered (/send
      // archives the row itself); everything else is genuine input.
      if (this.#consumeEcho(event.sessionId, event.body)) return;
      const parsed = parsePromptSender(event.body);
      const from =
        parsed === null ? 'human' : parsed.kind === 'peer' ? parsed.name : parsed.kind === 'boss' ? BOSS : 'human';
      await this.#save({
        ts: event.ts,
        from,
        to: BOSS,
        body: event.body,
        sessionId: event.sessionId,
      }, true);
      return;
    }

    if (event.from !== BOSS) return;
    const parts = this.#replyBuffer.get(event.sessionId) ?? [];
    parts.push({ ts: event.ts, body: event.body });
    this.#replyBuffer.set(event.sessionId, parts);
  }

  /** Tracks a session's turn state.
   *  - `turn === 'start'`: a new turn began. Anything still buffered belongs to
   *    a turn whose end was never seen (a lost `done`), so it is archived as
   *    interrupted BEFORE this turn's parts are collected - that is what makes
   *    a stranded answer recoverable even when the next turn came from an
   *    already-queued prompt (no inbound event fires).
   *  - `turn === 'end'` (or phase `done`): the turn is over; the buffer must
   *    already have been flushed by the caller.
   *  - any other phase only refreshes the liveness stamp: a turn is "running"
   *    while it keeps emitting activity, however long that lasts. */
  async noteActivity(
    sessionId: string,
    phase: 'thinking' | 'typing' | 'working' | 'done',
    turn?: 'start' | 'end',
  ): Promise<void> {
    if (turn === 'start') {
      // Anything still buffered belongs to a turn whose end was lost. A failed
      // archive moves the parts to the retry queue instead of mixing them into
      // the new turn.
      try {
        await this.flushTurn(sessionId, 'interrupted');
      } catch (err) {
        console.error('[chat] stranded-turn flush at turn start failed:', err);
      }
      this.#lastActivity.set(sessionId, Date.now());
      return;
    }
    if (turn === 'end' || phase === 'done') {
      this.#lastActivity.delete(sessionId);
      return;
    }
    this.#lastActivity.set(sessionId, Date.now());
  }

  /** A turn is running while it emitted activity within STALE_ACTIVE_MS. A
   *  silent session is idle: a lost end event must not look "active" forever. */
  #isRunning(sessionId: string): boolean {
    const last = this.#lastActivity.get(sessionId);
    if (last === undefined) return false;
    if (Date.now() - last > STALE_ACTIVE_MS) {
      this.#lastActivity.delete(sessionId);
      return false;
    }
    return true;
  }

  /** Archives the buffered turn for a session: ONE row - the last text part on
   *  success, every part joined when the turn failed or was interrupted (so a
   *  partial answer is never lost). Idempotent: a second call finds no buffer.
   *  A failed save moves the parts to the stranded queue (never back into the
   *  turn buffer, where a later "succeeded" archive would keep only the last
   *  part and drop them); the next flush, sweep or shutdown retries them. */
  async flushTurn(
    sessionId: string,
    outcome: 'succeeded' | 'interrupted' = 'succeeded',
  ): Promise<void> {
    await this.#retryStranded(sessionId);
    const parts = this.#replyBuffer.get(sessionId);
    if (parts === undefined || parts.length === 0) return;
    this.#replyBuffer.delete(sessionId);
    const last = parts[parts.length - 1]!;
    const body = outcome === 'interrupted' ? parts.map((p) => p.body).join('\n') : last.body;
    try {
      await this.#save({ ts: last.ts, from: BOSS, to: 'human', body, sessionId }, true);
    } catch (err) {
      this.#stranded.set(sessionId, [...(this.#stranded.get(sessionId) ?? []), ...parts]);
      throw err;
    }
  }

  /** Retries parts whose archive failed earlier, as ONE interrupted row. They
   *  are kept apart from the turn buffer so a later "succeeded" archive can
   *  never keep only the last part. Throws if the retry itself fails (the parts
   *  stay queued). */
  async #retryStranded(sessionId: string): Promise<void> {
    const parts = this.#stranded.get(sessionId);
    if (parts === undefined || parts.length === 0) return;
    this.#stranded.delete(sessionId);
    const last = parts[parts.length - 1]!;
    try {
      await this.#save(
        { ts: last.ts, from: BOSS, to: 'human', body: parts.map((p) => p.body).join('\n'), sessionId },
        true,
      );
    } catch (err) {
      this.#stranded.set(sessionId, [...parts, ...(this.#stranded.get(sessionId) ?? [])]);
      throw err;
    }
  }


  /** Sweep: parts buffered past `maxAgeMs` on an IDLE session are stranded (a
   *  lost turn end, or text arriving after it). Archived as interrupted so the
   *  answer is not invisible forever; a running turn is never touched. The
   *  buffer is re-read each iteration: an awaited flush can empty and refill
   *  it, and a stale snapshot must never archive fresh parts. */
  async sweepReplies(maxAgeMs: number): Promise<void> {
    for (const sessionId of [...this.#stranded.keys()]) {
      try {
        await this.#retryStranded(sessionId);
      } catch (err) {
        console.error(`[chat] stranded retry failed for ${sessionId}:`, err);
      }
    }
    for (const sessionId of [...this.#replyBuffer.keys()]) {
      const parts = this.#replyBuffer.get(sessionId);
      if (parts === undefined || parts.length === 0) continue;
      if (this.#isRunning(sessionId)) continue;
      const oldest = parts[0];
      if (oldest === undefined || Date.now() - Date.parse(oldest.ts) < maxAgeMs) continue;
      try {
        await this.flushTurn(sessionId, 'interrupted');
      } catch (err) {
        console.error(`[chat] stranded-turn sweep failed for ${sessionId}:`, err);
      }
    }
  }

  /** Shutdown: archive every buffered turn and every failed-save queue as an
   *  interrupted row. Without this, a restart mid-turn silently loses the
   *  answer (both maps are process memory). Never throws - the process is
   *  closing. */
  async flushAll(): Promise<void> {
    // Loop: a failed save queues its parts for retry, and a snapshot taken
    // once could miss them. Bounded so a failing store cannot spin at shutdown.
    for (let pass = 0; pass < 3; pass++) {
      if (this.#replyBuffer.size === 0 && this.#stranded.size === 0) break;
      for (const sessionId of [...this.#replyBuffer.keys()]) {
        try {
          await this.flushTurn(sessionId, 'interrupted');
        } catch (err) {
          console.error(`[chat] shutdown flush failed for ${sessionId}:`, err);
        }
      }
      for (const sessionId of [...this.#stranded.keys()]) {
        try {
          await this.#retryStranded(sessionId);
        } catch (err) {
          console.error(`[chat] shutdown stranded retry failed for ${sessionId}:`, err);
        }
      }
    }
  }

  /** One atomic ingest: message row + message.created event commit together
   *  through the Phase 2 bus transaction (fan-out happens only after commit,
   *  in persisted-id order - the bus contract). `dedupEventCapture` is passed
   *  ONLY by the OpenCode-listener capture paths (inbox items, session
   *  replies); explicit inserts (/send fan-out, /webhook) never dedup.
   *
   *  SQLITE_BUSY must never silently drop a capture (review round 3): every
   *  attempt waits on the write lock under a SHORT driver busy_timeout cap, the
   *  attempts are separated by an ASYNC nap (the event loop keeps running -
   *  timers, HTTP, SSE - final-review fix 2), and the transaction retries until
   *  the budget is exhausted. A busy loser RETRIES - once the lock frees it
   *  either inserts (no duplicate committed meanwhile) or skips (a duplicate
   *  WAS committed meanwhile): dedup-skip and busy-retry are different
   *  outcomes. Only a skip leaves the event log alone (no message.created -
   *  nothing was created, final-review fix 4).
   *
   *  Only after the ENTIRE budget is exhausted is the capture given up with a
   *  LOUD `CAPTURE LOST` error carrying the row's IDENTIFYING metadata (from,
   *  to, ts, sessionId, body length) and NOT the body - message content must
   *  never reach the logs (final-review fix 3; the event-stream handler logs
   *  and continues, so that log is the only record of the lost event).
   *
   *  The deadline is re-measured AFTER the nap, then the attempt's driver wait
   *  is capped to the remaining budget (never above the per-attempt cap), so
   *  the total wall-clock ≈ the budget. The capped retries restore the
   *  connection's saved busy_timeout when they finish (success or exhaustion) -
   *  the connection is shared with the registry mirror transactions, which have
   *  no retry loop of their own - and the whole read-cap-restore section is
   *  serialized through #ingestChain (final-review fix round 2): a concurrent
   *  save can never snapshot another save's temporary cap as its "original"
   *  value. */
  async #save(row: NewMessage, dedupEventCapture = false): Promise<WireMessageRow> {
    // Serialize, never block: a second save queues behind the in-flight one
    // and awaits it (the chain only orders; each caller still sees its OWN
    // outcome via `run`).
    const run = this.#ingestChain.then(() => this.#saveAttempt(row, dedupEventCapture));
    this.#ingestChain = run.catch(() => {});
    return run;
  }

  /** One serialized ingest attempt loop (see #save: atomicity, retry budget,
   *  CAPTURE LOST, dedup-skip semantics). */
  async #saveAttempt(row: NewMessage, dedupEventCapture = false): Promise<WireMessageRow> {
    const budget = this.#busyRetryBudgetMs;
    const deadline = Date.now() + budget;
    // Saved BEFORE any cap: the capped attempts must leave the shared
    // connection's busy_timeout exactly as they found it.
    const originalTimeout = this.#store.busyTimeout();
    let napMs = 25;
    let attempts = 0;
    let lastBusyErr: unknown;
    const exhaust = (): never => {
      console.error(
        `[chat] CAPTURE LOST: ingest still SQLITE_BUSY after ${attempts} attempt(s), ${budget}ms budget exhausted - from=${row.from} to=${row.to} ts=${row.ts} sessionId=${row.sessionId} bodyLength=${row.body.length} dedupEventCapture=${dedupEventCapture}`,
        lastBusyErr,
      );
      throw lastBusyErr;
    };
    try {
      for (;;) {
        if (attempts > 0) {
          if (Date.now() >= deadline) exhaust(); // no budget left: do not even nap
          // Backoff FIRST, and ASYNC so the event loop runs while another
          // connection holds the lock; the nap is clipped to the deadline.
          await sleep(Math.min(napMs, Math.max(0, deadline - Date.now())));
          napMs = Math.min(napMs * 2, 500);
          if (Date.now() >= deadline) exhaust(); // nap spent the last of the budget
        }
        const remaining = deadline - Date.now();
        // Bound THIS attempt's synchronous driver wait: the whole point is
        // that a contended capture never parks the process for the budget.
        this.#store.setBusyTimeout(Math.max(1, Math.min(originalTimeout, remaining, BUSY_ATTEMPT_CAP_MS)));
        attempts++;
        try {
          return this.#ports.bus.transaction((persist) => {
            const { row: wire, inserted } = this.#store.insert(row, dedupEventCapture);
            if (inserted) persist('message.created', wire);
            return wire;
          });
        } catch (err) {
          if (!isBusyError(err)) throw err; // non-busy errors fail fast, unchanged
          lastBusyErr = err;
        }
      }
    } finally {
      // Never leave a lowered busy_timeout on the shared connection (the
      // registry mirror writes through it without a retry loop).
      this.#store.setBusyTimeout(originalTimeout);
    }
  }

  // --- /send fan-out (bridge.mjs:390-443) ------------------------------------

  /** Resolve `message` to its recipients and deliver it.
   *
   *  Legacy mode (no credential -> `authenticated` false): `from` is the body
   *  value, human | boss only, unchanged fan-out semantics (bridge.mjs:390-443).
   *
   *  Peer mode (a credential decided `from`): the sender may be an agent. A
   *  peer sends to exactly ONE recipient, must be allowed by the contact
   *  allowlist, and carries a `msg_...` idempotency key. Its exact body is
   *  archived BEFORE delivery (single writer), and the delivery state tracks
   *  confirmation. */
  async sendMessage(input: SendInput): Promise<SendResult> {
    const text = (input.message || '').trim();
    if (!text) throw new AppError(400, 'invalid_input', 'message is required');
    const authenticated = input.authenticated === true;
    const senderName = input.from ?? (authenticated ? '' : 'boss');
    if (!authenticated) {
      if (senderName !== 'human' && senderName !== 'boss') {
        throw new AppError(400, 'invalid_sender', "from must be 'human' or 'boss'");
      }
    } else if (senderName === '') {
      throw new AppError(401, 'unauthorized', 'authenticated sender required');
    }
    // bridge.mjs:399-400 - the bridge fails fast (500) when no OpenCode server
    // URL was discovered, BEFORE resolving targets. Neutral availability
    // check; same status, same message semantics.
    if (!this.#ports.prompts.isAvailable()) {
      throw new AppError(500, 'upstream_unavailable', 'OpenCode server URL not discovered');
    }
    const registry = await this.#registry.read();
    const sender = senderOf(senderName);
    if (sender.kind === 'peer') {
      return this.#sendPeer(sender, input.to, text, registry, input.messageId);
    }
    return this.#sendFromAuthority(senderName, sender, input.to, text, registry, authenticated, input.messageId);
  }

  /** Human | Boss send: existing fan-out, plus the role policy when the sender
   *  authenticated (every resolved recipient role must be permitted). */
  async #sendFromAuthority(
    senderName: string,
    sender: PromptSender,
    to: SendInput['to'],
    text: string,
    registry: RegistrySnapshot,
    authenticated: boolean,
    messageId: string | undefined,
  ): Promise<SendResult> {
    const senderRole = authenticated ? senderName : null;
    const { entries: targets, human } = await this.#resolveRecipients(
      to,
      senderRole,
      registry,
      authenticated,
    );
    if (targets.length === 0 && human) {
      // `to: 'human'` from an authority sender has no session and no agent:
      // report the legacy no-target status instead of a silent empty success.
      throw new AppError(404, 'no_targets', `no matching agents for: ${JSON.stringify(to)}`);
    }
    const promptText = composePrompt(sender, text);

    if (this.#delivery === undefined) {
      // Legacy behavior, kept for callers that have not wired the recorder.
      const results = await Promise.allSettled(
        targets.map((a) => {
          this.#recordEcho(a.session, promptText);
          return this.#ports.prompts.prompt(a.session, promptText);
        }),
      );
      const sent: string[] = [];
      const skipped: string[] = [];
      results.forEach((r, i) => {
        const name = targets[i]?.name;
        if (name === undefined) return;
        (r.status === 'fulfilled' ? sent : skipped).push(name);
      });
      if (sent.length > 0) {
        await this.#save({
          ts: new Date().toISOString(),
          from: senderName,
          to: sent.join(', '),
          body: text,
          sessionId: null,
        });
      }
      return { sent, skipped };
    }

    const delivery = this.#delivery;
    const labels = targets.map((a) => a.name);
    const toLabel = labels.join(', ');
    const duplicateResult = async (existing: { message: { id: number; text: string; to: string | null }; deliveryState: number }): Promise<SendResult> => {
      const summary = await this.#awaitSummary(existing.message.id);
      if (summary.hasRows) {
        return {
          sent: summary.sent,
          skipped: summary.skipped,
          ...(summary.pending.length === 0 ? {} : { pending: summary.pending }),
          ...(messageId === undefined ? {} : { messageId, duplicate: true }),
        };
      }
      if (existing.deliveryState === 0) {
        return {
          sent: [],
          skipped: [],
          pending: labels,
          ...(messageId === undefined ? {} : { messageId, duplicate: true }),
        };
      }
      return existing.deliveryState === 1
        ? { sent: labels, skipped: [], ...(messageId === undefined ? {} : { messageId, duplicate: true }) }
        : { sent: [], skipped: labels, ...(messageId === undefined ? {} : { messageId, duplicate: true }) };
    };

    if (messageId !== undefined) {
      const existing = this.#store.findOwnMessage(messageId, senderName);
      if (existing !== null) {
        if (existing.message.text !== text || existing.message.to !== toLabel) {
          throw new AppError(409, 'idempotency_conflict', 'the client messageId was reused with different content');
        }
        return duplicateResult(existing);
      }
    }

    let saved: { id: number };
    try {
      saved = await this.#save({
        ts: new Date().toISOString(),
        from: senderName,
        to: toLabel,
        body: text,
        sessionId: null,
        deliveryState: 0,
        ...(messageId === undefined ? {} : { messageId }),
      });
    } catch (err) {
      if (messageId !== undefined && this.#store.isMessageIdConflict(err)) {
        const raced = this.#store.findOwnMessage(messageId, senderName);
        if (raced !== null) {
          if (raced.message.text !== text || raced.message.to !== toLabel) {
            throw new AppError(409, 'idempotency_conflict', 'the client messageId was reused with different content');
          }
          return duplicateResult(raced);
        }
      }
      throw err;
    }

    const handles = delivery.record({
      messageId: saved.id,
      sender: senderName,
      recipients: targets.map((a) => ({ name: a.name, session: a.session })),
      human: false,
      text,
      promptText,
    });
    if (handles.length > 0) {
      const results = await Promise.all(
        handles.map((handle) => {
          this.#recordEcho(handle.session, promptText);
          return delivery.dispatch(handle, promptText);
        }),
      );
      const sent: string[] = [];
      const skipped: string[] = [];
      const pending: string[] = [];
      results.forEach((result, i) => {
        const handle = handles[i];
        if (handle === undefined) return;
        if (result.state === 'accepted') sent.push(handle.recipient);
        else if (result.state === 'failed') skipped.push(handle.recipient);
        else pending.push(handle.recipient);
      });
      delivery.refreshProjection(saved.id, { noIntended: labels.length === 0 });
      return {
        sent,
        skipped,
        ...(pending.length === 0 ? {} : { pending }),
        ...(messageId === undefined ? {} : { messageId, duplicate: false }),
      };
    }

    // Recorder insert failed best-effort: keep the message and prompt directly.
    // P0.3 reconciliation owns the missing delivery rows.
    const results = await Promise.allSettled(
      targets.map((a) => {
        this.#recordEcho(a.session, promptText);
        return this.#ports.prompts.prompt(a.session, promptText);
      }),
    );
    const sent: string[] = [];
    const skipped: string[] = [];
    results.forEach((r, i) => {
      const name = targets[i]?.name;
      if (name === undefined) return;
      (r.status === 'fulfilled' ? sent : skipped).push(name);
    });
    if (sent.length === targets.length) this.#store.markDeliverySent(saved.id);
    return { sent, skipped, ...(messageId === undefined ? {} : { messageId, duplicate: false }) };
  }

  /** Resolve a `to` value into recipients, applying the ROLE policy.
   *
   *  Precedence per token: `human`, `boss`, then a ROLE name (all its holders),
   *  then an agent name. Policy is enforced only when `enforcePolicy` is set
   *  (authenticated callers); the legacy unauthenticated path keeps its old
   *  name/`all` behaviour. A role-less agent is unaddressable. */
  async #resolveRecipients(
    to: SendInput['to'],
    senderRole: string | null,
    registry: RegistrySnapshot,
    enforcePolicy: boolean,
  ): Promise<{ entries: RegistryEntry[]; human: boolean }> {
    const allowlist = enforcePolicy ? await this.#allowlist() : {};
    const permit = (recipientRole: string | null, label: string): void => {
      if (!enforcePolicy) return;
      if (senderRole === null) {
        // Fail CLOSED: a policy check with no sender role is a bug, never a pass.
        throw new AppError(403, 'no_role', 'sender has no role and cannot be checked against the policy');
      }
      if (recipientRole === null) {
        throw new AppError(403, 'no_role', `${label} has no role and cannot be addressed`);
      }
      if (!isPairAllowed(allowlist, senderRole, recipientRole)) {
        throw new AppError(403, 'forbidden_pair', `${senderRole} may not send to ${recipientRole} (${label})`);
      }
    };
    const push = (entries: RegistryEntry[], agent: RegistryEntry): void => {
      // Identity is the SESSION: duplicate agent names are valid registry
      // content and must each be prompted; the same session twice is not.
      if (!entries.some((e) => e.session === agent.session)) entries.push(agent);
    };
    /** Explicit lists follow REGISTRY order, like the legacy fan-out. */
    const ordered = (entries: RegistryEntry[]): RegistryEntry[] =>
      [...entries].sort((a, b) => registry.agents.indexOf(a) - registry.agents.indexOf(b));

    if (to === 'all') {
      const entries: RegistryEntry[] = [];
      for (const agent of registry.agents) {
        if (enforcePolicy) {
          if (agent.role === undefined || senderRole === null) continue;
          if (!isPairAllowed(allowlist, senderRole, agent.role)) continue;
        }
        push(entries, agent);
      }
      if (entries.length === 0) {
        throw new AppError(404, 'no_targets', `no matching agents for: ${JSON.stringify(to)}`);
      }
      return { entries, human: false };
    }

    const tokens = Array.isArray(to) ? to : [to];
    if (tokens.length === 0) {
      // Legacy pin: an EMPTY array is the bridge's no-targets 404, message
      // text included (bridge.mjs:405-412).
      throw new AppError(404, 'no_targets', `no matching agents for: ${JSON.stringify(to)}`);
    }
    const entries: RegistryEntry[] = [];
    let human = false;
    for (const token of tokens) {
      if (token === 'human') {
        permit('human', 'human');
        human = true;
        continue;
      }
      if (token === BOSS) {
        if (registry.boss === null) {
          throw new AppError(404, 'no_targets', `no matching agents for: ${JSON.stringify(token)}`);
        }
        permit('boss', 'boss');
        push(entries, registry.boss);
        continue;
      }
      const holders = agentsWithRole(registry, token);
      if (holders.length > 0) {
        permit(token, `role ${token}`);
        for (const holder of holders) push(entries, holder);
        continue;
      }
      // Agent NAME: every entry with that name (duplicate names are valid
      // registry content and each session must be prompted).
      const named = registry.agents.filter((a) => a.name === token);
      if (named.length === 0) {
        throw new AppError(404, 'no_targets', `no matching agents for: ${JSON.stringify(token)}`);
      }
      for (const agent of named) {
        permit(agent.role ?? null, agent.name);
        push(entries, agent);
      }
    }
    return { entries: ordered(entries), human };
  }

  /** Peer send: archive first (exact body + idempotency key), then prompt.
   *  Recipients are resolved by ROLE: a role token fans out to every holder;
   *  `human` is archive-only (no session). */
  async #sendPeer(
    sender: { readonly kind: 'peer'; readonly name: string },
    to: SendInput['to'],
    text: string,
    registry: RegistrySnapshot,
    messageId: string | undefined,
  ): Promise<SendResult> {
    if (RESERVED_PREFIX.test(text)) {
      throw new AppError(400, 'reserved_prefix', 'a peer message may not begin with "Human:" or "Boss:"');
    }
    if (to === 'all' || Array.isArray(to)) {
      throw new AppError(403, 'forbidden_pair', 'a peer sends to one recipient or role (no "all", no list)');
    }
    if (messageId === undefined || !PEER_MESSAGE_ID.test(messageId)) {
      throw new AppError(400, 'invalid_message_id', 'messageId is required for peer sends (format msg_<id>)');
    }
    const senderEntries = registry.agents.filter((a) => a.name === sender.name);
    const senderEntry = senderEntries[0];
    if (senderEntry === undefined) {
      throw new AppError(403, 'unknown_sender', `sender is not a registered agent: ${sender.name}`);
    }
    // A duplicated name cannot be told apart: two sessions, one identity. The
    // registry still LISTS duplicates (bridge compatibility), but a peer send
    // from an ambiguous name cannot be attributed, so refuse it.
    if (senderEntries.length > 1) {
      throw new AppError(409, 'ambiguous_sender', `agent name is not unique in the registry: ${sender.name}`);
    }
    // Defence in depth: the principal file is validated at load, but the
    // invariant "a peer name cannot forge a prefix line" is enforced where the
    // prefix is composed, not only where the file is read.
    if (!isComposablePeerName(sender.name)) {
      throw new AppError(403, 'invalid_sender', `sender name cannot be composed into a peer prefix: ${JSON.stringify(sender.name)}`);
    }
    const senderRole = roleOfPrincipal(sender.name, registry);
    if (senderRole === null) {
      throw new AppError(403, 'no_role', `sender has no role and cannot send: ${sender.name}`);
    }
    // Idempotency: a retried send returns the archived row's recipients and
    // prompts nothing again. The lookup is SENDER-SCOPED - keys are client
    // chosen, so one agent must not claim another's.
    const existing = this.#store.findOwnMessage(messageId, sender.name);
    if (existing !== null) {
      const targets = existing.message.to === null ? [] : existing.message.to.split(', ');
      if (this.#delivery !== undefined) {
        const summary = await this.#awaitSummary(existing.message.id);
        if (summary.hasRows) {
          return {
            sent: summary.sent,
            skipped: summary.skipped,
            ...(summary.pending.length === 0 ? {} : { pending: summary.pending }),
            messageId,
          };
        }
        if (existing.deliveryState === 0) {
          return { sent: [], skipped: [], pending: targets, messageId };
        }
      }
      // `sent` means DELIVERED: a row still pending is honestly skipped (the
      // startup reconciliation owns the one retry).
      return existing.deliveryState === 1
        ? { sent: targets, skipped: [], messageId }
        : { sent: [], skipped: targets, messageId };
    }
    const { entries, human } = await this.#resolveRecipients(to, senderRole, registry, true);
    const labels = [...(human ? ['human'] : []), ...entries.map((e) => e.name)];
    const delivered = entries.length > 0;
    let row: { id: number };
    try {
      row = await this.#save({
        ts: new Date().toISOString(),
        from: sender.name,
        to: labels.join(', '),
        body: text,
        sessionId: senderEntry.session,
        messageId,
        deliveryState: this.#delivery !== undefined ? 0 : delivered ? 0 : 1,
      });
    } catch (err) {
      // A concurrent instance may have won the unique-index race with the
      // same key: that is the idempotent hit, not a failure.
      if (!this.#store.isMessageIdConflict(err)) throw err;
      const raced = this.#store.findOwnMessage(messageId, sender.name);
      if (raced === null) throw err;
      const targets = raced.message.to === null ? [] : raced.message.to.split(', ');
      if (this.#delivery !== undefined) {
        const summary = await this.#awaitSummary(raced.message.id);
        if (summary.hasRows) {
          return {
            sent: summary.sent,
            skipped: summary.skipped,
            ...(summary.pending.length === 0 ? {} : { pending: summary.pending }),
            messageId,
          };
        }
        if (raced.deliveryState === 0) return { sent: [], skipped: [], pending: targets, messageId };
      }
      return raced.deliveryState === 1
        ? { sent: targets, skipped: [], messageId }
        : { sent: [], skipped: targets, messageId };
    }

    if (this.#delivery !== undefined) {
      const delivery = this.#delivery;
      const promptText = composePrompt(sender, text);
      const handles = delivery.record({
        messageId: row.id,
        sender: sender.name,
        recipients: entries.map((entry) => ({ name: entry.name, session: entry.session })),
        human,
        text,
        promptText,
      });
      if (handles.length > 0) {
        const results = await Promise.all(
          handles.map((handle) => {
            this.#recordEcho(handle.session, promptText);
            return delivery.dispatch(handle, promptText);
          }),
        );
        const sent: string[] = [];
        const skipped: string[] = [];
        const pending: string[] = [];
        results.forEach((result, i) => {
          const handle = handles[i];
          if (handle === undefined) return;
          if (result.state === 'accepted') sent.push(handle.recipient);
          else if (result.state === 'failed') skipped.push(handle.recipient);
          else pending.push(handle.recipient);
        });
        delivery.refreshProjection(row.id, { noIntended: labels.length === 0 });
        return { sent, skipped, ...(pending.length === 0 ? {} : { pending }), messageId };
      }
      if (human) {
        delivery.refreshProjection(row.id, { noIntended: false });
        const summary = delivery.summary(row.id);
        return summary.hasRows
          ? {
              sent: summary.sent,
              skipped: summary.skipped,
              ...(summary.pending.length === 0 ? {} : { pending: summary.pending }),
              messageId,
            }
          : { sent: ['human'], skipped: [], messageId };
      }
      // Recorder insert failed best-effort: prompt directly; P0.3 reconciles.
    }

    if (!delivered) return { sent: ['human'], skipped: [], messageId };
    const promptText = composePrompt(sender, text);
    const results = await Promise.allSettled(
      entries.map((entry) => {
        this.#recordEcho(entry.session, promptText);
        return this.#ports.prompts.prompt(entry.session, promptText);
      }),
    );
    const sent: string[] = [];
    const skipped: string[] = [];
    results.forEach((r, i) => {
      const name = entries[i]?.name;
      if (name === undefined) return;
      (r.status === 'fulfilled' ? sent : skipped).push(name);
    });
    if (skipped.length > 0) {
      // Archived but not fully delivered: the row keeps delivery_state 0, so
      // the startup reconciliation retries it once. Log the cause - an operator
      // otherwise sees only "skipped".
      console.warn(`[chat] peer delivery skipped (${sender.name} -> ${skipped.join(', ')})`);
    } else {
      await this.#serialized(() => this.#store.markDeliverySent(row.id));
    }
    return { sent, skipped, messageId };
  }

  async #allowlist(): Promise<PeerAllowlist> {
    return this.#readAllowlist === undefined ? {} : this.#readAllowlist();
  }

  /** Wait briefly for the winning duplicate to persist its delivery rows. */
  async #awaitSummary(messageId: number): Promise<ChatDeliverySummary> {
    const delivery = this.#delivery;
    if (delivery === undefined) return { sent: [], skipped: [], pending: [], hasRows: false };
    const first = delivery.summary(messageId);
    if (first.hasRows) return first;
    const deadline = Date.now() + 1_000;
    while (Date.now() < deadline) {
      await sleep(10);
      const next = delivery.summary(messageId);
      if (next.hasRows) return next;
    }
    return delivery.summary(messageId);
  }

  /** Remember a prompt this service just delivered, so its inbox echo is not
   *  archived as a second message. */
  #recordEcho(sessionId: string, text: string): void {
    const list = this.#pendingEcho.get(sessionId) ?? [];
    list.push(text);
    if (list.length > 20) list.shift();
    this.#pendingEcho.set(sessionId, list);
  }

  /** True when this body is the echo of a prompt we delivered to that session. */
  #consumeEcho(sessionId: string, body: string): boolean {
    const list = this.#pendingEcho.get(sessionId);
    if (list === undefined) return false;
    const index = list.indexOf(body);
    if (index === -1) return false;
    list.splice(index, 1);
    if (list.length === 0) this.#pendingEcho.delete(sessionId);
    return true;
  }

  /** Runs a store call behind the ingest chain: the ingest retry loop
   *  temporarily LOWERS the shared connection's busy_timeout, so a call that
   *  jumps the queue can fail as busy. Ordering alone fixes it - the lowered
   *  value is restored when the running attempt finishes. */
  #serialized<T>(fn: () => T): Promise<T> {
    const run = this.#ingestChain.then(() => fn());
    this.#ingestChain = run.catch(() => {});
    return run;
  }

  /** One startup pass over peer rows archived but never confirmed delivered.
   *  Converts a silent loss (crash between archive and prompt) into
   *  at-least-once delivery: at most ONE duplicate prompt per row, ever. Rows
   *  whose recipient no longer resolves are marked retried, not retried
   *  forever. Never throws: startup must not die for a retry. */
  async reconcileDeliveries(): Promise<void> {
    const pending = this.#store.unconfirmedPeerDeliveries();
    if (pending.length === 0) return;
    if (!this.#ports.prompts.isAvailable()) {
      console.warn(`[chat] delivery reconciliation skipped (${pending.length} pending): OpenCode server URL not discovered`);
      return;
    }
    const registry = await this.#registry.read();
    let sent = 0;
    let failed = 0;
    for (const row of pending) {
      // A fan-out row names several recipients; `human` has no session. The
      // row is confirmed only when every reachable recipient accepts.
      const names = (row.to ?? '').split(', ').filter((n) => n !== '' && n !== 'human');
      const sessions: string[] = [];
      for (const name of names) {
        const entry = name === BOSS ? (registry.boss ?? undefined) : undefined;
        if (entry !== undefined) {
          sessions.push(entry.session);
          continue;
        }
        // Duplicate names are possible; re-prompt every session with it.
        for (const held of registry.agents.filter((a) => a.name === name)) sessions.push(held.session);
      }
      if (sessions.length === 0) {
        this.#store.markDeliveryRetried(row.id);
        failed += 1;
        continue;
      }
      try {
        await Promise.all(sessions.map((session) => this.#ports.prompts.prompt(session, composePrompt(senderOf(row.from), row.text))));
        await this.#serialized(() => this.#store.markDeliverySent(row.id));
        sent += 1;
      } catch (err) {
        console.warn(`[chat] reconciliation delivery failed (${row.from} -> ${row.to}):`, err);
        this.#store.markDeliveryRetried(row.id);
        failed += 1;
      }
    }
    console.log(`[chat] delivery reconciliation: ${sent} sent, ${failed} given up (one attempt each)`);
  }

  // --- /webhook legacy capture (bridge.mjs:342-363) ---------------------------

  /** The legacy capture path with the bridge's TRUTHINESS semantics
   *  (bridge.mjs:346-361) - `body` is the JSON.parse result, ANY JSON shape:
   *  it is DESTRUCTURED like the bridge (`const { from, message } = ...`),
   *  so only `null` is special (destructuring throws → the bridge's blanket
   *  catch); every other shape yields undefined props. `(message ||
   *  "").trim()` decides the 400 (`:347-348`); a truthy non-string message
   *  throws at `.trim()` → blanket catch. `from \|\| "unknown"` passes ANY
   *  truthy JSON type to the store as-is (`:351`) - SQLite TEXT affinity
   *  coerces truthy scalars IDENTICALLY on node:sqlite (legacy) and
   *  better-sqlite3 (verified: `123` → `'123.0'` on both), and values the
   *  driver cannot bind (booleans/objects/arrays) reject at the store →
   *  blanket-catch 400 on both sides. No wake: the row is archived for the
   *  dashboard, and it prompts nobody. */
  async webhookMessage(body: unknown): Promise<{ status: 'ok' }> {
    let from: unknown;
    let message: unknown;
    try {
      ({ from, message } = body as Record<PropertyKey, unknown>); // ToObject: throws only on null/undefined (bridge.mjs:346)
    } catch {
      throw new AppError(400, 'invalid_json', 'Invalid JSON');
    }
    // Bridge order (bridge.mjs:347-348): falsy message (any type) →
    // "message is required"; truthy non-string → .trim() throws → blanket
    // catch → "Invalid JSON"; whitespace-only → "message is required".
    if (!message) {
      throw new AppError(400, 'invalid_input', 'message is required');
    }
    if (typeof message !== 'string') {
      // bridge.mjs:347 - a truthy non-string message throws at .trim() → the
      // bridge's blanket catch (:359-361) → 400 "Invalid JSON".
      throw new AppError(400, 'invalid_json', 'Invalid JSON');
    }
    const text = message.trim();
    if (!text) {
      throw new AppError(400, 'invalid_input', 'message is required');
    }
    try {
      await this.#save({
        ts: new Date().toISOString(),
        from: webhookSender(from),
        to: null,
        body: text,
        sessionId: null,
      });
    } catch (err) {
      console.error('[chat] webhook save failed:', err);
      // shortcut: replicates bridge.mjs blanket-catch misclassification (save errors reported as Invalid JSON) for cutover parity - revisit post-cutover once webhook callers are confirmed
      throw new AppError(400, 'invalid_json', 'Invalid JSON');
    }
    return { status: 'ok' };
  }

  // --- /prompt to boss (bridge.mjs:365-388) ----------------------------------

  /** Webchat: prompt the boss session directly. Logging is handled by the
   *  event listener's inbox capture - the route stores nothing itself
   *  (bridge.mjs:374-383). */
  async promptBoss(message: string): Promise<{ status: 'ok' }> {
    const text = (message || '').trim();
    if (!text) throw new AppError(400, 'invalid_input', 'message is required');
    // bridge.mjs:372-373 - the bridge checks the server URL before anything
    // registry-related (neutral availability check, same status + message).
    if (!this.#ports.prompts.isAvailable()) {
      throw new AppError(500, 'upstream_unavailable', 'OpenCode server URL not discovered');
    }
    const registry = await this.#registry.read();
    if (registry.boss === null) {
      throw new AppError(500, 'registry_unavailable', 'boss session not configured (agents.json missing boss entry)');
    }
    try {
      await this.#ports.prompts.prompt(registry.boss.session, text);
    } catch {
      throw new AppError(500, 'prompt_failed', 'Failed to prompt the boss session');
    }
    return { status: 'ok' };
  }

  // --- Exposed for wiring ------------------------------------------------------

  /** The registry snapshot for callers that need it (none today; Phase 5). */
  async registrySnapshot(): Promise<RegistrySnapshot> {
    return this.#registry.read();
  }
}
