// Verdicts presentation - thin Fastify routes (modules/verdicts).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { VerdictService } from '../application/verdict-service.js';
import { callerHook, type CallerHookOptions } from '../../tasks/presentation/caller.js';

const taskParamsSchema = z.object({ id: z.coerce.number().int().positive() });

const criterionSchema = z.object({
  criterion: z.string().min(1),
  passed: z.boolean(),
  evidence: z.string(),
});

const verdictBodySchema = z.object({
  decision: z.enum(['pass', 'fail']),
  revision: z.number().int().positive(),
  implementation_ref: z.string().nullable().optional(),
  criteria: z.array(criterionSchema),
  notes: z.string().nullable().optional(),
});

export interface VerdictRoutesOptions extends CallerHookOptions {
  readonly service: VerdictService;
}

export function verdictRoutes(app: FastifyInstance, opts: VerdictRoutesOptions): void {
  const preHandler = callerHook(opts);

  app.post('/api/tasks/:id/verdicts', { preHandler }, async (request) => {
    const { id } = taskParamsSchema.parse(request.params);
    const body = verdictBodySchema.parse(request.body);
    const record = await opts.service.create(request.caller!, id, {
      decision: body.decision,
      revision: body.revision,
      implementationRef: body.implementation_ref,
      criteria: body.criteria,
      notes: body.notes,
    });
    return {
      id: record.id,
      task_id: record.taskId,
      revision: record.revision,
      implementation_ref: record.implementationRef,
      implementation_ref_norm: record.implementationRefNorm,
      decision: record.decision,
      criteria: record.criteria,
      notes: record.notes,
      actor: record.actor,
      actor_kind: record.actorKind,
      ts: record.ts,
    };
  });
}
