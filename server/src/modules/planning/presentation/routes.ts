// Planning presentation - thin Fastify routes (modules/planning/presentation).
// Validation (zod) and the shared error envelope only; every handler resolves
// the caller through the tasks caller hook and delegates to PlanningService.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ITEM_STATUSES, ITEM_TYPES, type BacklogItemRecord } from '../domain/backlog.js';
import type { BacklogListFilter, PlanningService } from '../application/planning-service.js';
import type { BacklogPatch } from '../application/ports.js';
import { callerHook, type CallerHookOptions } from '../../tasks/presentation/caller.js';

const idParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const listQuerySchema = z.object({
  project: z.string().min(1),
  status: z.enum(ITEM_STATUSES).optional(),
  type: z.enum(ITEM_TYPES).optional(),
  after_position: z.coerce.number().int().positive().optional(),
  after_id: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const createBodySchema = z.object({
  project: z.string().min(1),
  title: z.string(),
  type: z.enum(ITEM_TYPES),
  description: z.string().nullable().optional(),
  acceptance_criteria: z.string().nullable().optional(),
  estimate: z.number().int().min(1).max(13).nullable().optional(),
});

const patchBodySchema = z
  .object({
    title: z.string().optional(),
    description: z.string().nullable().optional(),
    acceptance_criteria: z.string().nullable().optional(),
    type: z.enum(ITEM_TYPES).optional(),
    estimate: z.number().int().min(1).max(13).nullable().optional(),
  })
  .strict();

const moveBodySchema = z.object({
  after_id: z.number().int().positive().nullable(),
});

const doneBodySchema = z.object({
  override_reason: z.string().optional(),
});

const dropBodySchema = z.object({
  reason: z.string().optional(),
});

const emptyBody = (request: FastifyRequest): unknown => request.body ?? {};

/** Wire shape: snake_case like the tasks API. */
function toView(item: BacklogItemRecord): Record<string, unknown> {
  return {
    id: item.id,
    project: item.project,
    number: item.number,
    position: item.position,
    title: item.title,
    description: item.description,
    acceptance_criteria: item.acceptanceCriteria,
    type: item.type,
    estimate: item.estimate,
    status: item.status,
    done_override_actor: item.doneOverrideActor,
    done_override_reason: item.doneOverrideReason,
    done_override_at: item.doneOverrideAt,
    created_by: item.createdBy,
    created_at: item.createdAt,
    updated_at: item.updatedAt,
    dropped_at: item.droppedAt,
    dropped_reason: item.droppedReason,
    linked_tasks: item.linkedTaskCount,
    linked_tasks_done: item.linkedTaskDoneCount,
    sprint: item.sprint,
  };
}

export interface PlanningRoutesOptions extends CallerHookOptions {
  readonly service: PlanningService;
}

export function planningRoutes(app: FastifyInstance, opts: PlanningRoutesOptions): void {
  const preHandler = callerHook(opts);

  app.get('/api/planning/meta', { preHandler }, async (request) => {
    const meta = await opts.service.meta(request.caller!);
    return {
      types: meta.types,
      statuses: meta.statuses,
      capabilities: meta.capabilities,
      caller_kind: meta.callerKind,
    };
  });

  app.get('/api/backlog', { preHandler }, async (request) => {
    const query = listQuerySchema.parse(request.query);
    const filter: BacklogListFilter = { project: query.project };
    if (query.status !== undefined) filter.status = query.status;
    if (query.type !== undefined) filter.type = query.type;
    if (query.after_position !== undefined) filter.afterPosition = query.after_position;
    if (query.after_id !== undefined) filter.afterId = query.after_id;
    if (query.limit !== undefined) filter.limit = query.limit;
    return (await opts.service.list(request.caller!, filter)).map(toView);
  });

  app.post('/api/backlog', { preHandler }, async (request) => {
    const body = createBodySchema.parse(request.body);
    const item = await opts.service.create(request.caller!, {
      project: body.project,
      title: body.title,
      type: body.type,
      description: body.description,
      acceptanceCriteria: body.acceptance_criteria,
      estimate: body.estimate,
    });
    return toView(item);
  });

  app.patch('/api/backlog/:id', { preHandler }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const body = patchBodySchema.parse(request.body);
    const patch: BacklogPatch = {};
    if (body.title !== undefined) patch.title = body.title;
    if (body.description !== undefined) patch.description = body.description;
    if (body.acceptance_criteria !== undefined) patch.acceptanceCriteria = body.acceptance_criteria;
    if (body.type !== undefined) patch.type = body.type;
    if (body.estimate !== undefined) patch.estimate = body.estimate;
    return toView(await opts.service.update(request.caller!, id, patch));
  });

  app.post('/api/backlog/:id/move', { preHandler }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const body = moveBodySchema.parse(request.body);
    return toView(await opts.service.move(request.caller!, id, body.after_id));
  });

  app.post('/api/backlog/:id/ready', { preHandler }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    return toView(await opts.service.ready(request.caller!, id));
  });

  app.post('/api/backlog/:id/drop', { preHandler }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const body = dropBodySchema.parse(emptyBody(request));
    return toView(await opts.service.drop(request.caller!, id, body.reason));
  });

  app.post('/api/backlog/:id/done', { preHandler }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const body = doneBodySchema.parse(emptyBody(request));
    return toView(await opts.service.done(request.caller!, id, body.override_reason));
  });

  app.post('/api/backlog/:id/reopen', { preHandler }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    return toView(await opts.service.reopen(request.caller!, id));
  });
}
