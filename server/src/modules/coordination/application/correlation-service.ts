import type { EventBus } from '../../../infrastructure/events/bus.js';
import { composePrompt, type PromptSender } from '../../chat/domain/prefix.js';
import {
  RECONSTRUCTION_MIN_AGE_MS,
  canCorrelate,
  correlationKey,
  correlationWindowStart,
  observationPrecedesDelivery,
  reconstructedState,
} from '../domain/correlation.js';
import type { DeliveryRepository, DeliveryRow } from './ports.js';
import type { OpenCodeSessionRowReader } from '../infrastructure/opencode-session-rows.js';
import { isUniqueConflict } from '../infrastructure/unique-conflict.js';

export interface CoordinationMessageReader {
  findById(id: number): {
    message: { id: number; time: string; from: string; to: string | null; text: string };
    deliveryState: number;
  } | null;
  listForCoordination(): Array<{
    id: number;
    time: string;
    from: string;
    to: string;
    text: string;
    deliveryState: number;
  }>;
}

export interface CoordinationRegistrySnapshot {
  readonly boss: { readonly session: string } | null;
  readonly agents: readonly { readonly name: string; readonly session: string }[];
}

export interface CoordinationRegistryReader {
  read(): Promise<CoordinationRegistrySnapshot>;
}

export function senderOf(name: string): PromptSender {
  if (name === 'human') return { kind: 'human' };
  if (name === 'boss') return { kind: 'boss' };
  return { kind: 'peer', name };
}

/**
 * P0.3 correlation and reconciliation. It never prompts, never retries and
 * never resolves outcome_unknown. It reconstructs missing delivery rows from
 * the durable message state, correlates exact inbox events and exact session
 * rows, and preserves ambiguity.
 *
 * Every write is a conditional transition, so a settled row produces no
 * timestamp change and no event, however often a pass runs.
 */
export class CoordinationCorrelationService {
  readonly #repo: DeliveryRepository;
  readonly #messages: CoordinationMessageReader;
  readonly #registry: CoordinationRegistryReader;
  readonly #sessionRows: OpenCodeSessionRowReader;
  readonly #bus: Pick<EventBus, 'publish'>;

  constructor(
    repo: DeliveryRepository,
    messages: CoordinationMessageReader,
    registry: CoordinationRegistryReader,
    sessionRows: OpenCodeSessionRowReader,
    bus: Pick<EventBus, 'publish'>,
  ) {
    this.#repo = repo;
    this.#messages = messages;
    this.#registry = registry;
    this.#sessionRows = sessionRows;
    this.#bus = bus;
  }

  /**
   * Live inbox evidence: exact key, one eligible candidate advances, many are
   * ambiguous. A candidate is eligible only if it existed before the
   * observation, so a replayed event cannot settle a newer delivery with the
   * same prompt text. An unusable timestamp fails closed.
   */
  correlateInbox(input: { readonly sessionId: string; readonly body: string; readonly ts: string }): void {
    if (Number.isNaN(Date.parse(input.ts))) {
      console.warn(`[coordination] inbox observation without a usable timestamp ignored (session=${input.sessionId})`);
      return;
    }
    const key = correlationKey(input.sessionId, input.body);
    const candidates = this.#repo.findByCorrelationKey(key);
    const eligible = candidates.filter((candidate) =>
      observationPrecedesDelivery(input.ts, this.#windowFloor(candidate)),
    );
    if (eligible.length === 0) {
      if (candidates.length > 0) {
        console.warn(
          `[coordination] stale inbox observation ignored (session=${input.sessionId}, newer=${candidates.length})`,
        );
      } else {
        console.warn(`[coordination] inbox event unmatched (session=${input.sessionId})`);
      }
      return;
    }
    if (eligible.length > 1) {
      this.#markAmbiguous(eligible, 'observed');
      console.warn(
        `[coordination] inbox event ambiguous (session=${input.sessionId}, candidates=${eligible.length})`,
      );
      return;
    }
    const candidate = eligible[0]!;
    const changed = this.#repo.markInbox(candidate.id, candidate.attemptGeneration, 'inbox_event', input.ts);
    if (changed !== null) this.#publish(changed);
  }

  /** Reconstruct missing rows, then apply exact session-row evidence. */
  async reconcile(): Promise<void> {
    const registry = await this.#registry.read();
    const now = Date.now();
    this.#reconstructMissing(registry, now);
    this.#correlateSessionRows();
  }

  #reconstructMissing(registry: CoordinationRegistrySnapshot, nowMs: number): void {
    // One read of every existing key, then one set-based projection refresh,
    // replaces the per-message scans this sweep used to run.
    const keysByMessage = this.#repo.deliveryKeysByMessage();
    for (const message of this.#messages.listForCoordination()) {
      const messageAt = Date.parse(message.time);
      if (Number.isNaN(messageAt) || nowMs - messageAt < RECONSTRUCTION_MIN_AGE_MS) continue;
      const existing = new Set(keysByMessage.get(message.id) ?? []);
      const expected = this.#expectedDeliveries(message, registry);
      for (const item of expected) {
        if (existing.has(item.key)) continue;
        const state = reconstructedState(message.deliveryState, item.channel);
        const promptText = item.session === null ? null : composePrompt(senderOf(message.from), message.text);
        try {
          this.#repo.insert({
            deliveryKey: item.key,
            messageId: message.id,
            sender: message.from,
            recipient: item.recipient,
            recipientSession: item.session,
            channel: item.channel,
            kind: 'message',
            transportState: state,
            transportConfidence: state === 'outcome_unknown' ? 'estimated' : 'observed',
            deadCause: state === 'dead' ? 'attempt_cap' : null,
            correlationKey:
              item.session !== null && promptText !== null && state === 'accepted'
                ? correlationKey(item.session, promptText)
                : null,
            now: new Date().toISOString(),
          });
          existing.add(item.key);
        } catch (err) {
          // A conflict is a concurrent pass or the send path winning; the row
          // exists, which is the goal. Never a second logical delivery.
          if (isUniqueConflict(err)) {
            existing.add(item.key);
            continue;
          }
          console.error(`[coordination] reconcile insert skipped (message=${message.id} key=${item.key})`, err);
        }
      }
    }
    this.#repo.refreshAllMessageProjections();
  }

  #expectedDeliveries(
    message: { id: number; to: string },
    registry: CoordinationRegistrySnapshot,
  ): Array<{
    key: string;
    recipient: string;
    session: string | null;
    channel: 'session' | 'archive';
  }> {
    const out: Array<{
      key: string;
      recipient: string;
      session: string | null;
      channel: 'session' | 'archive';
    }> = [];
    const seen = new Set<string>();
    for (const label of message.to.split(', ').filter((value) => value !== '')) {
      if (label === 'human') {
        const key = `${message.id}:archive`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ key, recipient: 'human', session: null, channel: 'archive' });
        }
        continue;
      }
      const sessions =
        label === 'boss'
          ? registry.boss === null
            ? []
            : [registry.boss.session]
          : registry.agents.filter((agent) => agent.name === label).map((agent) => agent.session);
      for (const session of new Set(sessions)) {
        const key = `${message.id}:${session}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ key, recipient: label, session, channel: 'session' });
      }
    }
    return out;
  }

  /** Earliest defensible evidence boundary for a delivery. */
  #windowFloor(candidate: DeliveryRow): string {
    const message = candidate.messageId === null ? null : this.#messages.findById(candidate.messageId);
    return correlationWindowStart(candidate.createdAt, message?.message.time ?? null);
  }

  #correlateSessionRows(): void {
    const candidates = this.#repo.reconciliationCandidates();
    if (candidates.length === 0) return;
    const resolved: DeliveryRow[] = [];
    for (const candidate of candidates) {
      if (candidate.correlationKey !== null) {
        resolved.push(candidate);
        continue;
      }
      if (candidate.recipientSession === null || candidate.messageId === null) continue;
      const message = this.#messages.findById(candidate.messageId);
      if (message === null) continue;
      const promptText = composePrompt(senderOf(message.message.from), message.message.text);
      const updated = this.#repo.setCorrelationKey(
        candidate.id,
        candidate.attemptGeneration,
        correlationKey(candidate.recipientSession, promptText),
      );
      if (updated !== null) resolved.push(updated);
    }
    const groups = new Map<string, DeliveryRow[]>();
    for (const candidate of resolved) {
      if (candidate.correlationKey === null) continue;
      const group = groups.get(candidate.correlationKey) ?? [];
      group.push(candidate);
      groups.set(candidate.correlationKey, group);
    }
    const work: Array<{ candidate: DeliveryRow; key: string; promptText: string }> = [];
    for (const [key, group] of groups) {
      if (group.length > 1) {
        this.#markAmbiguous(group, 'observed');
        continue;
      }
      const candidate = group[0]!;
      if (candidate.recipientSession === null || !canCorrelate(candidate.transportState)) continue;
      if (candidate.transportState !== 'accepted') continue; // a session row cannot promote expired
      const message = this.#messages.findById(candidate.messageId ?? -1);
      if (message === null) continue;
      const promptText = composePrompt(senderOf(message.message.from), message.message.text);
      if (correlationKey(candidate.recipientSession, promptText) !== key) continue;
      work.push({ candidate, key, promptText });
    }
    if (work.length === 0) return;
    // One OpenCode DB open for the whole sweep, not one per candidate.
    const evidence = this.#sessionRows.recentUserRowsBatch(
      work.map(({ candidate }) => ({
        sessionId: candidate.recipientSession!,
        sinceIso: this.#windowFloor(candidate),
      })),
    );
    work.forEach(({ candidate, key, promptText }, index) => {
      const rows = (evidence[index] ?? []).filter((row) => row.text === promptText);
      if (rows.length === 0) return;
      if (rows.length > 1) {
        this.#markAmbiguous([candidate], 'estimated');
        return;
      }
      // D13-07: a sibling already recorded ambiguous means an older version left
      // this group partial; the survivor must not be matched on that evidence.
      if (
        this.#repo
          .findByCorrelationKey(key)
          .some((sibling) => sibling.id !== candidate.id && sibling.correlationState === 'ambiguous')
      ) {
        return;
      }
      const changed = this.#repo.markCorrelation(candidate.id, candidate.attemptGeneration, 'matched', 'estimated');
      if (changed !== null) this.#publish(changed);
    });
  }

  /** D13: the whole group commits or nothing does; events follow the commit. */
  #markAmbiguous(members: readonly DeliveryRow[], confidence: 'observed' | 'estimated'): void {
    const changed = this.#repo.markCorrelationGroup(
      members.map((member) => ({ id: member.id, generation: member.attemptGeneration })),
      'ambiguous',
      confidence,
    );
    for (const row of changed) this.#publish(row);
  }

  #publish(row: DeliveryRow): void {
    try {
      this.#bus.publish('coordination.delivery_changed', {
        deliveryId: row.id,
        recipient: row.recipient,
        channel: row.channel,
        transportState: row.transportState,
        processingState: row.processingState,
        ackState: row.ackState,
        correlationState: row.correlationState,
        transportConfidence: row.transportConfidence,
        processingConfidence: row.processingConfidence,
        ackConfidence: row.ackConfidence,
        taskId: row.taskId,
      });
    } catch (err) {
      console.error(`[coordination] correlation event publish failed (delivery=${row.id})`, err);
    }
  }
}
