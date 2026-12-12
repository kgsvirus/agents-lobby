# OD-1 implementation record - scoped developer self-claim

Date: 2026-12-13
Branch: `feat/od-1-self-claim` (based on `7a2aed3`, the docs tip; not merged,
not deployed)

## What was approved

OD-1: a developer may claim an **unassigned** task in **its own registered
project**. Claiming must be atomic, must produce the normal revision and task
event, and must not grant cross-project claiming, claiming of work assigned to
another agent, or any reassignment/handoff authority.

## What changed

| File | Change |
|---|---|
| `server/src/modules/tasks/domain/capabilities.ts` | `claim` added to the capability vocabulary (in the position after `assign`) |
| `server/src/modules/tasks/infrastructure/seed.ts` | `claim` granted to the `developer` role only; every other seat is unchanged |
| `server/src/modules/tasks/infrastructure/task-repository.ts` | `claim(id, assignee)`: one conditional `UPDATE ... WHERE id = ? AND assignee IS NULL AND status <> 'Done'` that also bumps `revision`, re-derives `implementation_ref_norm` and sets `updated_at` |
| `server/src/modules/tasks/application/ports.ts` | `claim` added to the `TaskStore` port |
| `server/src/modules/tasks/application/task-service.ts` | `claimTask(caller, id)`: capability gate, 404, membership gate, already-assigned and Done refusals, then the conditional update, the `assigned` task event and the bus event inside one transaction |
| `server/src/modules/tasks/presentation/routes.ts` | `POST /api/tasks/:id/claim` (no body) |
| `web/src/lib/tasks.ts` | `claim` added to the web capability vocabulary so the settings matrix can show and revoke it (parity test enforces the order) |

No migration, no schema change, no configuration change. The permission row is
added by the existing idempotent seed at server start; the deployed canonical
database is untouched until a deployment starts the new code.

## Semantics

- A caller needs the `claim` capability (seeded only for `developer`) **and**
  membership of the task's project (`requireProjectAccess`). A role-less agent
  fails closed as before.
- Human, boss, coordinator, scrum-master, qa-reviewer, product-architect and
  devops-maintainer keep their exact capability sets; none can call the route.
  A human or boss still assigns through `PATCH /api/tasks/:id` as before.
- The route refuses with `task_already_assigned` (409) when the task has an
  assignee (the assignee check runs first, so a Done task that still has an
  assignee reports `task_already_assigned`), `task_terminal` (409) for an
  unassigned Done task, and `project_forbidden` (403) outside the caller's
  membership. A successful claim writes an `assigned` task event with
  `actor_kind = agent`, `old_value` null and the caller as `new_value`, and
  publishes `task.updated`.
- Concurrency: the single conditional UPDATE means exactly one concurrent
  claimer can change the row; the loser re-reads and gets 409. Because the
  revision bumps, any approval recorded against the previous revision becomes
  stale under the existing Done gate - no new approval logic was added.

## OD-2 - no code change, by inspection

`approve` is already seeded only for `human`, `boss` and `qa-reviewer`
(`seed.ts`); `ApprovalService.decide` requires the `approve` capability, refuses
self-approval by the assignee or creator and binds every decision to the task's
current `(revision, implementation_ref_norm)`. Existing tests already exercise a
`qa-reviewer` **agent** approving over HTTP (`server/test/approvals.test.ts`
uses the `qa` agent token as the default approver). The approval was therefore
already enforced; this change only records it.

## Tests added or updated

New `server/test/tasks-claim.test.ts` (6 tests):

1. a developer claims an unassigned task in its own project - 200, assignee,
   revision 2 and an `assigned` task event with the agent actor;
2. a second claim is refused (`task_already_assigned`) and the first assignee
   and revision are unchanged;
3. an agent of another project is refused (`project_forbidden`);
4. qa-reviewer, coordinator and human are refused (`missing_capability`) and the
   task stays unassigned;
5. two concurrent claims produce exactly one 200 and one 409, one assignee and
   revision 2;
6. a Done task is refused (`task_terminal`), reached through the real gate
   (implementation reference, boss approval, move).

Vocabulary and parity tests were updated: the capability list (server, web,
settings vocabulary), the seat counts (48 rows) and the developer expectations
(canonical order `read, update, claim, move, comment`, seed/rowid order
`read, update, move, comment, claim`). A parity assertion now proves `claim` is
seeded for `developer` only.

## Gates

| Gate | Result |
|---|---|
| Full suite | 116 files / 928 tests passed |
| Server `tsc` | exit 0 |
| Web `tsc --noEmit` | exit 0 |
| `next build` (static export) | exit 0, `Exporting (2/2)` |
| Schema / migrations | unchanged: 0 migration files, no DDL diff |

## Known limits

- The claim route exists on the API only; no button was added to the board. The
  first genuine assignment will show whether the agents need one.
- A claim cannot be undone by the developer (no unclaim); release stays with
  boss/coordinator via reassignment.
- The seed adds the row on the next server start, so a deployment is what makes
  the capability live; nothing in this branch touches the running database.
- Rolling the code back leaves an inert `developer/claim` row in the matrix; the
  old code never asks for it, so it grants nothing.
