import type { EventBus } from '../../../infrastructure/events/bus.js';
import type { OpenCodePromptPort } from '../../../integrations/opencode/index.js';
import { deliveryKey } from '../domain/delivery.js';
import { correlationKey } from '../domain/correlation.js';
import { isUniqueConflict } from '../infrastructure/unique-conflict.js';
import type {
  ChatDeliveryHandle,
  ChatDeliveryRecordInput,
  ChatDeliverySummary,
} from '../../chat/application/ports.js';
import type { DeliveryRepository, DeliveryRow } from './ports.js';

const DEFAULT_LEASE_MS = 120_000;
let workerCounter = 0;

/**
 * P0.2 delivery recording and dispatch. It creates one durable row per
 * prompted session (plus an archive row for peer -> human), claims before the
 * prompt, and records the result after the prompt. The prompt is outside every
 * SQLite transaction. Correlation, reconciliation and automatic retry are
 * deliberately absent (P0.3).
 */
export class CoordinationDeliveryService {
  readonly #repo: DeliveryRepository;
  readonly #prompts: OpenCodePromptPort;
  readonly #bus: Pick<EventBus, 'publish'>;
  readonly #leaseMs: number;
  readonly #workerPrefix: string;

  constructor(
    repo: DeliveryRepository,
    prompts: OpenCodePromptPort,
    bus: Pick<EventBus, 'publish'>,
    options: { leaseMs?: number; workerPrefix?: string } = {},
  ) {
    this.#repo = repo;
    this.#prompts = prompts;
    this.#bus = bus;
    this.#leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
    this.#workerPrefix = options.workerPrefix ?? `delivery:${process.pid}`;
  }

  record(input: ChatDeliveryRecordInput): ChatDeliveryHandle[] {
    const now = new Date().toISOString();
    const handles: ChatDeliveryHandle[] = [];
    for (const recipient of input.recipients) {
      const key = deliveryKey(input.messageId, recipient.session);
      try {
        const row = this.#repo.insert({
          deliveryKey: key,
          messageId: input.messageId,
          sender: input.sender,
          recipient: recipient.name,
          recipientSession: recipient.session,
          channel: 'session',
          kind: 'message',
          transportConfidence: 'observed',
          correlationKey:
            input.promptText === undefined ? null : correlationKey(recipient.session, input.promptText),
          now,
        });
        handles.push({ id: row.id, recipient: row.recipient, session: recipient.session, generation: row.attemptGeneration });
        this.#publishChanged(row);
      } catch (err) {
        // A conflict means the row already exists (a reconcile pass or a
        // concurrent send won). Reuse it: never a second logical delivery and
        // never a second prompt.
        const existing = isUniqueConflict(err) ? this.#repo.findByKey(key) : null;
        if (existing === null) {
          console.error(
            `[coordination] delivery insert failed (message=${input.messageId} recipient=${recipient.name} session=${recipient.session})`,
            err,
          );
          continue;
        }
        handles.push({
          id: existing.id,
          recipient: existing.recipient,
          session: recipient.session,
          generation: existing.attemptGeneration,
        });
      }
    }
    if (input.human) {
      const key = `${input.messageId}:archive`;
      try {
        const row = this.#repo.insert({
          deliveryKey: key,
          messageId: input.messageId,
          sender: input.sender,
          recipient: 'human',
          recipientSession: null,
          channel: 'archive',
          kind: 'message',
          transportState: 'accepted',
          transportConfidence: 'observed',
          now,
        });
        this.#publishChanged(row);
      } catch (err) {
        if (!isUniqueConflict(err)) {
          console.error(`[coordination] archive delivery insert failed (message=${input.messageId})`, err);
        }
      }
    }
    return handles;
  }

  async dispatch(
    handle: ChatDeliveryHandle,
    promptText: string,
  ): Promise<{ readonly state: string; readonly errorCode?: string }> {
    const now = new Date().toISOString();
    const worker = `${this.#workerPrefix}:${++workerCounter}`;
    const claimed = this.#repo.claim(handle.id, { worker, leaseMs: this.#leaseMs, now });
    if (claimed === null) {
      // Only a created row may be claimed. Anything else already has history
      // (or is in flight): refuse the prompt rather than send a second one.
      const current = this.#repo.findById(handle.id);
      return {
        state: 'skipped',
        errorCode: current?.transportState === 'sending' ? 'claim_active' : 'not_claimable',
      };
    }
    this.#publishChanged(claimed);

    let state: 'accepted' | 'failed' | 'outcome_unknown' = 'accepted';
    let errorCode: string | undefined;
    try {
      if (handle.session === '') throw new Error('delivery has no recipient session');
      await this.#prompts.prompt(handle.session, promptText);
    } catch (err) {
      errorCode = (err as { code?: string } | null)?.code ?? 'unknown';
      state = errorCode === 'upstream-error' ? 'failed' : 'outcome_unknown';
    }

    const result = this.#repo.recordResult(handle.id, claimed.attemptGeneration, state, {
      error: errorCode ?? null,
      now: new Date().toISOString(),
    });
    if (result === null) {
      console.error(
        `[coordination] delivery result not persisted (delivery=${handle.id} generation=${claimed.attemptGeneration} state=${state})`,
      );
      return { state: 'outcome_unknown', errorCode: 'result_not_persisted' };
    }
    this.#publishChanged(result);
    this.#publishAttempt(result, state === 'accepted', errorCode);
    return { state, errorCode };
  }

  summary(messageId: number): ChatDeliverySummary {
    const rows = this.#repo.listByMessage(messageId);
    if (rows.length === 0) return { sent: [], skipped: [], pending: [], hasRows: false };
    const sent: string[] = [];
    const skipped: string[] = [];
    const pending: string[] = [];
    for (const row of rows) {
      if (row.transportState === 'accepted' || row.transportState === 'inbox') {
        sent.push(row.recipient);
      } else if (
        row.transportState === 'failed' ||
        row.transportState === 'dead' ||
        row.transportState === 'cancelled' ||
        row.transportState === 'superseded'
      ) {
        skipped.push(row.recipient);
      } else {
        pending.push(row.recipient);
      }
    }
    return { sent, skipped, pending, hasRows: true };
  }

  refreshProjection(messageId: number, options: { noIntended?: boolean } = {}): void {
    this.#repo.refreshMessageProjection(messageId, options);
  }

  #publishChanged(row: DeliveryRow): void {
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
      console.error(`[coordination] delivery_changed publish failed (delivery=${row.id})`, err);
    }
  }

  #publishAttempt(row: DeliveryRow, accepted: boolean, errorCode?: string): void {
    try {
      this.#bus.publish('message.delivery', {
        messageId: row.messageId,
        recipient: row.recipient,
        session: row.recipientSession,
        channel: row.channel,
        accepted,
        ...(errorCode === undefined ? {} : { errorCode }),
      });
    } catch (err) {
      console.error(`[coordination] message.delivery publish failed (delivery=${row.id})`, err);
    }
  }
}
