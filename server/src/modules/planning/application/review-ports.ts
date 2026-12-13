// Review/retrospective persistence port (modules/planning/application).
import type { Capability } from '../../tasks/domain/capabilities.js';
import type {
  RetroActionRecord,
  RetroActionStatus,
  SprintRetrospectiveRecord,
  SprintReviewRecord,
} from '../domain/review.js';

export interface NewReview {
  sprintId: number;
  outcome: string;
  completedSummary: string;
  incompleteSummary: string;
  stakeholderFeedback: string | null;
  reviewDate: string;
  participantsJson: string;
  author: string;
  createdAt: string;
}

export interface NewRetrospective {
  sprintId: number;
  wentWell: string;
  didNotGoWell: string;
  author: string;
  createdAt: string;
}

export interface NewRetroAction {
  sprintId: number;
  text: string;
  owner: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReviewStore {
  transaction<T>(fn: () => T): T;
  findReview(sprintId: number): SprintReviewRecord | null;
  insertReview(input: NewReview): SprintReviewRecord;
  findRetro(sprintId: number): SprintRetrospectiveRecord | null;
  insertRetro(input: NewRetrospective): SprintRetrospectiveRecord;
  actionsOf(sprintId: number): RetroActionRecord[];
  findAction(sprintId: number, actionId: number): RetroActionRecord | null;
  insertAction(input: NewRetroAction): RetroActionRecord;
  setActionStatus(sprintId: number, actionId: number, status: RetroActionStatus): void;
  deleteAction(sprintId: number, actionId: number): boolean;
  linkAction(sprintId: number, actionId: number, backlogItemId: number): void;
  roles(): Record<string, readonly Capability[]>;
}
