// Projects presentation - thin Fastify routes. GET /api/local-projects is a
// decision-2 compatibility route (Task-1 ledger ruling): the live dashboard's
// Projects module consumes it. Query strings are ALLOWED - the bridge matches
// the URL PATHNAME only (bridge.mjs:329-331), unlike /api/agents.
//
// Validation: no params exist to validate (bridge accepts none). Errors map
// to the shared envelope with bridge-identical status (500) and message text
// (the readdir failure's err.message, bridge.mjs:332-338) - standing ruling.
//
// The registry routes reuse the tasks caller hook (identity / shared-token /
// open). GET /api/projects needs the `read` capability; the offered list and
// the two writes are human-only (requireHuman lives in the service).
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../../shared/errors/index.js';
import type { Capability } from '../../tasks/domain/capabilities.js';
import { requireCapability, requireHuman } from '../../tasks/application/caller.js';
import { callerHook, type CallerHookOptions } from '../../tasks/presentation/caller.js';
import type { ProjectsService } from '../application/projects-service.js';

export interface ProjectsRoutesOptions extends CallerHookOptions {
  readonly service: ProjectsService;
  /** The role capability matrix (TaskRepository.roles), read per request. */
  readonly matrix: () => Readonly<Record<string, readonly Capability[]>>;
}

const registerBodySchema = z.object({
  name: z.string().min(1).max(120),
  path: z.string().min(1),
});

const idParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export function projectsRoutes(app: FastifyInstance, opts: ProjectsRoutesOptions): void {
  const preHandler = callerHook(opts);
  const humanOnly = async (request: FastifyRequest): Promise<void> => {
    requireHuman(request.caller!);
  };

  app.get('/api/local-projects', async () => {
    try {
      return await opts.service.listLocalProjects();
    } catch (err) {
      // Controlled failure: the bridge never lets a readdir rejection escape
      // the handler (bridge.mjs:332-338). Not auth-gated (decision 4 gates
      // /send, /prompt and the task/project/settings routes; the bridge has no
      // auth here either).
      const message = err instanceof Error ? err.message : String(err);
      throw new AppError(500, 'local_projects_failed', message);
    }
  });

  app.get('/api/projects', { preHandler }, async (request) => {
    requireCapability(request.caller!, opts.matrix(), 'read');
    return opts.service.list();
  });

  app.get('/api/projects/available', { preHandler: [preHandler, humanOnly] }, async () => {
    return opts.service.available();
  });

  app.post('/api/projects', { preHandler }, async (request, reply) => {
    const body = registerBodySchema.parse(request.body);
    const project = await opts.service.register(request.caller!, body);
    return reply.status(201).send(project);
  });

  app.delete('/api/projects/:id', { preHandler }, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    opts.service.remove(request.caller!, id);
    return reply.status(204).send();
  });
}
