# Phase 2 zero-code pilot - evidence

Date: 2026-12-12 (02:45-02:48 +08:00)

Project: **Agents-Lobby**. Agent: **Mani** (registry role `developer`).
Reviewer: **Nia** (role `qa-reviewer`). Assigner/reviewer of record: the human
principal (operator actions performed by the boss for this pilot only).

## Permission state before the pilot

- Mani, from `GET /api/tasks/meta`: `read, update, move, comment`. No `assign`,
  no `create`, no `approve`.
- Nia: `read, update, move, comment, approve`.
- Human/boss: all capabilities including `assign`, `plan`, `approve`.

## Task

`#1 Pilot: agent completes a bounded Scrum task`, project Agents-Lobby, phase 1.
Acceptance: the assigned agent reads it, comments progress, sets
`implementation_ref` to the deployed release `cc73c43`, requests review, a
qa-reviewer approves the exact revision, and the task reaches Done through the
gate.

## Workflow

| Step | Actor | Mechanism | Result | Friction / gap |
|---|---|---|---|---|
| 1 | human | `POST /api/tasks` | created #1, revision 1, unassigned | none |
| 2 | human | `PATCH /api/tasks/1 {assignee}` | assignee Mani, revision 2 | assignment is silent (no notification) |
| 3 | Mani | `GET /api/tasks?project=&assignee=` | #1 visible | pull only; agent must ask |
| 4 | Mani | `GET /api/tasks/1` | description and AC readable | none |
| 5 | Mani | `POST /api/tasks/1/move` To do -> On-going | status On-going | none |
| 6 | Mani | `POST /api/tasks/1/comments` | comment id 4, actor Mani | none |
| 7 | Mani | `PATCH /api/tasks/1 {implementation_ref}` | revision 3 | evidence submission invalidates prior approvals by design |
| 8 | Mani | `POST /api/tasks/1/comments` | comment id 6 | none |
| 9 | Mani | `POST /api/tasks/1/move` -> For approval | status For approval | none |
| 10 | Nia | `GET /api/tasks/1/approvals` | revision 3, no decision | none |
| 11a | Mani | `POST /api/tasks/1/move` -> Done, before approval | **409**, task unchanged | gate enforced |
| 11b | Nia | `POST /api/tasks/1/approvals {decision:approved}` | approval id 1, revision 3 | none |
| 11c | Mani | `POST /api/tasks/1/move` -> Done | **Done**, revision 3 | none |
| 12 | human | `DELETE /api/tasks/1` | **409 `task_has_approval_audit`** | completed task with approval audit cannot be deleted (by design) |

## Revision and approval evidence

- revision 1 (create) -> 2 (assignee) -> 3 (`implementation_ref`).
- Approval: `id 1`, `revision 3`, `implementation_ref cc73c43...`,
  `decision approved`, `actor Nia`, `actor_kind agent`.
- `latest_for_pair` = the approval; `latest_overall` = the same row.
- Done gate refused the pre-approval move with 409 and left the task at
  `For approval`, revision 3.

## Final data state

- tasks 1 (#1, Done, revision 3); approvals 1; authorizations 0; task_events 8.
- backlog items 0, sprints 0, sprint_items 0, reviews 0 - the pilot created no
  planning records.
- The task is left in Done as the pilot record; deletion is refused by the audit
  guard, which is the designed behaviour.

## Classification of the friction seen

| Observation | Classification |
|---|---|
| Assignment does not notify the agent | **Feature unavailable** (pull works; no push exists) |
| Agent cannot self-assign (`assign` missing for developer) | **Permission by design** (human assignment only in this pilot) |
| Evidence submission bumps revision and invalidates approvals | **By design** (revision-bound approval) |
| Completed task with approval cannot be deleted | **By design** (audit protection) |
| Agent had to be told which task to look at | **Human action required by design** (pull, no notification) |

No operation was denied because of a missing capability that the workflow
required; the only denial (`DELETE`) is an intentional audit guard.

## Verdict

**PASS.** One agent completed an assigned task through the existing lifecycle
without code changes, capability grants or configuration changes. The
limitations observed are notification (absent by design, pull is sufficient) and
the intentional audit guard on deletion. No missing functionality blocked the
workflow.
