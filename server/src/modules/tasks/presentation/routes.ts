// Tasks presentation - thin Fastify routes (modules/tasks/presentation).
//
// Validation (zod) + the shared error envelope only; every handler resolves
// the caller and delegates to TaskService. The caller pre-handler reuses the
// chat module's credential modes, so identity / shared-token / open behave
// exactly like the rest of the app.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { STATUSES } from '../domain/statuses.js';
import type { TaskFilter } from '../domain/task.js';
import type { TaskService } from '../application/task-service.js';
import type { TaskPatch } from '../application/ports.js';
import { requireHuman } from '../application/caller.js';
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
  assignee: z.string().trim().min(1).nullable().optional(),
  tag_id: z.number().int().positive().nullable().optional(),
  external_ref: z.string().min(1).nullable().optional(),
  backlog_item_id: z.number().int().positive().nullable().optional(),
  implementation_ref: z.string().nullable().optional(),
  dependencies: z.array(dependencySchema).optional(),
});

const moveBodySchema = z.object({
  to_status: z.enum(STATUSES),
  expected_status: z.enum(STATUSES),
  note: z.string().max(2000).optional(),
});

const patchBodySchema = z
  .object({
    title: z.string().optional(),
    description: z.string().nullable().optional(),
    acceptance_criteria: z.string().nullable().optional(),
    assignee: z.string().trim().min(1).nullable().optional(),
    tag_id: z.number().int().positive().nullable().optional(),
    phase: z.number().int().optional(),
    backlog_item_id: z.number().int().positive().nullable().optional(),
    implementation_ref: z.string().nullable().optional(),
  })
  .strict();

const commentBodySchema = z.object({
  body: z.string().min(1).max(2000),
});

const dependencyParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
  dependsOnId: z.coerce.number().int().positive(),
});

const gateBodySchema = z.object({
  gate_status: z.enum(STATUSES),
});

const tagBodySchema = z.object({
  name: z.string(),
});

const roleParamsSchema = z.object({
  role: z.string().min(1),
});

const roleBodySchema = z.object({
  capabilities: z.array(z.string()),
  /** The client's known vocabulary; absent on an old cached bundle (D8). */
  vocabulary: z.array(z.string()).optional(),
});

export interface TasksRoutesOptions extends CallerHookOptions {
  readonly service: TaskService;
}

export function tasksRoutes(app: FastifyInstance, opts: TasksRoutesOptions): void {
  const preHandler = callerHook(opts);
  // Fastify parses the body before preHandler runs; this guard sits in
  // preHandler so every settings request, well-formed or not, answers a
  // non-human caller with the human_only refusal before the handler's
  // validation or service call.
  const humanOnly = async (request: FastifyRequest): Promise<void> => {
    requireHuman(request.caller!);
  };

  app.get('/api/tasks', { preHandler }, async (request) => {
    const query = listQuerySchema.parse(request.query);
    const filter: TaskFilter = { project: query.project };
    if (query.phase !== undefined) filter.phase = query.phase;
    if (query.status !== undefined) filter.status = query.status;
    if (query.assignee !== undefined) filter.assignee = query.assignee;
    if (query.tag !== undefined) filter.tagId = query.tag;
    return opts.service.listTasks(request.caller!, filter);
  });

  app.get('/api/tasks/counts', { preHandler }, async (request) => {
    return opts.service.counts(request.caller!);
  });

  app.get('/api/tasks/meta', { preHandler }, async (request) => {
    return opts.service.meta(request.caller!);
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
      backlogItemId: body.backlog_item_id,
      implementationRef: body.implementation_ref,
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
      body.note,
    );
  });

  // OD-1: scoped self-claim (developers only, own project, unassigned task).
  app.post('/api/tasks/:id/claim', { preHandler }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    return opts.service.claimTask(request.caller!, id);
  });

  app.patch('/api/tasks/:id', { preHandler }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const body = patchBodySchema.parse(request.body);
    const patch: TaskPatch = {};
    if (body.title !== undefined) patch.title = body.title;
    if (body.description !== undefined) patch.description = body.description;
    if (body.acceptance_criteria !== undefined) {
      patch.acceptanceCriteria = body.acceptance_criteria;
    }
    if (body.assignee !== undefined) patch.assignee = body.assignee;
    if (body.tag_id !== undefined) patch.tagId = body.tag_id;
    if (body.phase !== undefined) patch.phase = body.phase;
    if (body.backlog_item_id !== undefined) patch.backlogItemId = body.backlog_item_id;
    if (body.implementation_ref !== undefined) patch.implementationRef = body.implementation_ref;
    return opts.service.updateTask(request.caller!, id, patch);
  });

  app.delete('/api/tasks/:id', { preHandler }, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    await opts.service.deleteTask(request.caller!, id);
    return reply.status(204).send();
  });

  app.post('/api/tasks/:id/comments', { preHandler }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const body = commentBodySchema.parse(request.body);
    return opts.service.addComment(request.caller!, id, body.body);
  });

  app.post('/api/tasks/:id/dependencies', { preHandler }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const body = dependencySchema.parse(request.body);
    return opts.service.addDependency(
      request.caller!,
      id,
      body.depends_on_task_id,
      body.gate_status,
    );
  });

  app.patch('/api/tasks/:id/dependencies/:dependsOnId', { preHandler }, async (request) => {
    const { id, dependsOnId } = dependencyParamsSchema.parse(request.params);
    const body = gateBodySchema.parse(request.body);
    return opts.service.setGate(request.caller!, id, dependsOnId, body.gate_status);
  });

  app.delete('/api/tasks/:id/dependencies/:dependsOnId', { preHandler }, async (request, reply) => {
    const { id, dependsOnId } = dependencyParamsSchema.parse(request.params);
    await opts.service.removeDependency(request.caller!, id, dependsOnId);
    return reply.status(204).send();
  });

  app.get('/api/settings/tags', { preHandler: [preHandler, humanOnly] }, async (request) => {
    return opts.service.listTags(request.caller!);
  });

  app.post('/api/settings/tags', { preHandler: [preHandler, humanOnly] }, async (request) => {
    const body = tagBodySchema.parse(request.body);
    return opts.service.createTag(request.caller!, body.name);
  });

  app.patch('/api/settings/tags/:id', { preHandler: [preHandler, humanOnly] }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const body = tagBodySchema.parse(request.body);
    return opts.service.renameTag(request.caller!, id, body.name);
  });

  app.delete('/api/settings/tags/:id', { preHandler: [preHandler, humanOnly] }, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    await opts.service.deleteTag(request.caller!, id);
    return reply.status(204).send();
  });

  app.get('/api/settings/roles', { preHandler: [preHandler, humanOnly] }, async (request) => {
    return opts.service.roles(request.caller!);
  });

  app.put('/api/settings/roles/:role', { preHandler: [preHandler, humanOnly] }, async (request) => {
    const { role } = roleParamsSchema.parse(request.params);
    const body = roleBodySchema.parse(request.body);
    return opts.service.setRoleCapabilities(request.caller!, role, body.capabilities, body.vocabulary);
  });
}
