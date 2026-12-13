// ACM presentation - thin Fastify routes. Validation (zod) plus the shared
// error envelope only; every handler resolves the caller and delegates to the
// ACM service. Identity uses the same caller hook as the task routes.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../../shared/errors/index.js';
import { callerHook, type CallerHookOptions } from '../../tasks/presentation/caller.js';
import { BLOCKER_SEVERITIES, BLOCKER_STATUSES, ESCALATION_TARGETS } from './domain.js';
import type { AcmService } from './acm-service.js';

const idParamsSchema = z.object({ id: z.coerce.number().int().positive() });

const deliverBodySchema = z.object({
  note: z.string().max(2000).optional(),
});

const handoffBodySchema = z.object({
  to_agent: z.string().trim().min(1).max(120),
  note: z.string().min(1).max(2000),
});

const blockerBodySchema = z.object({
  reason: z.string().min(1).max(2000),
  severity: z.enum(BLOCKER_SEVERITIES),
  responsible: z.string().trim().min(1).max(120).nullable().optional(),
});

const resolveBodySchema = z.object({
  resolution: z.string().min(1).max(2000),
});

const escalateBodySchema = z.object({
  to: z.enum(ESCALATION_TARGETS),
});

const blockersQuerySchema = z.object({
  project: z.string().min(1),
  status: z.enum(BLOCKER_STATUSES).optional(),
});

const historyQuerySchema = z.object({
  project: z.string().min(1),
  limit: z.coerce.number().int().positive().max(200).optional(),
  /** Additive paging: 0 (the default) keeps the old newest-N behaviour. */
  offset: z.coerce.number().int().min(0).optional(),
});

const deliveriesQuerySchema = z.object({
  project: z.string().min(1),
  limit: z.coerce.number().int().positive().max(200).optional(),
});

export interface AcmRoutesOptions extends CallerHookOptions {
  readonly service: AcmService;
}

export function acmRoutes(app: FastifyInstance, opts: AcmRoutesOptions): void {
  app.addHook('preHandler', callerHook(opts));

  app.get('/api/coordination/agents', async (request) => {
    return opts.service.listAgents(request.caller!);
  });

  app.post('/api/tasks/:id/deliver', async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const body = deliverBodySchema.parse(request.body ?? {});
    return opts.service.deliver(request.caller!, id, body.note);
  });

  app.post('/api/coordination/deliveries/:id/ack', async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    return opts.service.ackDelivery(request.caller!, id);
  });

  app.post('/api/tasks/:id/handoff', async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const body = handoffBodySchema.parse(request.body);
    return opts.service.createHandoff(request.caller!, id, body.to_agent, body.note);
  });

  app.post('/api/coordination/handoffs/:id/accept', async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    return opts.service.acceptHandoff(request.caller!, id);
  });

  app.post('/api/coordination/handoffs/:id/decline', async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    return opts.service.declineHandoff(request.caller!, id);
  });

  app.post('/api/tasks/:id/blockers', async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const body = blockerBodySchema.parse(request.body);
    return opts.service.raiseBlocker(request.caller!, id, {
      reason: body.reason,
      severity: body.severity,
      responsible: body.responsible,
    });
  });

  app.post('/api/coordination/blockers/:id/resolve', async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const body = resolveBodySchema.parse(request.body);
    return opts.service.resolveBlocker(request.caller!, id, body.resolution);
  });

  app.post('/api/coordination/blockers/:id/escalate', async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const body = escalateBodySchema.parse(request.body);
    return opts.service.escalateBlocker(request.caller!, id, body.to);
  });

  app.get('/api/coordination/blockers', async (request) => {
    const query = blockersQuerySchema.parse(request.query);
    return opts.service.listBlockers(request.caller!, query.project, query.status);
  });

  app.get('/api/coordination/task-deliveries', async (request) => {
    const query = deliveriesQuerySchema.parse(request.query);
    return opts.service.listDeliveries(request.caller!, query.project, query.limit ?? 50);
  });

  app.get('/api/coordination/portfolio', async (request) => {
    return opts.service.portfolio(request.caller!);
  });

  app.get('/api/coordination/history', async (request) => {
    const query = historyQuerySchema.parse(request.query);
    const limit = query.limit ?? 50;
    if (limit > 200) {
      throw new AppError(400, 'validation_error', 'limit must be between 1 and 200');
    }
    return opts.service.history(request.caller!, query.project, limit, query.offset ?? 0);
  });
}
