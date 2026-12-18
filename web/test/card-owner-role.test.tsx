// @vitest-environment jsdom
// Card fields (Workflow 1:1 T5): phase, owner + role, the last handoff
// note line, and the approval state on every board card. Status lives on the
// column header only; a card never repeats a Status line.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { FlowBoard } from '../src/components/FlowBoard';
import type { TaskListItem } from '../src/lib/tasks';

afterEach(cleanup);

const STATUSES = ['To do', 'On-going', 'Ready for testing', 'Testing', 'For approval', 'Done'];
const PHASES = [
  'Planning',
  'Requirements',
  'System Design',
  'Implementation plan',
  'Implementation',
  'Testing',
  'Deployment',
  'Maintenance',
];

const item = (over: Partial<TaskListItem> = {}): TaskListItem => ({
  id: 1,
  project: 'TaskFlow',
  phase: 4,
  title: 'Build the board',
  description: null,
  assignee: 'qa',
  assignee_role: 'qa-reviewer',
  status: 'For approval',
  tag: null,
  backlog_item_id: null,
  backlog_item: null,
  revision: 3,
  implementation_ref: 'abc1234',
  implementation_ref_norm: 'abc1234',
  handoff_note: 'All checks green; ready to sign',
  approval: {
    revision: 3,
    implementation_ref_norm: 'abc1234',
    decision: 'approved',
    bypass_kind: null,
  },
  created_at: '2026-12-10T00:00:00.000Z',
  updated_at: '2026-12-10T00:00:00.000Z',
  blocked_by: [],
  ...over,
});

describe('card fields', () => {
  it('shows phase, owner and role, handoff note and approval state, without repeating status on the card', () => {
    render(
      <FlowBoard
        phases={PHASES}
        phaseFilter={null}
        onPhaseFilter={() => {}}
        statuses={STATUSES}
        project="TaskFlow"
        items={[item()]}
      />,
    );

    expect(screen.getByText('Phase 5 - Implementation')).toBeTruthy();
    expect(screen.queryByText(/Status:/)).toBeNull();
    expect(screen.getByRole('heading', { name: /For approval/ })).toBeTruthy();
    expect(screen.getByText('qa (qa-reviewer)')).toBeTruthy();
    expect(screen.getByText('Handoff: All checks green; ready to sign')).toBeTruthy();
    expect(screen.getByText('Approval: approved - revision 3')).toBeTruthy();
  });

  it('shows an unowned card without a fake role', () => {
    render(
      <FlowBoard
        phases={PHASES}
        phaseFilter={null}
        onPhaseFilter={() => {}}
        statuses={STATUSES}
        project="TaskFlow"
        items={[
          item({
            id: 2,
            title: 'Gate item',
            assignee: null,
            assignee_role: null,
            handoff_note: null,
            status: 'For approval',
            approval: {
              revision: 3,
              implementation_ref_norm: 'abc1234',
              decision: null,
              bypass_kind: null,
            },
          }),
        ]}
      />,
    );

    expect(screen.getByText('Unassigned')).toBeTruthy();
    expect(screen.queryByText(/Status:/)).toBeNull();
    expect(screen.getByRole('heading', { name: /For approval/ })).toBeTruthy();
    expect(screen.getByText('Approval: none - revision 3')).toBeTruthy();
  });
});
