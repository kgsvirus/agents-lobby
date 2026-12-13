// Review/retrospective routes (modules/planning/presentation).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { RETRO_ACTION_STATUSES } from '../domain/review.js';
import type { RetroActionRecord, SprintReviewRecord } from '../domain/review.js';
import type { BacklogItemRecord } from '../domain/backlog.js';
import type { ReviewService } from '../application/review-service.js';
import { callerHook, type CallerHookOptions } from '../../tasks/presentation/caller.js';

const sprintParamsSchema = z.object({ id: z.coerce.number().int().positive() });
const actionParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
  actionId: z.coerce.number().int().positive(),
});

const reviewBodySchema = z.object({
  outcome: z.string(),
  completed_summary: z.string(),
  incomplete_summary: z.string(),
  stakeholder_feedback: z.string().nullable().optional(),
  review_date: z.string(),
  participants: z.array(z.string()),
});

const retroBodySchema = z.object({
  went_well: z.string(),
  did_not_go_well: z.string(),
});

const actionBodySchema = z.object({
  text: z.string(),
  owner: z.string(),
});

const actionStatusBodySchema = z.object({
  status: z.enum(RETRO_ACTION_STATUSES),
});

function reviewView(record: SprintReviewRecord | null): Record<string, unknown> | null {
  if (record === null) return null;
  return {
    id: record.id,
    sprint_id: record.sprintId,
    outcome: record.outcome,
    completed_summary: record.completedSummary,
    incomplete_summary: record.incompleteSummary,
    stakeholder_feedback: record.stakeholderFeedback,
    review_date: record.reviewDate,
    participants: record.participants,
    author: record.author,
    created_at: record.createdAt,
  };
}

function retroView(record: {
  id: number;
  sprintId: number;
  wentWell: string;
  didNotGoWell: string;
  author: string;
  createdAt: string;
} | null): Record<string, unknown> | null {
  if (record === null) return null;
  return {
    id: record.id,
    sprint_id: record.sprintId,
    went_well: record.wentWell,
    did_not_go_well: record.didNotGoWell,
    author: record.author,
    created_at: record.createdAt,
  };
}

function actionView(record: RetroActionRecord): Record<string, unknown> {
  return {
    id: record.id,
    sprint_id: record.sprintId,
    text: record.text,
    owner: record.owner,
    status: record.status,
    backlog_item_id: record.backlogItemId,
    created_by: record.createdBy,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
  };
}

function itemView(item: BacklogItemRecord): Record<string, unknown> {
  return {
    id: item.id,
    project: item.project,
    number: item.number,
    position: item.position,
    title: item.title,
    type: item.type,
    status: item.status,
  };
}

export interface ReviewRoutesOptions extends CallerHookOptions {
  readonly service: ReviewService;
}

export function reviewRoutes(app: FastifyInstance, opts: ReviewRoutesOptions): void {
  const preHandler = callerHook(opts);

  app.get('/api/sprints/:id/review', { preHandler }, async (request) => {
    const { id } = sprintParamsSchema.parse(request.params);
    return reviewView(await opts.service.getReview(request.caller!, id));
  });

  app.post('/api/sprints/:id/review', { preHandler }, async (request) => {
    const { id } = sprintParamsSchema.parse(request.params);
    const body = reviewBodySchema.parse(request.body);
    return reviewView(
      await opts.service.createReview(request.caller!, id, {
        outcome: body.outcome,
        completedSummary: body.completed_summary,
        incompleteSummary: body.incomplete_summary,
        stakeholderFeedback: body.stakeholder_feedback,
        reviewDate: body.review_date,
        participants: body.participants,
      }),
    );
  });

  app.get('/api/sprints/:id/retro', { preHandler }, async (request) => {
    const { id } = sprintParamsSchema.parse(request.params);
    const { retro, actions } = await opts.service.getRetro(request.caller!, id);
    return { retro: retroView(retro), actions: actions.map(actionView) };
  });

  app.post('/api/sprints/:id/retro', { preHandler }, async (request) => {
    const { id } = sprintParamsSchema.parse(request.params);
    const body = retroBodySchema.parse(request.body);
    return retroView(
      await opts.service.createRetro(request.caller!, id, {
        wentWell: body.went_well,
        didNotGoWell: body.did_not_go_well,
      }),
    );
  });

  app.post('/api/sprints/:id/retro/actions', { preHandler }, async (request) => {
    const { id } = sprintParamsSchema.parse(request.params);
    const body = actionBodySchema.parse(request.body);
    return actionView(
      await opts.service.createAction(request.caller!, id, {
        text: body.text,
        owner: body.owner,
      }),
    );
  });

  app.patch('/api/sprints/:id/retro/actions/:actionId', { preHandler }, async (request) => {
    const { id, actionId } = actionParamsSchema.parse(request.params);
    const body = actionStatusBodySchema.parse(request.body);
    return actionView(await opts.service.setActionStatus(request.caller!, id, actionId, body.status));
  });

  app.delete('/api/sprints/:id/retro/actions/:actionId', { preHandler }, async (request, reply) => {
    const { id, actionId } = actionParamsSchema.parse(request.params);
    await opts.service.deleteAction(request.caller!, id, actionId);
    return reply.status(204).send();
  });

  app.post('/api/sprints/:id/retro/actions/:actionId/backlog', { preHandler }, async (request) => {
    const { id, actionId } = actionParamsSchema.parse(request.params);
    const result = await opts.service.linkActionToBacklog(request.caller!, id, actionId);
    return { action: actionView(result.action), item: itemView(result.item) };
  });
}
