import type {
  Channel,
  Confidence,
  DeadCause,
  EvidenceSource,
  Resolution,
  TransportState,
} from '../domain/delivery.js';

export interface DeliveryRow {
  id: number;
  deliveryKey: string;
  messageId: number | null;
  sender: string;
  recipient: string;
  recipientSession: string | null;
  channel: Channel;
  project: string | null;
  taskId: number | null;
  taskTitle: string | null;
  round: number | null;
  kind: string;
  correlationKey: string | null;
  correlationState: string;
  correlationConfidence: Confidence | null;
  transportState: TransportState;
  transportConfidence: Confidence;
  processingState: string;
  processingConfidence: Confidence | null;
  ackState: string;
  ackConfidence: Confidence | null;
  claimedAt: string | null;
  claimedBy: string | null;
  leaseExpiresAt: string | null;
  lastAttemptAt: string | null;
  attemptGeneration: number;
  artifactPath: string | null;
  artifactVersion: string | null;
  attempts: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  deadCause: DeadCause | null;
  unknownSince: string | null;
  acceptedAt: string | null;
  inboxAt: string | null;
  processingAt: string | null;
  processingEndedAt: string | null;
  ackedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NewDelivery {
  deliveryKey: string;
  messageId?: number | null;
  sender: string;
  recipient: string;
  recipientSession?: string | null;
  channel: Channel;
  project?: string | null;
  taskId?: number | null;
  taskTitle?: string | null;
  round?: number | null;
  kind: string;
  correlationKey?: string | null;
  correlationState?: string;
  correlationConfidence?: Confidence | null;
  transportState?: TransportState;
  transportConfidence: Confidence;
  processingState?: string;
  processingConfidence?: Confidence | null;
  ackState?: string;
  ackConfidence?: Confidence | null;
  deadCause?: DeadCause | null;
  unknownSince?: string | null;
  now?: string;
}

export interface AttemptRow {
  id: number;
  deliveryId: number;
  generation: number;
  attemptNo: number;
  worker: string;
  claimedAt: string;
  leaseExpiresAt: string;
  result: string;
  error: string | null;
  createdAt: string;
}

export interface ResolutionRow {
  id: number;
  deliveryId: number;
  kind: string;
  actor: string;
  actorKind: string;
  authorization: string;
  evidenceSource: EvidenceSource | null;
  evidenceRef: string | null;
  reason: string;
  previousState: TransportState;
  newState: TransportState;
  generation: number;
  createdAt: string;
}

export interface ClaimOptions {
  worker: string;
  leaseMs: number;
  now: string;
}

export interface ResolveInput {
  resolution: Resolution;
  evidenceSource: EvidenceSource;
  evidenceRef?: string | null;
  reason: string;
  actor: string;
  actorKind: 'human' | 'system' | 'coordinator';
  authorization: 'human' | 'automatic' | 'coordinator';
  now: string;
}

export interface RequeueInput {
  actor: string;
  reason: string;
  now: string;
}

export interface DeliveryRepository {
  insert(input: NewDelivery): DeliveryRow;
  findByKey(key: string): DeliveryRow | null;
  findById(id: number): DeliveryRow | null;
  claim(id: number, options: ClaimOptions): DeliveryRow | null;
  recordResult(
    id: number,
    generation: number,
    state: 'accepted' | 'failed' | 'outcome_unknown',
    options: { error?: string | null; now: string },
  ): DeliveryRow | null;
  expireLeases(now: string, generation: number): number;
  resolve(id: number, input: ResolveInput): DeliveryRow;
  requeue(id: number, input: RequeueInput): DeliveryRow;
  recordStaleAttempt(
    id: number,
    generation: number,
    attemptNo: number,
    worker: string,
    error: string,
    now: string,
  ): boolean;
  touch(id: number, options: { lastError?: string | null; now: string }): void;
  refreshMessageProjection(messageId: number, options?: { noIntended?: boolean }): number;
  listAttempts(id: number): AttemptRow[];
  listResolutions(id: number): ResolutionRow[];
  listByMessage(messageId: number): DeliveryRow[];
  findByCorrelationKey(key: string): DeliveryRow[];
  reconciliationCandidates(): DeliveryRow[];
  markCorrelation(
    id: number,
    generation: number,
    state: string,
    confidence: 'observed' | 'estimated',
  ): DeliveryRow | null;
  /**
   * D13: writes one ambiguity group atomically. Every member must satisfy its
   * own conditional write or the group writes nothing at all.
   */
  markCorrelationGroup(
    members: readonly { id: number; generation: number }[],
    state: string,
    confidence: 'observed' | 'estimated',
  ): DeliveryRow[];
  markInbox(id: number, generation: number, evidenceRef: string, now: string): DeliveryRow | null;
  setCorrelationKey(id: number, generation: number, key: string): DeliveryRow | null;
  pendingForSession(sessionId: string): DeliveryRow[];
}

export interface RoundRow {
  id: number;
  taskId: number;
  project: string;
  round: number;
  owner: string;
  writer: string | null;
  reviewersJson: string;
  artifactPath: string | null;
  frozenVersion: string | null;
  state: string;
  openedAt: string;
  closedAt: string | null;
  closedBy: string | null;
  closedVersion: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NewRound {
  taskId: number;
  project: string;
  round: number;
  owner: string;
  writer?: string | null;
  reviewersJson?: string;
  artifactPath?: string | null;
  frozenVersion?: string | null;
  state: 'open' | 'closed' | 'invalidated';
  openedAt: string;
  now?: string;
}

export interface RoundRepository {
  create(input: NewRound): RoundRow;
  find(taskId: number, round: number): RoundRow | null;
}

export interface EscalationRow {
  id: number;
  subjectKind: string;
  subjectId: number | null;
  reason: string;
  tier: number;
  raisedBy: string;
  raisedAt: string;
  resolvedAt: string | null;
  details: string | null;
}

export interface NewEscalation {
  subjectKind: string;
  subjectId?: number | null;
  reason: string;
  tier: number;
  raisedBy: string;
  details?: string | null;
  now?: string;
}

export interface EscalationRepository {
  create(input: NewEscalation): EscalationRow;
  list(): EscalationRow[];
}
