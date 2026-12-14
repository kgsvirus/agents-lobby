// Verdicts application - persistence port (modules/verdicts/application).
import type { NewVerdict, VerdictRecord } from '../domain/verdict.js';

export interface VerdictStore {
  insert(input: NewVerdict): VerdictRecord;
  findById(id: number): VerdictRecord | null;
  hasPassVerdict(taskId: number, revision: number, implementationRefNorm: string): boolean;
  hasFailedVerdict(taskId: number, revision: number, implementationRefNorm: string): boolean;
}
