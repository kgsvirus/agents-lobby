// Planning presentation - sprint routes (modules/planning/presentation).
// Thin Fastify handlers: validation (zod) and the shared error envelope only;
// every handler resolves the caller through the tasks caller hook and delegates
// to SprintService. Capability and membership gates live in the service.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  SPRINT_OUTCOME_FILTERS,
  SPRINT_STATUSES,
  type SprintDetail,
  type SprintItemRecord,
  type SprintSummary,
} from '../domain/sprint.js';
import type { SprintPatch } from '../application/ports.js';
import type { SprintService } from '../application/sprint-service.js';
import { callerHook, type CallerHookOptions } from '../../tasks/presentation/caller.js';

const idParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const itemParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
  itemId: z.coerce.number().int().positive(),
});

const listQuerySchema = z
  .object({
    project: z.string().min(1),
    status: z.enum(SPRINT_STATUSES).optional(),
    outcome: z.enum(SPRINT_OUTCOME_FILTERS).optional(),
    /** Case-insensitive substring over the sprint name and goal. */
    search: z.string().trim().min(1).optional(),
    /** Created-at order; absent keeps today's number ASC list. */
    sort: z.enum(['newest', 'oldest']).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    /** The created_at half of the (created_at, id) cursor; paired with after_id. */
    after_created_at: z.string().min(1).optional(),
    after_id: z.coerce.number().int().positive().optional(),
  })
  .superRefine((value, ctx) => {
    // Additive: a caller that sends no sort is untouched by these rules.
    if (value.sort === undefined) return;
    if ((value.after_created_at === undefined) !== (value.after_id === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['after_created_at'],
        message: 'after_created_at and after_id must be sent together',
      });
    }
  });

const createBodySchema = z.object({
  project: z.string().min(1),
  name: z.string(),
  goal: z.string().nullable().optional(),
  start_date: z.string().nullable().optional(),
  end_date: z.string().nullable().optional(),
});

const patchBodySchema = z
  .object({
    name: z.string().optional(),
    goal: z.string().nullable().optional(),
    start_date: z.string().nullable().optional(),
    end_date: z.string().nullable().optional(),
  })
  .strict();

const completeBodySchema = z.object({
  carryover_to_sprint_id: z.number().int().positive().nullable().optional(),
});

const itemBodySchema = z.object({
  backlog_item_id: z.number().int().positive(),
});

const emptyBody = (request: FastifyRequest): unknown => request.body ?? {};

function itemView(item: SprintItemRecord): Record<string, unknown> {
  return {
    id: item.id,
    backlog_item_id: item.backlogItemId,
    number: item.number,
    title: item.title,
    status: item.status,
    outcome: item.outcome,
    added_at: item.addedAt,
    added_by: item.addedBy,
    removed_at: item.removedAt,
    removed_by: item.removedBy,
    removed_reason: item.removedReason,
    outcome_at: item.outcomeAt,
    linked_tasks: item.linkedTaskCount,
    linked_tasks_done: item.linkedTaskDoneCount,
  };
}

function sprintView(sprint: SprintSummary): Record<string, unknown> {
  return {
    id: sprint.id,
    project: sprint.project,
    number: sprint.number,
    name: sprint.name,
    goal: sprint.goal,
    start_date: sprint.startDate,
    end_date: sprint.endDate,
    status: sprint.status,
    started_at: sprint.startedAt,
    ended_at: sprint.endedAt,
    carryover_to_sprint_id: sprint.carryoverToSprintId,
    created_by: sprint.createdBy,
    created_at: sprint.createdAt,
    updated_at: sprint.updatedAt,
    item_count: sprint.itemCount,
    outcomes: sprint.outcomes,
  };
}

function detailView(detail: SprintDetail): Record<string, unknown> {
  return { ...sprintView(detail), items: detail.items.map(itemView) };
}

export interface SprintRoutesOptions extends CallerHookOptions {
  readonly service: SprintService;
}

export function sprintRoutes(app: FastifyInstance, opts: SprintRoutesOptions): void {
  const preHandler = callerHook(opts);

  app.get('/api/sprints', { preHandler }, async (request) => {
    const query = listQuerySchema.parse(request.query);
    return (
      await opts.service.list(request.caller!, query.project, {
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.outcome === undefined ? {} : { outcome: query.outcome }),
        ...(query.search === undefined ? {} : { search: query.search }),
        ...(query.sort === undefined ? {} : { sort: query.sort }),
        ...(query.limit === undefined ? {} : { limit: query.limit }),
        ...(query.after_created_at === undefined
          ? {}
          : { afterCreatedAt: query.after_created_at }),
        ...(query.after_id === undefined ? {} : { afterId: query.after_id }),
      })
    ).map(sprintView);
  });

  app.post('/api/sprints', { preHandler }, async (request) => {
    const body = createBodySchema.parse(request.body);
    const detail = await opts.service.create(request.caller!, {
      project: body.project,
      name: body.name,
      goal: body.goal,
      startDate: body.start_date,
      endDate: body.end_date,
    });
    return detailView(detail);
  });

  app.get('/api/sprints/:id', { preHandler }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    return detailView(await opts.service.detail(request.caller!, id));
  });

  app.patch('/api/sprints/:id', { preHandler }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const body = patchBodySchema.parse(request.body);
    const patch: SprintPatch = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.goal !== undefined) patch.goal = body.goal;
    if (body.start_date !== undefined) patch.startDate = body.start_date;
    if (body.end_date !== undefined) patch.endDate = body.end_date;
    return detailView(await opts.service.update(request.caller!, id, patch));
  });

  app.post('/api/sprints/:id/start', { preHandler }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    return detailView(await opts.service.start(request.caller!, id));
  });

  app.post('/api/sprints/:id/complete', { preHandler }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const body = completeBodySchema.parse(emptyBody(request));
    return detailView(
      await opts.service.complete(request.caller!, id, body.carryover_to_sprint_id),
    );
  });

  app.post('/api/sprints/:id/cancel', { preHandler }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    return detailView(await opts.service.cancel(request.caller!, id));
  });

  app.post('/api/sprints/:id/items', { preHandler }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const body = itemBodySchema.parse(request.body);
    return detailView(await opts.service.addItem(request.caller!, id, body.backlog_item_id));
  });

  app.delete('/api/sprints/:id/items/:itemId', { preHandler }, async (request) => {
    const { id, itemId } = itemParamsSchema.parse(request.params);
    return detailView(await opts.service.removeItem(request.caller!, id, itemId));
  });
}
