# Phase 1 acceptance checklist - human browser verification

Date: 2026-12-13
Status: **not accepted.** This checklist is for the owner to execute in a browser.
The boss cannot open a browser in this environment and claims no acceptance.

URL: <http://127.0.0.1:3005/ui>

The UI is the static export built from the deployed commit `673bfe1`. Sign-in is
cookie mode (the browser connects with no paste) or shared-token mode, where the
human token from `.data/peer-auth.json` is pasted once into the browser's
session storage. Do not paste the token into chat or any document.

## Area 1 - Product Backlog

Panel: **Backlog** (create form plus item list).

Expected behaviour and acceptance criteria:

1. Create an item with a title, a type and acceptance criteria; it appears in the
   list with status open and the fields as entered.
2. Mark it ready; the status changes to ready and a task can then be linked to
   it.
3. Drop an item; the status becomes dropped and the drop time is recorded. The
   API does not accept a drop reason today - do not record a failure for the
   missing reason; it is a known low-value gap.
4. Link a task to a ready item; the item shows its linked task and the task
   shows the item. Marking the item done while the linked task is incomplete is
   refused by the completion gate.
5. A caller outside the project sees "No backlog access for this caller."

API cross-check (optional): `GET /api/backlog?project=Agents-Lobby`.

## Area 2 - Sprint Management

Panel: **Sprints**.

Expected behaviour and acceptance criteria:

1. Create a sprint; it is listed with its state.
2. Start a sprint with no scheduled items - refused (`409 sprint_not_ready`).
3. Schedule a ready backlog item into the sprint; scheduling an item that is not
   ready is refused (`409 item_not_ready`).
4. Start the sprint with at least one scheduled item and a non-empty goal; the
   sprint becomes active and the Reports panel shows it as the active sprint. An
   empty goal is refused even when items are scheduled.
5. Remove a scheduled item; the membership closes and the item is no longer in
   the active sprint.

API cross-check: `GET /api/sprints?project=Agents-Lobby`.

## Area 3 - Sprint Review and Retrospective

Panel: **Sprint review**.

Expected behaviour and acceptance criteria:

1. On a non-terminal sprint, creating a review or retrospective is refused
   (`409 sprint_not_terminal`).
2. On a terminal sprint, one review and one retrospective can be recorded (one
   immutable record each; a second record is refused). Participants may be
   provided; an empty list is accepted.
3. Retrospective actions can be added and their status changed; there is no
   delete action, and the review itself cannot be edited.

## Area 4 - Approvals and Bypass

Panel: **Approvals** on a task.

Expected behaviour and acceptance criteria:

1. A decision is bound to the task's current `(revision, implementation_ref)`.
2. The assignee or creator cannot approve its own work (`self-approval`
   refused); a rejection is always allowed.
3. After editing any bump-matrix field (title, description, assignee, tag,
   phase, backlog link or implementation_ref), the previous decision no longer
   satisfies the Done gate (`approval_stale`).
4. Moving to Done without an approval is refused (`approval_required`); after a
   rejection it is refused (`approval_rejected`).
5. Bypass authorization can only be created by the human, with a reason and an
   expiry; consumption is boss-only; an expired authorization is not accepted.
6. Decisions are visible in the Reports approval audit and through
   `GET /api/tasks/:id/approvals`, each with actor and timestamp. The on-task
   approval panel shows only the latest decision.

## Area 5 - Reports, Operations and Portfolio

Panel: **Reports**.

Expected behaviour and acceptance criteria:

1. The project report shows task counts by status, unassigned count, blocked
   tasks, review queue, stale tasks (7-day threshold) and backlog counts,
   matching the API (`GET /api/reporting/scrums?project=...`).
2. The Operations section renders those fields without errors.
3. Portfolio (`GET /api/reporting/portfolio`): human and boss see all registered
   projects; an agent sees only its own project (any non-agent caller sees all).
4. Everything is read-only: no control in the report changes data.

## Record

| Area | Verifier | Date | Outcome |
|---|---|---|---|
| 1 Product Backlog | | | |
| 2 Sprint Management | | | |
| 3 Review and Retrospective | | | |
| 4 Approvals and Bypass | | | |
| 5 Reports, Operations, Portfolio | | | |

Acceptance is recorded only after this table is filled in by the human. Until
then Phase 1 remains "deployed; browser acceptance pending".
