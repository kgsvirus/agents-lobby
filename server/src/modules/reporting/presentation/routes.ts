// Reporting presentation - the read-only Scrum report route.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ReportingService } from '../application/reporting-service.js';
import { callerHook, type CallerHookOptions } from '../../tasks/presentation/caller.js';

const querySchema = z.object({ project: z.string().min(1) });

export interface ReportingRoutesOptions extends CallerHookOptions {
  readonly service: ReportingService;
}

export function reportingRoutes(app: FastifyInstance, opts: ReportingRoutesOptions): void {
  const preHandler = callerHook(opts);

  app.get('/api/reporting/portfolio', { preHandler }, async (request) => {
    return opts.service.portfolio(request.caller!);
  });

  app.get('/api/reporting/scrums', { preHandler }, async (request) => {
    const { project } = querySchema.parse(request.query);
    return opts.service.scrums(request.caller!, project);
  });
}
