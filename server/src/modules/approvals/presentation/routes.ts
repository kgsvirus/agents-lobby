// Approvals presentation - thin Fastify routes (modules/approvals).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../../shared/errors/index.js';
import type { ApprovalService } from '../application/approval-service.js';
import { callerHook, type CallerHookOptions } from '../../tasks/presentation/caller.js';

const taskParamsSchema = z.object({ id: z.coerce.number().int().positive() });
const authParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
  authId: z.coerce.number().int().positive(),
});

const decisionBodySchema = z.object({
  decision: z.enum(['approved', 'rejected', 'bypass']),
  body: z.string().nullable().optional(),
  bypass_authorization_id: z.number().int().positive().optional(),
  verdict_id: z.number().int().positive().optional(),
});

const authorizationBodySchema = z.object({
  authorized_boss: z.string().min(1),
  reason: z.string(),
  ttl_hours: z.number().int().optional(),
  revision: z.number().int().positive().optional(),
  implementation_ref: z.string().nullable().optional(),
});

function approvalView(record: {
  id: number;
  taskId: number;
  revision: number;
  implementationRef: string | null;
  implementationRefNorm: string;
  decision: string;
  bypassKind: string | null;
  bypassAuthorizationId: number | null;
  humanAuthorizer: string | null;
  bossActor: string | null;
  overriddenApprovalId: number | null;
  verdictId: number | null;
  actor: string;
  actorKind: string;
  body: string | null;
  ts: string;
} | null): Record<string, unknown> | null {
  if (record === null) return null;
  return {
    id: record.id,
    task_id: record.taskId,
    revision: record.revision,
    implementation_ref: record.implementationRef,
    implementation_ref_norm: record.implementationRefNorm,
    decision: record.decision,
    bypass_kind: record.bypassKind,
    bypass_authorization_id: record.bypassAuthorizationId,
    human_authorizer: record.humanAuthorizer,
    boss_actor: record.bossActor,
    overridden_approval_id: record.overriddenApprovalId,
    verdict_id: record.verdictId,
    actor: record.actor,
    actor_kind: record.actorKind,
    body: record.body,
    ts: record.ts,
  };
}

function authorizationView(record: {
  id: number;
  taskId: number;
  revision: number;
  implementationRef: string | null;
  implementationRefNorm: string;
  authorizedBoss: string;
  reason: string;
  authorizedBy: string;
  authorizedAt: string;
  expiresAt: string;
  terminalKind: string | null;
  terminalAt: string | null;
  consumedApprovalId: number | null;
  revokedBy: string | null;
  state: string;
}): Record<string, unknown> {
  return {
    id: record.id,
    task_id: record.taskId,
    revision: record.revision,
    implementation_ref: record.implementationRef,
    implementation_ref_norm: record.implementationRefNorm,
    authorized_boss: record.authorizedBoss,
    reason: record.reason,
    authorized_by: record.authorizedBy,
    authorized_at: record.authorizedAt,
    expires_at: record.expiresAt,
    terminal_kind: record.terminalKind,
    terminal_at: record.terminalAt,
    consumed_approval_id: record.consumedApprovalId,
    revoked_by: record.revokedBy,
    state: record.state,
  };
}

export interface ApprovalRoutesOptions extends CallerHookOptions {
  readonly service: ApprovalService;
}

export function approvalRoutes(app: FastifyInstance, opts: ApprovalRoutesOptions): void {
  const preHandler = callerHook(opts);

  app.get('/api/tasks/:id/approvals', { preHandler }, async (request) => {
    const { id } = taskParamsSchema.parse(request.params);
    const view = await opts.service.list(request.caller!, id);
    return {
      task_id: view.taskId,
      revision: view.revision,
      implementation_ref: view.implementationRef,
      implementation_ref_norm: view.implementationRefNorm,
      caller_kind: view.callerKind,
      latest_for_pair: approvalView(view.latestForPair),
      latest_overall: approvalView(view.latestOverall),
      approvals: view.approvals.map(approvalView),
      authorizations: view.authorizations.map(authorizationView),
    };
  });

  app.post('/api/tasks/:id/approvals', { preHandler }, async (request) => {
    const { id } = taskParamsSchema.parse(request.params);
    const body = decisionBodySchema.parse(request.body);
    if (body.decision === 'bypass') {
      if (body.bypass_authorization_id === undefined) {
        throw new AppError(400, 'validation_error', 'bypass_authorization_id is required');
      }
      return approvalView(
        await opts.service.consume(request.caller!, id, body.bypass_authorization_id),
      );
    }
    return approvalView(
      await opts.service.recordDecision(
        request.caller!,
        id,
        body.decision,
        body.body,
        body.verdict_id,
      ),
    );
  });

  app.post('/api/tasks/:id/approvals/bypass-authorizations', { preHandler }, async (request) => {
    const { id } = taskParamsSchema.parse(request.params);
    const body = authorizationBodySchema.parse(request.body);
    return authorizationView(
      await opts.service.createAuthorization(request.caller!, id, {
        authorizedBoss: body.authorized_boss,
        reason: body.reason,
        ttlHours: body.ttl_hours,
        revision: body.revision,
        implementationRef: body.implementation_ref,
      }),
    );
  });

  app.post(
    '/api/tasks/:id/approvals/bypass-authorizations/:authId/revoke',
    { preHandler },
    async (request) => {
      const { id, authId } = authParamsSchema.parse(request.params);
      return authorizationView(await opts.service.revoke(request.caller!, id, authId));
    },
  );
}
