# Phase 1 browser acceptance - record

Date: 2026-12-13. Browser: the operator's Chrome-family browser (browse relay),
real session, real data. The UI under test is the static export served at
`http://127.0.0.1:3005/ui` from the deployed build (`7ba3403` code, `b27c61f`
docs). Screenshots: `.archives/phase1-acceptance/` (gitignored, local).

The acceptance used the existing records only: one project with real work
(Agents-Lobby), two empty registered projects (TaskFlow, second-project), one
completed sprint with review/retrospective/action, two Done tasks, two approvals
(one by an agent), two delivery rows. No synthetic activity was created.

## Results

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Project selection | PASS | `Projects` rail lists three registered projects with project-scoped agent counts (Agents-Lobby 5, TaskFlow 3, second-project 1); ImmigApp appears only as a chat conversation, not as a project (unregistered, as decided). |
| 2 | Project isolation - lists | PASS | TaskFlow shows `No backlog items yet`, `Done 0`, `No closed sprints yet`; the API agrees (`/api/sprints?project=TaskFlow` -> 0). |
| 3 | Project isolation - switched session | **FAIL, then PASS after fix** | With a sprint detail open in Agents-Lobby, switching to TaskFlow kept Agents-Lobby's sprint #1 detail (review, retrospective, action and its live controls) under the TaskFlow header. Reproduced with refs; screenshot `phase1-08-leak-taskflow.png`. Fixed: the sprint panel now drops its selection when the project changes, with a load-bearing test (fails without the fix). Re-checked in the browser after deployment: switching to TaskFlow shows no sprint detail and no review text (`2026-12-13-maturity-release.md`). |
| 4 | Product backlog view | PASS | Item #1 `done`, `1/1 tasks Done`, reopen control, override-reason field; create controls disabled until valid; no phantom items. |
| 5 | Sprint history, review, retrospective, action | PASS | Sprint #1 `completed`, outcomes `1 completed / 0 carried / 0 dropped`, review (outcome, summaries, participants, author, date), retrospective, one action with owner and status control. |
| 6 | Task lifecycle visibility | PASS | Flow board shows the Done task with assignee, backlog link and `Approval: approved - revision 2`; the six lanes render even when empty. |
| 7 | Approvals | PASS | Approval dialog lists both decisions, including the agent decision (`Nia`, at revision 3) and the boss decision at revision 2, each marked `current`. No self-approval offered. |
| 8 | Reports | PASS | Backlog 1 done; active sprint none; operations `2 tasks: 2 Done`; sprint history; review/retro; approval audit; bypass `none`; activity feed newest-first; portfolio consistent with the per-project report. |
| 9 | Coordination panel | PASS | Exactly the five project agents with live presence and workload; open blockers `none`; delivery picker empty because the only task is Done (the terminal-refusal fix working); merged history including the delivery entry. |
| 10 | Cross-project write safety in the UI | **FAIL (code-level), fixed** | The delivery picker kept its selected task id across a project switch. The human and boss are global, so a stale id could deliver another project's task from the wrong view. Not reproducible live because no eligible (assigned, non-Done) task exists; fixed by clearing the selection on project change, with a load-bearing test. |
| 11 | Permission-aware rendering | PASS (human view) | The browser session is the human identity (loopback cookie), so every control is present by design. Agent scoping was verified against the API with an agent token: `/api/coordination/agents` returns 5 project agents, `/api/coordination/portfolio` answers `403 human_only`, work reads outside the project answer `403 project_forbidden`. Capability-gated rendering is covered by the panel tests (delivery requires `assign`, blockers require `comment`). |
| 12 | Error states | PASS | On first load the UI showed `Can't reach the lobby API - showing the last data loaded` with a working `Retry`; the retry recovered and the banner cleared. This is the designed degraded state, triggered here by an OPS-06 stall during load. |
| 13 | Stale copy | **FAIL, fixed** | The Reports portfolio footer said agent availability is unavailable ("no reliable presence signal"). False since ACM shipped. Replaced with a pointer to the Coordination panel. |
| 14 | Office module | PASS (excluded) | The `Office` tab renders `Office / Coming soon`, matching the exclusion decision; no rooms, maps or avatars. |
| 15 | Settings | PASS | The settings menu offers Appearance, Dark mode, Server, Connection, Board, Tags and Roles; Tags and Roles are the human-only administration surfaces. |
| 16 | UI matches the operating rules | PASS after fixes | Empty states are labelled, absent data is "not recorded", one active sprint is enforced by the server and shown by the UI, Done tasks are not offered for delivery. |

## Defects found

1. **Sprint detail leaked across a project switch** (Important). User-visible
   cross-project data display, with live controls that could create a backlog
   item in the wrong project from another project's retrospective action.
   Fixed in `SprintPanel` (selection and edit state reset on project change).
2. **Delivery selection survived a project switch** (Important, code-level).
   A stale task id could be delivered while viewing a different project.
   Fixed in `CoordinationPanel` (selection and result reset on project change).
3. **Stale presence copy in Reports** (Minor). Fixed.

## Remaining limitations (not defects)

- An agent-role browser session cannot be produced by switching identity in the
  UI; agent scoping was therefore verified through the API with an agent token
  plus the capability-gated component tests.
- The first-load banner will reappear whenever the API is unavailable (by
  design). OPS-06 can trigger it; it is not a UI defect.
- The UI uses the middle dot in some copy, which is not ASCII. Pre-existing,
  cosmetic, and outside this increment.

## Verdict

Phase 1 browser acceptance: **PASS for the deployed build.** The three findings
were fixed with regression tests, independently reviewed, deployed as
`3981a15`, and re-checked in the browser (two of them live; the delivery
selection by its load-bearing test, because no eligible task exists). Evidence
and the re-check table: `2026-12-13-maturity-release.md`.
