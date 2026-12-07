// Typed event payloads for the internal event bus (single shared `events`
// sequence - assessment §7). Schemas live here; shared/types derives the TS
// map from them so there is one source of truth.
import { z } from 'zod';
import { wireMessageSchema } from './wire.js';

export const eventPayloadSchemas = {
  /** Payload = the wire message row; the messages table stays the content source of truth. */
  'message.created': wireMessageSchema,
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
} as const satisfies Record<string, z.ZodType>;

export type EventPayloads = typeof eventPayloadSchemas;
