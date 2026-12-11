// Review/retrospective domain vocabulary (modules/planning/domain).
export const RETRO_ACTION_STATUSES = ['open', 'in_progress', 'done', 'dropped'] as const;
export type RetroActionStatus = (typeof RETRO_ACTION_STATUSES)[number];

export interface SprintReviewRecord {
  id: number;
  sprintId: number;
  outcome: string;
  completedSummary: string;
  incompleteSummary: string;
  stakeholderFeedback: string | null;
  reviewDate: string;
  participants: string[];
  author: string;
  createdAt: string;
}

export interface SprintRetrospectiveRecord {
  id: number;
  sprintId: number;
  wentWell: string;
  didNotGoWell: string;
  author: string;
  createdAt: string;
}

export interface RetroActionRecord {
  id: number;
  sprintId: number;
  text: string;
  owner: string;
  status: RetroActionStatus;
  backlogItemId: number | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}
