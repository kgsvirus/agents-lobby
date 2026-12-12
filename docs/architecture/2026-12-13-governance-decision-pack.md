# Owner decision pack - OD-1 to OD-4

Date: 2026-12-13 (prepared 02:35 +08)

Status: **decided by the owner on 2026-12-13.** OD-1 approved as scoped
developer self-claim, OD-2 approved for qa-reviewer agents, OD-3 approved as
pull-based (no code), OD-4 deferred. Implementation status is recorded at the
end of this document; the recommendations below are preserved as prepared.

Evidence basis: deployed permissions in `.data/dev.db` (`role_permissions`), the
portfolio report (1 Done task, 0 backlog, 0 sprints, 0 reviews across three
registered projects), OPS-08 (no agent message sent since 2026-12-11), and the
accepted OPS-05/OPS-06 records. The detail behind each option is in
`2026-12-13-development-backlog.md`.

## OD-1 - agent self-assignment and handoff

**Recommendation: approve self-claim only** - a developer may claim an
*unassigned* task in a project it belongs to. Handoff to another agent stays out
of this decision.

- Why: the pilot showed assignment is the one manual step left in agent flow.
  `role_permissions` has no `assign` for `developer`, so today only boss, human,
  coordinator and scrum-master can put work on a developer's plate.
- Alternatives: (a) status quo - the boss remains the queue; (b) full assign and
  handoff for developers - too broad, agents could reassign work and the audit
  intent blurs; (c) coordinator-only automation - still a middleman.
- If approved: a developer can take an unassigned task in its own project; every
  claim is a task event; the permission can be revoked with one row.
- If refused: every task keeps flowing through boss/coordinator.
- Minimum implementation: one capability (for example `claim`) granted to
  `developer`, plus a service check that sets the assignee to the caller when the
  task is unassigned (or already assigned to the caller), not terminal and in the
  caller's project, plus tests
  (allowed / already assigned / other project / terminal). The seat row is a
  settings change (`PUT /api/settings/roles/:role`, human-only); the check is
  code and needs its own authorization.
- Does a migration exist today that grants this? No. The permission change is
  data; the capability string is code.

## OD-2 - agent QA authority

**Recommendation: approve qa-reviewer agents as authorized approvers** for tasks
in their project; keep human and boss approval; grant nothing to other agent
roles.

- Why: `qa-reviewer` already holds `approve`; the done gate already binds a
  decision to the exact `(revision, implementation_ref)` and refuses
  self-approval by the assignee or creator; the pilot's approval by Nia was the
  intended flow.
- Alternatives: human-only approval (safest, makes the boss the QA bottleneck
  and invalidates the pilot pattern); approval for any agent (rejected - a
  developer approving its own work defeats the gate).
- If approved: an agent's approval counts when bound to the exact revision; the
  audit records `actor_kind = agent`.
- Minimum implementation: none - a policy statement in this record and the
  register. No code, no migration.

## OD-3 - assignment notifications

**Recommendation: keep pull-based assignments.** Reconsider push only when real
evidence shows a missed assignment or an unacceptable delay.

- Why: no assignment has been made since the pilot; pull costs nothing; the
  delivery row path exists for both directions.
- Alternatives: push a prompt per assignment (token cost, needs delivery
  wiring); digest at the next turn (a middle ground); webhook (new
  infrastructure).
- Evidence threshold for revisiting: a task assigned while the agent's session
  was idle and the agent did not act before its next scheduled turn, or a
  delivery that was refused or lost.
- Minimum implementation if push is later approved: reuse the existing prompt
  transport and delivery rows; no new infrastructure.

## OD-4 - escalation and cross-project allocation

**Recommendation: defer.** No automatic cross-project reassignment; keep the
detection that already exists.

- Why: no blocked task, no resource conflict and no overload exists in the
  portfolio (zero work), so there is nothing to allocate or escalate.
- Alternatives: notify-only escalation first (small, auditable); allocation
  authority (needs a policy and an owner); full automation (rejected).
- Minimum implementation when justified: notification on the existing
  stale/blocked signals in the reporting layer; the `coordination_escalations`
  table already exists and is empty.

## Decision table (owner)

| ID | Question | Recommendation | Owner decision |
|---|---|---|---|
| OD-1 | May a developer claim an unassigned task in its own project? | Approve self-claim only | approve / reject / defer |
| OD-2 | May a qa-reviewer agent approve work without the boss? | Approve for qa-reviewer only | approve / reject / defer |
| OD-3 | Push assignment notifications? | Keep pull | approve / reject / defer |
| OD-4 | Cross-project escalation and allocation authority? | Defer | approve / reject / defer |

## Recorded decisions (2026-12-13)

| ID | Decision | Exact scope and constraints | Implementation |
|---|---|---|---|
| OD-1 | **APPROVED** | A developer may claim an **unassigned** task in **its own registered project**, atomically, producing a revision bump and a task event. No cross-project claim, no claim of work assigned to another agent, no reassignment or handoff authority, no generalized assignment engine. Existing membership, capability and Done-gate checks remain. | **Implemented** on `feat/od-1-self-claim` at `8395aef`: `claim` capability for developers only, one conditional UPDATE, one route, 7 tests. Independently accepted with non-blocking findings; the one Important finding (the HTTP race test did not guard the WHERE clause) is closed by a two-connection store test. No migration; not merged or deployed. |
| OD-2 | **APPROVED** | Agents holding the existing `qa-reviewer` role may approve under the existing revision-bound workflow. Other agent roles gain nothing. Human/Boss authority, the Done gates, audit records and bypass restrictions are unchanged. | **No code change**: inspection shows `approve` is seeded only for human, boss and qa-reviewer and every decision is read and bound to `(revision, implementation_ref_norm)`. |
| OD-3 | **APPROVED** | Keep pull-based assignment. No push notification, no polling infrastructure. Prompt acceptance and agent processing remain separate states; delivery is validated on the first genuine assignment. | No code change. |
| OD-4 | **DEFERRED** | No autonomous escalation, no cross-project reassignment, no allocation authority, no automatic priority changes, no expanded agent permissions. Read-only portfolio reporting stays as deployed. | No code change. |

ImmigApp remains unregistered (see its assessment document); marvin keeps no
role and no capability.

After a decision, this record is updated with the outcome and date, and the issue
register's OD section is marked accordingly. Only then are the approved changes
scheduled, implemented, independently reviewed, and released through the normal
stages.
