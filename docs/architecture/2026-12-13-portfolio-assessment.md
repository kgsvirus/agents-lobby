# Portfolio assessment - first operational checkpoint

Date: 2026-12-13 (02:15 +08 / 18:15Z)

Method: read-only. `GET /api/reporting/portfolio` and `/api/reporting/scrums`
with the human session token, read-only queries on `.data/dev.db`, `git` state
of the project directories under `projects/`, and `config/agents.json`. No task,
backlog, sprint, agent or repository state was changed; no message was sent.

## Portfolio (live reporting, all three registered projects)

| Project | Tasks | Done | Backlog | Active sprint | Blocked | Review queue | Approvals | Last activity |
|---|---|---|---|---|---|---|---|---|
| Agents-Lobby | 1 | 1 | 0 | - | 0 | 0 | 1 | 2026-12-11T18:47:26Z |
| TaskFlow | 0 | 0 | 0 | - | 0 | 0 | 0 | - |
| second-project | 0 | 0 | 0 | - | 0 | 0 | 0 | - |

Portfolio and per-project reports agree for all three. There is no open backlog
item, no sprint, no task in progress, no blocked task and no review waiting
anywhere in the portfolio.

## Project by project

### Agents-Lobby (the platform itself)

- One task exists: the pilot task, Done at revision 3, approved by Nia on
  2026-12-11; last task event 2026-12-11T18:47:26Z.
- No backlog, no sprint, no review, no approval waiting.
- The platform is deployed at `673bfe1`; the remaining work for this project is
  product development, which is tracked in `2026-12-13-development-backlog.md`
  and needs owner authorization before implementation.

### TaskFlow

- Zero tasks, backlog items and sprints; the platform has never been used for
  work on this project.
- Repository: last commit 2026-11-06 ("docs: mark worktree stale and point to
  canonical state"). 17 uncommitted entries, all tooling, graph/obsidian state,
  agent-configuration files, docs and seven untracked entries (`.claude/`,
  `.opencode/commands/`, `.gitattributes`, `docs/handoffs/`,
  `graphify-out/cache/last_query_stamp`, `opencode.json`,
  `task-4-review.patch`); no source file is modified.
- Agents registered for it: greg, ruben and Dummy (role `coordinator`). Their
  capability set (`assign, comment, create, move, read, update`) would allow
  creating and assigning work; there is no work to create.

### second-project

- Zero tasks, backlog items and sprints.
- Repository: last commit 2026-11-01; 9 uncommitted entries, all graphify or
  obsidian output plus `AGENTS.md`; no source change.
- Agent registered: porty, with no role (the registry has no role for it and `role_seat_overrides` is empty), so it holds no role-derived capabilities. Same conclusion: no work exists.

### ImmigApp (registry note, not part of the portfolio)

- Present in the `projects` registry table with agent marvin, but **not** in
  `registered_projects`, so it has no reporting visibility and is outside the
  portfolio. Registering it would make it operational; that is a portfolio
  change and is left for an owner decision.

## Agent roster and what each role may do today

Capabilities come from `role_permissions` in the deployed database.

| Agent | Project | Role | Capabilities |
|---|---|---|---|
| greg, ruben, Dummy | TaskFlow | coordinator | assign, comment, create, move, read, update |
| porty | second-project | - | none (no role assigned, grants nothing) |
| Sumit | Agents-Lobby | scrum-master | assign, comment, create, move, plan, read, update |
| Mani | Agents-Lobby | developer | comment, move, read, update |
| Jap | Agents-Lobby | product-architect | comment, create, read, update |
| Nia | Agents-Lobby | qa-reviewer | approve, comment, move, read, update |
| Muskan | Agents-Lobby | devops-maintainer | comment, move, read |
| marvin | ImmigApp (unregistered) | - | - |

Consequences that matter for adoption:

- A developer cannot create or assign work: self-assignment (OD-1) is not
  possible under the current permissions, and an agent cannot hand a task to
  another agent. The capability is absent, not merely disallowed.
- A qa-reviewer already holds `approve`; what is missing for autonomous QA is
  the authority decision (OD-2), not the capability.
- Assignment exists for boss, human, coordinator and scrum-master, so the boss
  can create and assign work today if there were work to assign.

## Agent liveness

Not verified. Verifying it would require sending a prompt to a session, and no
send was attempted: there is no work to deliver, and session delivery has not
been exercised since the pilot on 2026-12-11. The first authorized send should
record whether the registered session answers.

## Readiness conclusion

The platform is operational and reporting correctly. The portfolio is
**quiescent**: every project has zero actionable work, and the one completed
task is the pilot. Operational adoption cannot start from the backlog because
there is nothing in it, and inventing tasks to make the numbers move is
explicitly out of bounds.

The legitimate next steps need the owner, not code:

1. Define one real piece of work for one project (or confirm that the projects
   are idle by design), so adoption starts from genuine demand.
2. Decide OD-1 (self-assignment/handoff) and OD-3 (assignment delivery), which
   determine whether agents can pick work up without the boss relaying it.
3. Decide whether ImmigApp is registered into the portfolio.
4. Choose the next product increment from
   `2026-12-13-development-backlog.md`; nothing there is authorized yet.

## OPS-06 at this checkpoint

Zero supervisor lines since 16:45:05Z (about 90 minutes to 18:15Z): no readiness
failure, no restart, no SIGKILL. The anomaly has not returned; there is no
consecutive failure and no availability impact to report. The classification
and evidence remain as recorded in `2026-12-13-operational-observation.md`.
