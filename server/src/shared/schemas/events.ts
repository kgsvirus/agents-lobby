// Typed event payloads for the internal event bus (single shared `events`
// sequence - assessment §7). Schemas live here; shared/types derives the TS
// map from them so there is one source of truth.
import { z } from 'zod';
import { wireMessageSchema } from './wire.js';

export const eventPayloadSchemas = {
  /** Payload = the wire message row; the messages table stays the content source of truth. */
  'message.created': wireMessageSchema,
  /** One prompt attempt for one session/notice delivery. */
  'message.delivery': z.object({
    messageId: z.number().int().nullable(),
    recipient: z.string().min(1),
    session: z.string().min(1).nullable(),
    channel: z.enum(['session', 'notice', 'archive']),
    accepted: z.boolean(),
    errorCode: z.string().min(1).optional(),
  }),
  /** A coordination delivery moved; the feed/dashboard refetches. */
  'coordination.delivery_changed': z.object({
    deliveryId: z.number().int(),
    recipient: z.string().min(1),
    channel: z.enum(['session', 'notice', 'archive']),
    transportState: z.string().min(1),
    processingState: z.string().min(1),
    ackState: z.string().min(1),
    correlationState: z.string().min(1),
    transportConfidence: z.string().min(1),
    processingConfidence: z.string().min(1).nullable(),
    ackConfidence: z.string().min(1).nullable(),
    taskId: z.number().int().nullable().optional(),
  }),
  'agent.status_changed': z.object({
    name: z.string().min(1),
    status: z.string().min(1),
  }),
  'project.updated': z.object({
    name: z.string().min(1),
  }),
  'task.created': z.object({
    taskId: z.number().int(),
    project: z.string().min(1),
    phase: z.number().int().min(0).max(7),
    status: z.string().min(1),
    actor: z.string().min(1),
  }),
  'task.moved': z.object({
    taskId: z.number().int(),
    from: z.string().min(1),
    to: z.string().min(1),
    actor: z.string().min(1),
  }),
  'task.updated': z.object({
    taskId: z.number().int(),
    field: z.string().min(1),
    actor: z.string().min(1),
  }),
  'task.dependency_added': z.object({
    taskId: z.number().int(),
    dependsOnTaskId: z.number().int(),
    gateStatus: z.string().min(1),
    actor: z.string().min(1),
  }),
  'task.dependency_changed': z.object({
    taskId: z.number().int(),
    dependsOnTaskId: z.number().int(),
    gateStatus: z.string().min(1),
    actor: z.string().min(1),
  }),
  'task.dependency_removed': z.object({
    taskId: z.number().int(),
    dependsOnTaskId: z.number().int(),
    actor: z.string().min(1),
  }),
  'task.commented': z.object({
    taskId: z.number().int(),
    actor: z.string().min(1),
  }),
  'task.deleted': z.object({
    taskId: z.number().int(),
    project: z.string().min(1),
    phase: z.number().int().min(0).max(7),
    title: z.string().min(1),
    actor: z.string().min(1),
  }),
  // ACM (Agent Coordination Management) evidence. Each mutation publishes one
  // of these; the coordination tables remain the durable source of truth.
  'task.delivery.accepted': z.object({
    taskId: z.number().int(),
    deliveryId: z.number().int(),
    project: z.string().min(1),
    toAgent: z.string().min(1),
    actor: z.string().min(1),
  }),
  'task.delivery.failed': z.object({
    taskId: z.number().int(),
    deliveryId: z.number().int(),
    project: z.string().min(1),
    toAgent: z.string().min(1),
    actor: z.string().min(1),
    error: z.string().optional(),
  }),
  'task.delivery.acked': z.object({
    taskId: z.number().int(),
    deliveryId: z.number().int(),
    project: z.string().min(1),
    toAgent: z.string().min(1),
    actor: z.string().min(1),
  }),
  'task.handoff.requested': z.object({
    taskId: z.number().int(),
    handoffId: z.number().int(),
    project: z.string().min(1),
    fromAgent: z.string().min(1),
    toAgent: z.string().min(1),
    actor: z.string().min(1),
  }),
  'task.handoff.accepted': z.object({
    taskId: z.number().int(),
    handoffId: z.number().int(),
    project: z.string().min(1),
    fromAgent: z.string().min(1),
    toAgent: z.string().min(1),
    actor: z.string().min(1),
  }),
  'task.handoff.declined': z.object({
    taskId: z.number().int(),
    handoffId: z.number().int(),
    project: z.string().min(1),
    fromAgent: z.string().min(1),
    toAgent: z.string().min(1),
    actor: z.string().min(1),
  }),
  'task.blocker.raised': z.object({
    taskId: z.number().int(),
    blockerId: z.number().int(),
    project: z.string().min(1),
    severity: z.enum(['low', 'medium', 'high']),
    responsible: z.string().nullable(),
    actor: z.string().min(1),
  }),
  'task.blocker.resolved': z.object({
    taskId: z.number().int(),
    blockerId: z.number().int(),
    project: z.string().min(1),
    actor: z.string().min(1),
  }),
  'task.blocker.escalated': z.object({
    taskId: z.number().int(),
    blockerId: z.number().int(),
    project: z.string().min(1),
    to: z.enum(['project-head', 'boss']),
    tier: z.number().int(),
    actor: z.string().min(1),
  }),
  // #8: deleting a retrospective action is auditable here - the action row is
  // gone, the deletion is the record.
  'sprint.retro_action.deleted': z.object({
    sprintId: z.number().int(),
    actionId: z.number().int(),
    project: z.string().min(1),
    actor: z.string().min(1),
  }),
} as const satisfies Record<string, z.ZodType>;

export type EventPayloads = typeof eventPayloadSchemas;
