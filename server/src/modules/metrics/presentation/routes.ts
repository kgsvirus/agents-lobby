// Metrics presentation - the two human/boss-only read routes (spec 6.5).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { MetricsService } from '../application/metrics-service.js';
import { callerHook, type CallerHookOptions } from '../../tasks/presentation/caller.js';

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const overviewQuerySchema = z
  .object({
    project: z.string().min(1).optional(),
    since: dateSchema.optional(),
    until: dateSchema.optional(),
  })
  .refine((query) => (query.since ?? '0000-00-00') <= (query.until ?? '9999-99-99'), {
    message: 'since must not be after until',
  });
const eventsQuerySchema = z.object({
  project: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

export interface MetricsRoutesOptions extends CallerHookOptions {
  readonly service: MetricsService;
}

export function metricsRoutes(app: FastifyInstance, opts: MetricsRoutesOptions): void {
  const preHandler = callerHook(opts);

  app.get('/api/metrics/overview', { preHandler }, async (request) => {
    const query = overviewQuerySchema.parse(request.query);
    return opts.service.overview(request.caller!, query);
  });

  app.get('/api/metrics/recent-events', { preHandler }, async (request) => {
    const query = eventsQuerySchema.parse(request.query);
    return opts.service.recentEvents(request.caller!, query);
  });
}
