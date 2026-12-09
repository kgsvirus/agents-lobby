import type Database from 'better-sqlite3';
import { CoordinationDeliveryRepository } from './infrastructure/delivery-repository.js';
import { CoordinationEscalationRepository } from './infrastructure/escalation-repository.js';
import { CoordinationRoundRepository } from './infrastructure/round-repository.js';
import type {
  DeliveryRepository,
  EscalationRepository,
  RoundRepository,
} from './application/ports.js';

export interface CoordinationModule {
  readonly deliveries: DeliveryRepository;
  readonly rounds: RoundRepository;
  readonly escalations: EscalationRepository;
}

/**
 * P0.1 composition root. Routes, the worker and the observation consumer are
 * deliberately not registered here; they arrive with P0.2-P0.5.
 */
export function createCoordinationModule(sqlite: Database.Database): CoordinationModule {
  return {
    deliveries: new CoordinationDeliveryRepository(sqlite),
    rounds: new CoordinationRoundRepository(sqlite),
    escalations: new CoordinationEscalationRepository(sqlite),
  };
}
