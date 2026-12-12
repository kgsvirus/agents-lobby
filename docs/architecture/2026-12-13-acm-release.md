# ACM release and first agent lifecycle record

Date: 2026-12-13 05:00 +08
Release commit: `341427a` (migration 18), UI follow-up `f19a6e8` (web only)

## What was released

Agent Coordination Management (ACM), backend plus UI:

- `task_deliveries`, `task_handoffs`, `task_blockers` (migration
  `0017_sudden_grim_reaper`, journal 18; the `coordination_escalations` CHECK
  gains `blocker`, rebuilt data-preservingly).
- Presence from the live OpenCode session list (`GET /api/session`, Basic auth,
  `{data, cursor}`, `time.updated`, 3-page cap): live / unavailable / unknown,
  never inferred from configuration.
- Delivery: `POST /api/tasks/:id/deliver` (assign + membership), record
  committed before the prompt, accepted/failed with latency and error; ack is
  target-only; processed state is derived from later assignee events.
- Handoff: pending request, same-project target, atomic acceptance fenced on the
  current owner, target-only decline.
- Blockers: raise (comment), resolve (authorized identities), escalate to
  project-head (tier 2) or boss (tier 3) through `coordination_escalations`,
  idempotent via partial unique indexes.
- Portfolio and history: human/boss portfolio with workload, blockers, pending
  handoffs, delivery counts, conflicts; project-scoped coordination history.
- UI: a Coordination panel in the project view (agents/presence/workload,
  blockers with resolve/escalate, delivery of assigned tasks, recent history),
  permission-aware and project-scoped after `f19a6e8`.
- No new capability; `assign` gates delivery/handoff, `comment` gates blockers.

## Deployment

1. Fresh backup `.archives/acm-deploy/dev-pre-acm-20261213T044424.db`
   (sha256 `446c932087c29c8989ed147378d8b32bdff317f81eaafe42e6b543eecf870b61`,
   17 migrations, integrity ok, FK 0).
2. Supervisor stopped; no listener or node process.
3. Checkout `341427a`, `web/out` rebuilt (`Exporting (2/2)`), supervisor started.
4. Verified: 18 migrations, integrity ok, FK 0; the three new tables exist;
   `role_permissions` 48 (developer claim); ready/health 200.
5. Live API: `/api/coordination/agents` returns 10 agents, all presence `live`
   for a human caller; `/api/coordination/portfolio` returns the three projects.
6. UI follow-up `f19a6e8` is web-only (server diff 0) and was applied by checkout
   plus a static rebuild; the server process did not change.

Rollback: previous deployed commit `8395aef`; code-only rollback, no schema
restore (0017 is additive; the escalated CHECK rebuild is data-preserving).

## First real agent lifecycle (OPS-08 validated)

Project Agents-Lobby, sprint 1 "ACM validation", backlog item 1, task 6.

| Step | Evidence |
|---|---|
| Backlog item created and marked ready | item 1, status ready (later done) |
| Sprint created with a goal and started with the item scheduled | sprint 1, active at 20:45:54Z |
| Task created with acceptance criteria, assigned to Mani | task 6, revision 1, `To do` |
| Delivery | `task_deliveries` id 1: `accepted`, session set, **48 ms**, 20:46:02.928Z |
| Agent processed | first Mani event 20:47:36.603Z (**93.7 s** after acceptance): moved To do -> On-going; three evidence comments; `implementation_ref` null -> `341427a`; moved On-going -> For approval at 20:47:45.590Z |
| Independent QA | lifecycle QA accepted; every quoted value reproduced; the delivery derived to `processed` |
| Approval | approval id 2, decision approved, revision 2 / `341427a`, actor boss (qa-reviewer capability unchanged, OD-2) |
| Completion | task 6 `Done`, revision 2; backlog item 1 `done` |
| Sprint close | sprint 1 `completed`, outcomes `{completed:1}`; review 1, retrospective 1, action 1 (owner human, open) |
| Reporting | `/api/reporting/scrums` shows 1 sprint in history, 2 Done tasks; portfolio agrees; no fabricated data |

The agent's validation found a real defect: the Coordination panel showed every
registry agent in a project view while the header counted 5. Fixed in `f19a6e8`
(client-side project filter + regression test, 966 tests green in the branch)
and deployed by rebuilding the static export.

## Limitations

- Presence page cap: the newest 300 of 557 live sessions are read; an agent
  outside that window reads `unavailable`. The registry roster is inside it.
- No delivery read endpoint; processed state is derived server-side and not yet
  shown in the portfolio counts (stored state stays `accepted`).
- Handoff acceptance is exercised by tests, not by a real agent yet.
- Blockers and escalations are implemented and tested, no real blocker occurred.
- Cross-project assignment of a task is still possible through `PATCH assignee`
  for an `assign` holder; delivery refuses to prompt the other project's agent.
