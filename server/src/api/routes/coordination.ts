// Coordination write routes (P0.4 D10): human cancellation.
//
// Identity follows the app's three auth modes through the tasks caller hook, so
// a cancellation is attributed to the authenticated principal and an agent
// token can never act as the human.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../shared/errors/index.js';
import { composePrompt } from '../../modules/chat/domain/prefix.js';
import { correlationKey } from '../../modules/coordination/domain/correlation.js';
import { TRANSPORT_STATES } from '../../modules/coordination/domain/delivery.js';
import type { DeliveryRepository, DeliveryRow } from '../../modules/coordination/application/ports.js';
import { senderOf } from '../../modules/coordination/application/correlation-service.js';
import type { EventBus } from '../../infrastructure/events/bus.js';
import { callerHook, type CallerHookOptions } from '../../modules/tasks/presentation/caller.js';

const cancelBodySchema = z.object({
  generation: z.number().int().positive(),
  reason: z.string(),
});

const idParamsSchema = z.object({ id: z.coerce.number().int().positive() });

export interface CoordinationRoutesOptions extends CallerHookOptions {
  readonly deliveries: DeliveryRepository;
  readonly bus: Pick<EventBus, 'publish'>;
  /** Durable message text for the bounded read's `needsAttention`. */
  readonly messageFor: (id: number) => { readonly from: string; readonly text: string } | null;
}

/** ST-02: the only two states a `created` delivery can need attention for. */
function needsAttention(
  row: DeliveryRow,
  messageFor: CoordinationRoutesOptions['messageFor'],
): 'missing_message' | 'key_mismatch' | null {
  if (row.transportState !== 'created') return null;
  const message = row.messageId === null ? null : messageFor(row.messageId);
  if (message === null) return 'missing_message';
  if (row.correlationKey === null || row.recipientSession === null) return null;
  const prompt = composePrompt(senderOf(message.from), message.text);
  return correlationKey(row.recipientSession, prompt) === row.correlationKey ? null : 'key_mismatch';
}

export function coordinationRoutes(app: FastifyInstance, opts: CoordinationRoutesOptions): void {
  app.addHook('preHandler', callerHook(opts));

  // ST-01: the bounded read. It is also where a cancelling client reads the
  // generation (CN-07) - created is the only cancellable state.
  app.get('/api/coordination/deliveries', async (request, reply) => {
    const caller = request.caller;
    if (caller === undefined || caller.kind !== 'human') {
      return reply
        .status(403)
        .send({ error: { code: 'human_only', message: 'the delivery read requires a human principal' } });
    }
    const query = request.query as Record<string, string | undefined>;
    const state = query.state;
    if (state === undefined || !(TRANSPORT_STATES as readonly string[]).includes(state)) {
      throw new AppError(400, 'validation_error', 'state is required and must be a transport state');
    }
    const limit = query.limit === undefined ? 25 : Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new AppError(400, 'validation_error', 'limit must be an integer between 1 and 100');
    }
    const after = query.after === undefined ? 0 : Number(query.after);
    if (!Number.isInteger(after) || after < 0) {
      throw new AppError(400, 'validation_error', 'after must be a non-negative integer id');
    }

    const rows = opts.deliveries.listByState(state, after, limit);
    const now = Date.now();
    const deliveries = rows.map((row) => ({
      id: row.id,
      recipient: row.recipient,
      channel: row.channel,
      project: row.project,
      transportState: row.transportState,
      transportConfidence: row.transportConfidence,
      correlationState: row.correlationState,
      correlationConfidence: row.correlationConfidence,
      attemptGeneration: row.attemptGeneration,
      attempts: row.attempts,
      createdAt: row.createdAt,
      ageMs: now - Date.parse(row.createdAt),
      needsAttention: needsAttention(row, opts.messageFor),
      lastError: row.lastError,
    }));
    const last = rows[rows.length - 1];
    return reply.send({ deliveries, nextAfter: rows.length === limit && last !== undefined ? last.id : null });
  });

  app.post('/api/coordination/deliveries/:id/cancel', async (request, reply) => {
    const caller = request.caller;
    if (caller === undefined || caller.kind !== 'human') {
      // CN-06: no delivery, evidence, classification or resolution fields.
      return reply
        .status(403)
        .send({ error: { code: 'human_only', message: 'cancellation requires a human principal' } });
    }
    const params = idParamsSchema.safeParse(request.params);
    if (!params.success) throw new AppError(400, 'validation_error', 'invalid delivery id');
    const body = cancelBodySchema.safeParse(request.body);
    if (!body.success) throw new AppError(400, 'validation_error', 'body must be { generation, reason }');
    const reason = body.data.reason.trim();
    if (reason === '') throw new AppError(400, 'validation_error', 'reason must not be empty');

    const cancelled = opts.deliveries.cancelCreated(params.data.id, {
      generation: body.data.generation,
      actor: caller.name,
      reason,
      now: new Date().toISOString(),
    });
    if (cancelled === null) {
      const current = opts.deliveries.findById(params.data.id);
      if (current === null) throw new AppError(404, 'delivery_not_found', `delivery ${params.data.id} not found`);
      return reply.status(409).send({
        error: {
          code: 'state_changed',
          currentState: current.transportState,
          attemptGeneration: current.attemptGeneration,
        },
      });
    }

    // CN-09: one event, after the conditional update committed.
    try {
      opts.bus.publish('coordination.delivery_changed', {
        deliveryId: cancelled.id,
        recipient: cancelled.recipient,
        channel: cancelled.channel,
        transportState: cancelled.transportState,
        processingState: cancelled.processingState,
        ackState: cancelled.ackState,
        correlationState: cancelled.correlationState,
        transportConfidence: cancelled.transportConfidence,
        processingConfidence: cancelled.processingConfidence,
        ackConfidence: cancelled.ackConfidence,
        taskId: cancelled.taskId,
      });
    } catch (err) {
      console.error(`[coordination] cancellation event publish failed (delivery=${cancelled.id})`, err);
    }

    return reply.status(200).send({
      id: cancelled.id,
      transportState: cancelled.transportState,
      attemptGeneration: cancelled.attemptGeneration,
      cancelledBy: cancelled.cancelledBy,
      cancelReason: cancelled.cancelReason,
      at: cancelled.updatedAt,
    });
  });
}
