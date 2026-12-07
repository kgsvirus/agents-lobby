// Tasks presentation - thin Fastify routes (modules/tasks/presentation).
//
// Validation (zod) + the shared error envelope only; every handler resolves
// the caller and delegates to TaskService. The caller pre-handler reuses the
// chat module's credential modes, so identity / shared-token / open behave
// exactly like the rest of the app.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { STATUSES } from '../domain/statuses.js';
import type { TaskFilter } from '../domain/task.js';
import type { TaskService } from '../application/task-service.js';
import { callerHook, type CallerHookOptions } from './caller.js';

const idParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const listQuerySchema = z.object({
  project: z.string().min(1),
  phase: z.coerce.number().int().optional(),
  status: z.enum(STATUSES).optional(),
  assignee: z.string().min(1).optional(),
  tag: z.coerce.number().int().positive().optional(),
});

const dependencySchema = z.object({
  depends_on_task_id: z.number().int().positive(),
  gate_status: z.enum(STATUSES).optional(),
});

const createBodySchema = z.object({
  project: z.string().min(1),
  phase: z.number().int(),
  title: z.string(),
  description: z.string().nullable().optional(),
  assignee: z.string().nullable().optional(),
  tag_id: z.number().int().positive().nullable().optional(),
  external_ref: z.string().min(1).nullable().optional(),
  dependencies: z.array(dependencySchema).optional(),
});

const moveBodySchema = z.object({
  to_status: z.enum(STATUSES),
  expected_status: z.enum(STATUSES),
});

export interface TasksRoutesOptions extends CallerHookOptions {
  readonly service: TaskService;
}

export function tasksRoutes(app: FastifyInstance, opts: TasksRoutesOptions): void {
  const preHandler = callerHook(opts);

  app.get('/api/tasks', { preHandler }, async (request) => {
    const query = listQuerySchema.parse(request.query);
    const filter: TaskFilter = { project: query.project };
    if (query.phase !== undefined) filter.phase = query.phase;
    if (query.status !== undefined) filter.status = query.status;
    if (query.assignee !== undefined) filter.assignee = query.assignee;
    if (query.tag !== undefined) filter.tagId = query.tag;
    return opts.service.listTasks(request.caller!, filter);
  });

  app.get('/api/tasks/:id', { preHandler }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    return opts.service.getTask(request.caller!, id);
  });

  app.post('/api/tasks', { preHandler }, async (request) => {
    const body = createBodySchema.parse(request.body);
    return opts.service.createTask(request.caller!, {
      project: body.project,
      phase: body.phase,
      title: body.title,
      description: body.description,
      assignee: body.assignee,
      tagId: body.tag_id,
      externalRef: body.external_ref,
      dependencies: body.dependencies?.map((dependency) => ({
        dependsOnTaskId: dependency.depends_on_task_id,
        gateStatus: dependency.gate_status,
      })),
    });
  });

  app.post('/api/tasks/:id/move', { preHandler }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const body = moveBodySchema.parse(request.body);
    return opts.service.moveTask(
      request.caller!,
      id,
      body.to_status,
      body.expected_status,
    );
  });
}
