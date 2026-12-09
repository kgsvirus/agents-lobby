# Addendum 2 - Final Pre-Implementation Decisions

Date: 2026-12-09
Status: assessment and reconciliation only. No source, schema, migration, config, agent instruction
or runtime data was modified. No commit, no push.
Supersedes: `docs/architecture/2026-12-09-scrum-readiness-reconciliation.md` sections 2.2 (singular
membership), 3.3 (duplicate claim), 5.2 (delivery guarantee), 7 (rows D-D, D-E, D-H, D-L), 10 (Gate 1
and Gate 2 criteria), 11 (C1, C6), 12 (Q1), 13 (unchanged points).
Everything else in Addendum 1 and in the original assessment stands.

Confirmed and unchanged: project id migration in P0, cross-project authorization in P0, approval for
every transition into `Done`, planning and agent-operated as separate gates (Gate 1 and Gate 2),
presence deferred to Gate 3, no scheduler.

---

## 1. Multi-project membership

### 1.1 Confirmation

**[F]** The current registry binds one agent to one project: `{name, project, session, role?}`
(`config/agents.json`, mirrored into `agents.project`). The current `Caller` carries no project at
all; Addendum 1 proposed `project: string | null`, which would have made multi-project membership
impossible without a second mechanism.

**[R] Yes, one agent may belong to several registered projects, and the model must support it from
the first migration.** A singular field is rejected as the membership model. The reason is immediate,
not theoretical: the office agents are registered against `Agents-Lobby`, and a Scrum Master who
cannot act in the project it is assigned to would be a role without a function.

**[R] Membership is many-to-many.** An agent has a set of projects; a project has many agents. The
human and the boss are global (`membership = null`, unrestricted).

### 1.2 Where membership lives

**[R] The registry is the source; the database is not.** Add an optional array to an agent entry:

```json
{ "name": "Sumit", "project": "Agents-Lobby", "projects": ["TaskFlow"], "session": "...", "role": "scrum-master" }
```

- `project` stays required and keeps its current jobs: dashboard grouping, chat project filter, mirror
  ordering. It is the agent's home project.
- `projects` is optional. Effective membership is `unique([project, ...projects])`.
- The server resolves membership per request from the registry, exactly as it already resolves the
  role per request (`app.ts:191`). No new table, no sync, no drift.

**[R] Why not a membership table now:** the registry is already the runtime truth for identity, role
and sessions; a mirrored table would need its own sync and would be stale between syncs. A table
becomes necessary only when per-project roles exist, because then membership carries data of its own.
The model leaves that seat open: `(principal, project_id, role?)`, added later, with today's rows
derived from the registry.

**[R] Why not one registry entry per project:** it would duplicate the session and the role, and
`roleOf` already takes the first entry by name; two entries with different roles would make capability
resolution non-deterministic. One entry, one session, many memberships.

### 1.3 Resolution and failure modes

| Case | Result |
|---|---|
| Agent with `project` only | membership = that project |
| Agent with `projects` | membership = home project plus the array, deduplicated |
| Agent with no resolvable registry entry | role null, membership empty: every task route refuses |
| Membership names a project that is not registered | that name grants nothing; it is dropped from the effective set |
| Every membership name is unregistered | effective set empty: deny all task routes |
| A registered project is removed | membership shrinks automatically on the next request |
| Duplicate membership across entries with the same name | **denied: no project access, warn once; `/api/agents` unchanged** (amended 2026-12-09; see final decision record 2.5) |
| Human, boss | unrestricted, no membership check |
| Case or whitespace differences | exact match after trim; no normalization, because registry names are unique |

**[R] Two independent gates, always in this order:** capability (`read`, `create`, ... from the role)
then membership (`project_forbidden`). An agent with the capability but no membership is refused; an
agent with membership but no capability is refused. Neither implies the other.

**[R] Denial semantics:** `403 project_forbidden` with `details.membership` listing the caller's
effective projects (not the target). For a caller with an empty set, `details.membership: []` makes
the failure self-explanatory. Never 404: ids are listable, and `PROTOCOL.md` needs a named refusal.

**[R] Counts:** `GET /api/tasks/counts` returns one key per project in the caller's effective set;
human and boss get every project. Shape unchanged, key set caller-dependent.

**[R] Wire:** `/api/agents` is unchanged in P0. Membership is authorization data, not display data.
If the dashboard later needs to show it, add a separate field or endpoint; do not change the bridge
shape for this.

### 1.4 Project-scoped RBAC stays deferred

**[R]** Roles remain global for now: one role per agent, one capability matrix. Membership answers
"in which projects may this agent act"; it does not answer "with which role per project". The
deferral is deliberate and cheap to reverse:

- today: `membership(agent) -> set<project>`, `capabilities(role)`;
- later: `membership(agent, project) -> {role}`, with the registry array replaced or augmented by a
  table, and capability resolution taking the project.

**Do not** build a per-project permission matrix now. The task spec already rejected "6 roles x 6
statuses"; 6 roles x N projects would be the same mistake with more rows.

### 1.5 Tests

| # | Test |
|---|---|
| M1 | one agent, two registered projects: read and write allowed in both |
| M2 | same agent refused in a third registered project, read and write |
| M3 | counts return exactly the two membership keys, no others |
| M4 | membership array lists an unregistered name: it grants nothing |
| M5 | agent with only unregistered membership: every task route 403 |
| M6 | project removed from the registry: access disappears on the next request |
| M7 | capability but no membership: 403; membership but no capability: 403 |
| M8 | human and boss: unrestricted |
| M9 | duplicate registry entries: membership denied, warning logged, other agents unaffected (amended 2026-12-09; see final decision record 2.5 and M13) |
| M10 | create, dependency, comment, move and delete each refuse cross-project (the T1-T15 set) |

**[A] Cost:** registry schema and semantic validation, membership resolution, the helper, twelve call
sites, counts, and ten tests. **0.75 to 1.25 days.** No database change.

---

## 2. Outbox delivery guarantees

### 2.1 The actual guarantee

**[R] At-least-once. Not exactly-once, and not a bounded number of duplicates.** The claim in
Addendum 1 ("at most one duplicate") is withdrawn: a crash at the wrong instant, a lease expiry, or a
retry can duplicate a delivery more than once, and no implementation that performs an external side
effect before committing its own state can promise otherwise.

**[R] Safety comes from the message, not from the count.** Every notification body is idempotent:
"delivery `<key>`; task `<id>` is assigned to you; read the board at `/board.md`; if you already acted
on this, ignore it." A duplicate costs one agent turn and one prompt; a loss costs the work. The
design chooses the cheaper failure.

### 2.2 Stable delivery identity

**[R]** `delivery_key = "event:<events.id>:<recipient>"`, where `<events.id>` is the id of the domain
event that justified the notification (`task.assigned`, `task.unblocked`, `task.approval_requested`,
`sprint.started`). Properties:

- It is derived from persisted state, so it survives crashes, restarts and retries unchanged.
- It is unique per event and recipient, so a subscriber duplicate or a reconciler replay collapses
  into one row (`INSERT ... ON CONFLICT(delivery_key) DO NOTHING`).
- It is stable across attempts: retries reuse the same key, never mint a new one.

**[R] This narrows the Addendum 1 trigger list.** A refused forward move is **not** notified: the
caller that got the 409 is the assignee and already knows. The useful signal is the later unblock,
when the blocker reaches its gate status and the dependent task becomes actionable.

### 2.3 Enqueue without loss

**[F]** `EventBus.transaction` commits the task row, the task events and the bus event together, then
fans out to subscribers after commit (`bus.ts:105-159`). A subscriber that crashes between commit and
enqueue would lose the notification if enqueue lived only in the subscriber.

**[R] Two-layer enqueue:**

1. The subscriber inserts a notification row on the trigger events, idempotent by `delivery_key`.
2. A **reconciler** runs at startup and every 30 s: it reads published events of the trigger types
   after a stored watermark, computes the recipient from current state, and inserts with the same
   idempotent key. The watermark advances only after the batch commits.

**Effect:** the commit of the domain fact is the durable point. If the process dies before the
subscriber runs, the reconciler finds the event by id and enqueues it. No coupling from the tasks
module to the outbox, and no loss window. The events table has no retention today, so the indicator
is safe; when retention arrives at P3, the watermark must be kept inside the retained window.

### 2.4 Delivery state machine

```mermaid
stateDiagram-v2
    [*] --> pending: enqueue (idempotent)
    pending --> sending: worker claims (lease 5 min)
    sending --> sent: prompt accepted
    sending --> pending: failure (attempts + 1, backoff)
    sending --> pending: lease expired (ambiguous, attempts + 1)
    pending --> dead: attempts >= 5
    dead --> pending: human requeue (same key)
    sent --> [*]
```

| Field | Meaning |
|---|---|
| `delivery_key` | PK; stable identity |
| `event_id`, `kind`, `recipient`, `project_id`, `task_id`, `sprint_id` | what and whom |
| `body` | the idempotent message text |
| `state` | `pending`, `sending`, `sent`, `dead` |
| `attempts`, `last_error` | retry accounting |
| `next_attempt_at` | backoff schedule |
| `claimed_at` | lease start; a `sending` row older than the lease is reclaimed as ambiguous |
| `created_at`, `sent_at` | timestamps |

**[R] Backoff:** 1 minute, 5 minutes, 15 minutes, 1 hour, 6 hours; attempts are capped at 5, then the
row becomes `dead`. No infinite retries, no tight loop.

### 2.5 Ambiguous acceptance, explicitly

**[R]** The prompt call is an external side effect. The order is: claim with a lease, call the prompt
port, then mark `sent` only on a confirmed acceptance. Consequences:

- Crash or timeout after the agent accepted but before `sent` is written: the lease expires, the row
  returns to `pending`, and the same delivery key is sent again. The agent may have already acted.
- Crash after `sent`: nothing is resent.
- The window is real and cannot be closed from this side. It is documented, tested, and tolerated
  because the body is idempotent.
- A `sending` row whose process never returns is reclaimed by the next worker pass, not by the same
  process; the single-instance lock guarantees one worker.

### 2.6 Dead letters

**[R]** A `dead` row is not deleted. It keeps the key, the attempts, the last error and the body.

- `GET /api/office/notifications?state=dead` (human) lists them; a count is shown in the Agents tab.
- `POST /api/office/notifications/:key/requeue` (human) resets to `pending`, attempts 0, same key.
- Dead rows are never auto-revived, because a permanent failure (missing session, removed agent,
  malformed key) would loop.
- A dead notification for an agent that no longer exists is closed with reason `no_recipient` at
  requeue time, not retried blindly.

### 2.7 Duplicate detection and safety

| Duplicate source | Detection | Effect |
|---|---|---|
| subscriber runs twice | `ON CONFLICT(delivery_key) DO NOTHING` | none |
| reconciler replays an event | same key | none |
| retry after failure | same key | second prompt, same body |
| lease expiry after ambiguous accept | same key | second prompt, same body |
| repeated crash in the window | same key | more prompts possible; bounded only by the attempt cap and human intervention |
| agent acts twice on one notification | agent re-reads the board; task state is authoritative | repeated read, no corrupt task state |

**[R]** The server cannot enforce agent-side idempotency; it can only make the message harmless. This
is stated in `PROTOCOL.md` when the bridge ships.

### 2.8 Tests

| # | Test |
|---|---|
| O1 | duplicate subscriber delivery inserts one row |
| O2 | reconciler enqueues an event whose subscriber never ran |
| O3 | crash before enqueue: row appears after restart |
| O4 | crash after accept before `sent`: row resent after the lease expires, same key |
| O5 | five failures: row becomes `dead`, not retried |
| O6 | human requeue: same key, attempts reset, delivered |
| O7 | retry backoff schedule is respected (fake clock) |
| O8 | stop switch: zero prompts, rows stay `pending` |
| O9 | notification for a removed agent becomes dead with `no_recipient` |
| O10 | 50 rapid events produce one row per triggering event and recipient, not per update |

**[A] Cost:** schema and worker, reconciler plus watermark, backoff and lease, dead-letter endpoint,
tests. **2 to 3 days**, replacing the 2-day estimate for the earlier, weaker design. P2.

---

## 3. Human approval override

### 3.1 What an override is

**[R]** An override is a human act that satisfies the approval requirement for one exact task
revision. It is not a status change, not an approval by the human's agent, and not a bypass of the
board's other rules.

**Who:** the human only (`kind = human`). The boss is an agent principal and may approve normally,
but cannot override.

**API:** `POST /api/tasks/:id/approvals` with
`{ decision: "override", reason, expected_revision, implementation_ref? }`.

- `reason`: required, trimmed, 1-2000 characters.
- `expected_revision`: required; must equal the task's current revision, else `409 revision_conflict`.
  This binds the override to what the human actually looked at and closes the time-of-check gap.
- `implementation_ref`: optional; recorded as declared by the human. If present and different from
  the task's ref, the override records that mismatch rather than hiding it.

### 3.2 Exactly what it bypasses

| Check | Overridable | Why |
|---|---|---|
| Approval missing entirely | **yes**, `bypass_kind: missing` | the human may authorize work without a review record |
| Latest approval is `rejected` | **yes**, `bypass_kind: rejected` | the human may disagree with the reviewer, and the rejection stays on record |
| Approval is stale (revision moved) | **yes**, `bypass_kind: stale` | the human accepts the current revision explicitly |
| Implementation ref mismatch | **yes**, `bypass_kind: ref_mismatch` | recorded, never silent |
| Self-approval rule | **yes** for the human | the human is the authority, not a peer reviewer |
| `move` capability | **no** | the override authorizes, it does not execute |
| `expected_status` | **no** | a stale move is still a conflict |
| Dependency gates | **no** | ordering is a different invariant; an override must not let work start before its blocker |
| Forward-only semantics | **no** | unchanged |
| Project membership | **no** (human is global anyway) | not applicable |
| Task existence, validation | **no** | unchanged |

**[R] One override, one use.** The move that consumes it writes which override was used. A revision
bump after the override makes it stale, exactly like an approval; the human must override again.

### 3.3 Distinguishing missing from rejected

**[R]** The server computes `bypass_kind` at override time from the task's approval history:

- `missing`: no approval row exists for the task.
- `rejected`: the latest approval is a rejection.
- `stale`: an approval exists but its revision is older than the current one.
- `ref_mismatch`: the approval's implementation ref differs from the task's current ref.
- `self_approval`: an approval exists but its actor is the assignee or creator.

The value is stored on the override row and in the audit event, so the record says exactly what the
human waved through. A rejection is never deleted or rewritten; a later override sits beside it.

### 3.4 Immutable audit

**[R]** Approval rows, including overrides, are append-only: no update, no delete except the task's
cascade delete. Each override produces:

- one `task_approvals` row with `decision = 'override'`, `bypass_kind`, actor, reason, revision,
  implementation ref, timestamp;
- one `task_events` row `kind = 'approval_override'` with the same facts in the body;
- one bus event `task.approval_override` for the dashboard;
- the consuming move adds `approval_override_used` with the override id, so the task detail shows
  which human authorization closed the task and why.

### 3.5 Tests

| # | Test |
|---|---|
| A1 | human overrides a missing approval, then moves to Done: allowed, audit complete |
| A2 | human overrides a rejection: rejection row remains, override row added, both visible |
| A3 | override with a stale `expected_revision`: 409, nothing written |
| A4 | revision changes after the override: move to Done refused `approval_stale` |
| A5 | override does not bypass an unsatisfied dependency gate |
| A6 | override does not bypass `expected_status` |
| A7 | boss or agent calling override: 403 `human_only` |
| A8 | override without a reason: 400 |
| A9 | override record is immutable: no route can edit or delete it |
| A10 | task detail shows the override, its reason and its bypass kind |

**[A] Cost:** one decision value, five computed kinds, the endpoint branch, three audit writes and ten
tests. **0.5 to 1 day**, inside the approval work.

---

## 4. SSE security posture

### 4.1 The assumption, stated

**[F]** The server binds `127.0.0.1` (`LOBBY_HOST`) and is designed for one human, one OS user and
local processes. `GET /api/events` has no credential check, opens at the live head, replays after
`Last-Event-ID`, and serves every event type (`api/routes/events.ts:41-141`). `GET /api/messages`,
`GET /api/agents` and `/ui` are open for the same historical reason: the pre-migration bridge
contract.

**[R] Accepted trust boundary:** loopback only, single OS user, local processes are trusted to the same
degree as the human. Reads are open **by design**, not by oversight, and that must be written in the
README and `PROTOCOL.md` rather than implied.

### 4.2 What it means for isolation

**[R] Unauthenticated SSE is not project-isolated.** The REST membership checks in P0 do not apply to
the stream:

- `task.created` and `task.deleted` carry the project name;
- `task.moved` carries a task id and both statuses;
- `task.commented` carries the task id and actor;
- `message.created` is re-resolved from the messages table by id, so the body is on the stream.

Any local process, regardless of membership, can observe all of it. Therefore "multi-project isolation"
is true for REST writes and reads, and false for the event stream. The docs must say exactly that.

**[R] Why not authenticate now:** adding credentials to SSE means the browser must send a header it
cannot send natively (EventSource has no header support), so it implies a cookie or a token in the
query string, plus replay filtering by membership, plus a new failure mode for the dashboard. That is
a real feature, not a hardening one-liner, and it buys nothing while the only client is the local
dashboard and the only observers are local processes.

### 4.3 Conditions that force stream authentication

**[R]** Any one of these makes the open stream unacceptable and requires token-authenticated,
membership-filtered SSE (including replay filtering, so `Last-Event-ID` cannot be used to walk another
project's history):

1. `LOBBY_HOST` becomes anything other than `127.0.0.1` or `::1`, including `0.0.0.0`.
2. A reverse proxy, tunnel, port-forward or container port mapping exposes the lobby.
3. A second OS user, service account or machine gains filesystem or network access.
4. A local process at a different trust level consumes the stream (third-party software, an agent
   runtime outside the office, a plugin).
5. A second human, a second team, or any client that must not see every project.
6. Event payloads ever carry secrets, tokens, credentials or personal data.
7. A compliance or audit requirement names the event stream.

**[DECISION] D-O:** keep the stream open on loopback, document the assumption and the triggers above,
and add authenticated, membership-filtered SSE as a named future work item triggered by any of the
seven conditions. This is a recorded risk acceptance, not an unnoticed gap.

**Mitigation available today without authenticating the stream:** never bind beyond loopback; keep the
event payloads free of secrets (they are today); keep the dashboard's own reads behind the human
session; and treat any change to `LOBBY_HOST` as a security change that requires this section to be
re-read.

---

## 5. Revised decision rows

Only the rows that changed; the rest of the table in Addendum 1 stands.

| ID | Decision | Revised recommendation | Priority | Cost | Note |
|---|---|---|---|---|---|
| D-D | Approval and override | approval required for every transition into `Done`; human override is revision-bound, reason-required, append-only, and bypasses approval only | P1 | 2-3.5 d | five bypass kinds recorded; no dependency bypass |
| D-E | Membership | many-to-many; registry-derived; capability and membership are two independent gates; project-scoped RBAC deferred | P0 | 0.75-1.25 d | singular `Caller.project` rejected |
| D-H | Notification delivery | at-least-once with stable keys, reconciler, lease, cap 5, dead letters, manual requeue; no duplicate-count promise | P2 | 2-3 d | replaces the earlier 2-day design |
| D-L | Docs | add the membership model, override rules, outbox guarantee, SSE trust boundary and auth triggers | P0/P1/P2 | 0.5 d | `PROTOCOL.md`, `BOARD.md`, README |
| D-N | Membership source | optional `projects: string[]` in `agents.json`; `project` stays the home project | P0 | included in D-E | no DB table until project RBAC |
| D-O | SSE posture | open on loopback, documented, with seven authentication triggers | P0 (doc), later (code) | 0.1 d, inside D-L | risk acceptance |

---

## 6. Affected acceptance criteria

### Gate 1 additions and changes

Replace the single-membership criterion with:

1. **Membership:** an agent with two memberships reads and writes in both projects and is refused in
   a third on every by-id path; counts return exactly the two keys; an unregistered membership grants
   nothing; removing a project from the registry revokes access on the next request; an agent with no
   valid membership is refused everywhere; human and boss are unrestricted. Tests M1-M10.
2. **Approval:** no transition into `Done` without a current approval, including `To do -> Done`; a
   rejected approval blocks until re-approved or overridden; a revision bump invalidates it; the
   self-approval rule holds for agents.
3. **Override:** only the human; `expected_revision` required and enforced; reason required; the five
   bypass kinds recorded; the rejection row preserved; dependencies and `expected_status` never
   bypassed; the audit event and the consuming move are visible in the detail; the override row is
   immutable. Tests A1-A10.
4. **SSE:** the README and `PROTOCOL.md` state the loopback trust boundary, that the stream is not
   project-isolated, and the seven authentication triggers. A test asserts nothing in the event
   payloads contains a token (a simple scan of the schemas).

### Gate 2 changes

Replace the delivery criteria with:

1. **Guarantee:** documented as at-least-once; no code or doc claims exactly-once or a maximum number
   of duplicates.
2. **Stable identity:** a retry, a lease reclaim and a reconciler replay all reuse the same
   `delivery_key`; a duplicate subscriber delivery inserts one row (O1).
3. **No loss:** an event whose subscriber never ran is enqueued by the reconciler after restart (O2,
   O3).
4. **Ambiguous acceptance:** a crash after accept before `sent` results in a resend with the same key
   after the lease expires; this is tested and accepted (O4).
5. **Retry and dead letters:** five attempts with the documented backoff, then `dead`; dead rows are
   listed, never auto-revived, and human-requeueable with the same key (O5, O6, O9).
6. **Duplicate safety:** the body is idempotent and tells the agent to read the board; `PROTOCOL.md`
   says a repeated notification may arrive and must be ignored if already acted on.
7. **Stop switch and restart:** unchanged from Addendum 1, still required.

---

## 7. Changed dependencies

```mermaid
flowchart LR
  REG["agents.json projects[]"] --> MEMB["membership resolver"]
  MEMB --> P0["P0 gate"]
  PIDA["tasks.project_id"] --> P0
  EV["events watermark"] --> RECON["reconciler"]
  RECON --> OUT["outbox"]
  OUT --> NOTIFY["delivery worker"]
  NOTIFY --> GATE2["Gate 2"]
  MEMB --> TARGET["membership-aware targeting"]
  TARGET --> NOTIFY
  APPROVE["approval + revision"] --> OVERRIDE["human override"]
  OVERRIDE --> GATE1["Gate 1"]
  APPROVE --> GATE1
  SSE["SSE trust boundary doc"] --> GATE1
  BURN["burndown"] --> GATE3
  PRES["presence"] --> GATE3
```

Changes from Addendum 1:

- Membership resolution now depends on the registry schema (`projects[]`), not on a DB table.
- The outbox depends on an **events watermark and reconciler**, not only on the subscriber.
- The human override depends on the approval/revision model and adds an immutable record; it does not
  depend on the outbox.
- SSE documentation is a Gate 1 documentation criterion; authenticated SSE is not in any gate.
- Presence remains independent of delivery and gates only Gate 3.

---

## 8. Revised estimates

| Block | Addendum 1 | Addendum 2 | Delta |
|---|---|---|---|
| P0 membership | 0.5-1 | 0.75-1.25 | +0.25 |
| P1 approval + override | 1.5-2.5 | 2-3.5 | +0.5-1 |
| P2 outbox | 2 | 2-3 | +0-1 |
| **P0 total** | 4.5-6 | **4.75-6.25** | +0.25 |
| **P1 total** | 14.5-17.5 | **15-18.5** | +0.5-1 |
| **P2 total** | 4-5 | **4-6** | +0-1 |
| **Gate 1 (P0+P1)** | 19-23.5 | **19.75-24.75** | +0.75-1.25 |
| **Gate 2 (P0+P1+P2)** | 23-28.5 | **23.75-30.75** | +0.75-2.25 |

SSE documentation is inside D-L and adds no separate line. These remain focused-working-day ranges,
not commitments. The uncertainty is concentrated in the backlog UI and in the outbox crash tests, not
in the schema work.

---

## 9. Confirmed unchanged

- Project id migration in P0, wire-compatible, `project` stays a name in task payloads.
- Cross-project authorization in P0, covering reads, writes, comments, dependencies, events and
  deletes, with an explicit test per path.
- Approval required for every transition into `Done`; the override is the only bypass and it is
  human-only and audited.
- Planning (Gate 1) and agent-operated (Gate 2) remain separate; Gate 2 requires delivery, not
  presence.
- Presence is deferred to Gate 3.
- No scheduler.
- No `backlogs` entity, no `tasks.sprint_id`, no ceremony screens, no per-project permission matrix.

## 10. Remaining questions for the human

1. **[DECISION]** Should the boss principal be allowed to use the human override, or only approve
   normally? This addendum keeps override human-only.
2. **[DECISION]** When a registry entry lists a project that is not registered, should the server log
   a warning at startup, or only fail closed silently? The addendum assumes a warning once per startup.
3. **[DECISION]** Dead-letter visibility: count in the Agents tab only, or a dedicated settings
   section with requeue controls? The addendum assumes the Agents tab plus the human endpoint.
