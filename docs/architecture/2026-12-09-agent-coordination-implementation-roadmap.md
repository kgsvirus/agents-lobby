# Agent Coordination Implementation Roadmap

Date: 2026-12-09

Status: **Proposed sequence. P0.0 PASS; P0 implementation not authorized. No implementation step has
started.** Design only; no code, schema, migration, agent instruction, runtime or data change was
made.

Companion documents:

- `2026-12-09-agent-coordination-manager-architecture.md` - the target design.
- `2026-12-09-universal-agent-coordination-rules.md` - the operating contract.

This roadmap exists so the two documents are not read as unrelated proposals: the architecture is
built in the order below, and each phase names which rule it makes observable or enforceable.

## 1. Does the requested order hold?

The request orders the work as P0 message reliability, P1 coordination, P2 dynamic team management,
P3 operational visibility. The order is sound, with three corrections.

1. **P0 must not become a second outbox.** The final decision record already plans a Phase 2 outbox
   with a stable key, snapshot status/assignee, states including `superseded`, a reconciler and a
   worker (Phase 2, steps 2.1-2.7). The manager's delivery record is that outbox, extended with
   observation fields. Building `coordination_deliveries` as an independent retry system would create
   two workers and two state machines. P0 therefore has two valid shapes:
   - **P0a (recommended, ships before Phase 1):** an observation layer on the existing send path - one
     new table, one new event, one consumer, one sweeper. It records and exposes; it does not retry
     beyond today's one reconciliation attempt.
   - **P0b (if Phase 1/2 ships first):** the Phase 2 outbox absorbs the delivery table and the manager
     only reads it. The schema and states here are designed to be that outbox's extension, not a rival.
2. **P2 cannot enforce separation of duties before Phase 1.** The `revision`, `implementation_ref` and
   `task_approvals` rows and the deadline move gate arrive in Phase 1 (`0011`, unauthorized). Before
   that, the resolver can recommend and record eligibility; it cannot enforce an approval constraint.
   P2 is therefore split: P2a (resolver, eligibility, onboarding) can ship earlier; P2b (enforced
   separation) waits for Phase 1.
3. **P3 needs P0/P1 data, but one read-only view should ship with P0.** Lifecycle records with no way
   to read them are not observability. P0 ends with a read API; a minimal activity/delivery view can
   follow immediately. The full dashboard, metrics and retention still belong in P3. Do not build a
   dashboard on unproven data; do not leave the data invisible either.

No change is proposed to the priority order itself. The dependency corrections are sequencing inside
the phases, not a reordering.

## 2. Dependency graph

```
P0.0 observation probe
  -> P0.1 schema+repo
  -> P0.2 send-path event
  -> P0.3 inbox/activity observation
  -> P0.4 expiry sweeper
  -> P0.5 read API + events
  -> P0.6 tests + dark rollout

P0.3 -> P1.2 ack records
P1.2 -> P1.3 ack overdue
P1.2b rounds -> P1.3/P1.4
P0.5 -> P1.4 stale claim (board-only)
P1.4 -> P1.5 handoff helper
P1.3/P1.4 -> P1.6 escalation API

P1.2b rounds -> P2.1 resolver context
P2a.1 resolver -> P2a.2 eligibility API
P2a.1 -> P2a.3 onboarding/removal checklist + GET /rules.md
P2a.2 + Phase 1 (0011/0012) -> P2b.1 enforced separation

P0.5 + P1.6 -> P3.1 feed
P0.4 + P1.3 -> P3.2 delivery/ack dashboard
P3.0 activity -> P3.2 activity view
P0/P1 -> P3.3 metrics
P3.1/3.2 -> P3.4 retention and pruning
```

## 3. Phase 0 - message reliability (P0)

**Goal:** make the queue and delivery path visible, per recipient, without changing what a send
means. No new authority, no new message type, no retry storm.

### P0.0 Observation probe (gate) - PASS

- Executed `2026-12-09T15:37:33Z` under the one-prompt authorization. Target: Sumit,
  `ses_dad66f6fdffe2cfLw0LXHpuQ4F`. Lobby row 984. OpenCode user row
  `msg_25b73eab2001L9jxm7U3X3eta3`. Observed 280 bytes, SHA-256
  `342e3f972fc5a3153435c7f02a8b74b9f1a8627047cc80894796927fc6bd12c3`, exact; no duplicate or
  ambiguous candidate; no retry, extra recipient, task, file or board action.
- Result: **PASS - session-row exact; live event body unverified (D4)**. The raw
  `session.inbox.enqueued` body was not independently captured; the session row was the evidence. The
  P0.3 event-body gate stays closed until a live event body is captured or an equivalent test verifies
  the actual payload. Save-before-prompt, claim/lease and crash recovery were not tested. The full
  matrix (identical bodies, concurrency, retries, FIFO, restart) remains P0.3 regression tests.
- See `2026-12-09-agent-coordination-p0-preflight.md`, section 8.

### P0.1 Schema and repository

- One additive migration: `coordination_deliveries`, `coordination_delivery_attempts`,
  `coordination_delivery_resolutions`, `coordination_rounds`, `coordination_escalations`, and the
  `system` role seat (a data INSERT in 0010, not the empty-only app seed). The later phases use the
  tables; creating them empty in P0 keeps the migration inventory in one place. `agent_activity` is
  **not** here; G1 defers it to P3 (`0013`).
- `coordination_deliveries` carries `claimed_at`, `claimed_by`, `lease_expires_at`, `last_attempt_at`,
  `attempt_generation`, `dead_cause` and `transport_state` including `sending`, `outcome_unknown` and
  `dead` (no `dead` flag). `coordination_rounds.task_id` is NOT NULL.
  `coordination_delivery_attempts` preserves every claim across generations;
  `coordination_delivery_resolutions` records every successful resolve and requeue with actor,
  authorization, evidence, reason and previous/resulting state.
- Repository with the transitions and the unique `delivery_key`. The key is per prompted session:
  `messages.id:session`, `messages.id:archive`, or `notice:<uuid>`. Claim, result and lease updates
  include `attempt_generation`, so an old worker cannot overwrite a requeued row.
- Migration parity test on a copy; rollback by restore; test against an existing `role_permissions`
  table.
- Done when: a copy of `.data/dev.db` migrates cleanly, counts are unchanged, and the unique key holds
  under a concurrent insert.

### P0.2 Write side on the send path

- Save the message row before prompting for both paths. The peer path already does; the authority
  path changes, so a fully failed authority send is archived and visible; its failed delivery
  projects `2` once terminal (`0` while the delivery is still pending).
- Authority sends persist a supplied client `messageId` with sender-scoped uniqueness (D3). First
  submission archives and delivers; a duplicate returns the existing message and delivery states;
  conflicting content is `409 idempotency_conflict`; a concurrent duplicate loses the unique race; a
  retry after partial delivery returns the existing message. Without a client id, a retry is a new
  message. Peer idempotency is preserved.
- Create the delivery row through the optional `DeliveryRecorder` port
  (`{ messageId, recipient, session, channel, project, kind, taskId }`) immediately after the message
  commit and before the prompt, best-effort. It is not in the message transaction: if the insert
  fails, the send still proceeds, the error is logged, and per-delivery reconciliation fills the gap.
- The prompt result updates the delivery and emits `message.delivery`; the prompt itself is outside
  any transaction. The delivery claim/lease is acquired before the prompt.
- The chat `#sendPeer` duplicate path keeps its response shape but decides `sent`/`skipped` from the
  per-recipient delivery rows, not `existing.deliveryState === 1`; the code change and its mixed
  fan-out retry test are part of P0.
- One retry owner: the coordination worker. The chat's startup `reconcileDeliveries` is folded into
  the worker's per-delivery reconcile, which finds missing delivery rows regardless of
  `messages.delivery_state` and never re-prompts an accepted recipient.
- If the consumer throws, the send still succeeds; the error is logged.
- Done when: a delivery insert failure does not fail the send and reconcile fills it; a crash between
  the message row and the prompt leaves a `created` or reconcilable delivery; an authority failure is
  visible; duplicate/conflict authority sends return the correct result; a fan-out to three
  recipients creates three rows; the existing chat tests are updated for the authority order and
  idempotency.

### P0.3 Observation

- Gate: P0.0 session-row exact **and** a live `session.inbox.enqueued` event body captured or an
  equivalent test that verifies the actual event payload. Until then, the event-body matcher is not
  claimed and the gate stays closed.
- Consume `inbox` for every session (hash match) and `activity` turn boundaries for the delivery
  processing estimate; do not create `agent_activity` (P3).
- Match pending `accepted` or `expired` deliveries; a single pending match is `matched`; more than one
  is `ambiguous` and advances no delivery; an unknown body is ignored.
- A late observation never moves the transport state backwards.
- Done when: the live event body is recorded; a scripted send observes accepted -> inbox -> estimated
  start -> estimated end; a duplicate body is `ambiguous`; an unknown body is ignored.

### P0.4 Worker, claim/lease, reconciliation and dead letters

- The worker claims `created` deliveries atomically (`sending`, `claimed_at`, `claimed_by`,
  `lease_expires_at`, `last_attempt_at`, generation); one worker prompts a row. A worker that updates
  zero rows lost the race and skips silently; the API `409 claim_active` is a separate outcome.
- A lease expiry moves `sending -> outcome_unknown`, never `created`. `outcome_unknown` is resolved
  only by the audited resolution matrix: exact inbox evidence -> `inbox` (observed); session-row
  evidence -> `accepted` (estimated); a persisted definitive refusal -> `failed`, with the one
  automatic retry when `attempts < 2`, otherwise `dead` with `dead_cause = attempt_cap`; no evidence
  -> stays unknown, or a human marks `dead` with `dead_cause = human_no_evidence` and a reason; an
  invalid resolution/evidence pair is `400 validation_error`. A lease expiry alone is never failure
  or dead.
- An unresolved `outcome_unknown` projects `0`, is labelled unknown (not waiting) and raises a
  `needs_attention` signal after `UNKNOWN_AGING_MS`; it is never auto-retried.
- One automatic retry from `failed` only when the prompt was definitively refused and `attempts < 2`;
  then `dead` (a state, not a flag). A human requeue is not blocked by the cap: it starts a new
  `attempt_generation`, clears the claim/lease and `dead_cause`, resets the generation attempt count,
  preserves the
  attempt history and fences stale workers.
- Reconciliation is per delivery: find messages with missing recipient rows regardless of
  `messages.delivery_state`; create 1 -> accepted, 2 -> dead, 3 -> outcome_unknown,
  0 -> outcome_unknown; never re-prompt accepted/inbox; derive `messages.delivery_state` from the
  recipient outcomes with the 0/1/2/3 projection (`expired` counts as success; `1` is sticky).
- Requeue conflicts with an active claim (`409 claim_active`); the single-instance lock is an
  operational safeguard, not a tested P0 precondition.
- Done when: two workers prompt once; a lease expiry becomes `outcome_unknown`; a missing row with a
  successful prompt becomes `accepted` without a second prompt; an accepted delivery that later
  expires never demotes a `1`; a dead row is visible; no infinite retries.

### P0.5 Read API and events

- `GET /api/coordination/deliveries`, `GET /deliveries/:id`, `POST /deliveries/:id/requeue`
  (human only), `POST /deliveries/:id/resolve` (human only), `GET /feed` (minimal).
- `coordination.delivery_changed`, `coordination.delivery_resolved` and
  `coordination.delivery_requeued` events; SSE frame; dashboard refetch.
- Scoping: human/boss global; an agent sees its own sends and receipts.
- Done when: scoping is tested; a requeue re-checks the registry, role, allowlist and membership and
  refuses a recipient that is no longer reachable; a live `sending` returns `409 claim_active`;
  `accepted`/`inbox` are not requeueable; a non-human gets `403 human_only`; `resolve` follows the
  allowed matrix, rejects a missing reason or an invalid evidence pair with `400 validation_error`,
  records an audited resolution row on success and leaves state/audit unchanged on refusal; a requeue
  increments the generation and clears the claim/lease.

### P0.6 Tests and dark rollout

- Unit, repository, route, recovery, concurrency, reconciliation, authority-idempotency, resolution,
  route-guard, batch, baseline and regression tests (architecture, section 18; the full 60-test gate
  is in the P0 implementation preflight, section 10.1, including the P0.1 repository evidence as
  numbered gate items).
- The incident replay is acceptance test 47 (N deliveries behind one long turn), not only a rollout
  step; the baseline measurement is acceptance test 48.
- Baseline: record `accepted_at` and `inbox_at`; when an observation was lost, the wait is `unknown`,
  not zero. Compare p50, p95 and max with the audit's 45 of 51 over 5 s and 525 s maximum.
- Ship with recording only: no notices, no automatic assignment.
- Done when: the 60-test gate is green; the live path shows per-recipient states and unknown aging;
  no send behaviour changes except the authority save-before-prompt, D3 authority idempotency and the
  peer retry source; the D46 suite is re-run (the count is not current verification); the projection
  is 0/1/2/3 with `1` sticky; the P0.0 event-body gate is still closed unless the live payload was
  captured.

**P0 acceptance:** for any send, an operator can answer "which recipient, accepted when, inbox when
(session-row exact; live event body pending), did a turn start, did it end, was it acked, is it
`sending`/`outcome_unknown`/`dead`, and why was an uncertain row resolved" with per-axis confidence
and an audited resolution history; the answer survives a restart; no extra message is sent by the
manager; the claim/lease, reconciliation, projection and recovery tests pass.

## 4. Phase 1 - coordination (P1)

**Goal:** make acknowledgements, activity, ownership and escalation usable.

### P1.1 Scope note: no activity in P1

- G1 keeps D-K unchanged: the activity projection is P3, not P1. P1 has no `agent_activity` table and
  no presence view.
- Stale work is detected from task events only (P1.4); availability is `unknown` everywhere.
- Done when: the P1 acceptance is met without an activity signal.

### P1.2 Acknowledgement records

- Parse `ACK` / `REJECT` lines from inbound agent messages; match to the delivery by task, round and
  version.
- Deliveries of kind assignment/freeze/handoff/blocker carry `ack_state = pending` and a due signal.
- One verdict per reviewer is recorded once; a duplicate copy is ignored, not counted.
- Done when: a freeze ack with the same version marks `acked`; a different version is a reject; an
  ack for an unknown round is recorded as unmatched, not silently attached.

### P1.2b Review-record parser and rounds

- Parse `FREEZE`, `REVIEW`, `CLOSE` and `ROUND n INVALIDATED` task comments into `coordination_rounds`.
- Fill owner, writer, reviewers, artifact path and frozen version from the FREEZE line; never from the
  live assignee. A reassignment after the freeze does not change the round's owner.
- Compare the declared versions: a verdict or close naming a different version than the freeze is
  flagged; the close is refused by the manager. The app cannot read the file; byte identity remains the
  closer's manual re-hash.
- `GET /rounds`; `coordination.round_changed`.
- Done when: a freeze opens a round; a verdict on a different version is flagged; a close on a different
  version is refused; a reassignment after the freeze keeps the freeze owner; an absent freeze leaves
  the round `context_incomplete`.

### P1.3 Overdue acks and escalation

- Sweeper flags overdue acks after the signal window; the rules' one-turn/one-resend direction stays
  authoritative.
- One escalation per subject per tier; the human tier (3) stops the loop.
- Done when: a pending ack escalates once; a second sweep does not duplicate; a resolved ack closes
  the escalation.

### P1.4 Stale claims (board-only)

- Detect a task `On-going` with no task event for T. Do not read agent activity; it does not exist in
  P1.
- Flag only; notify the owner once, then the coordinator.
- Done when: a simulated abandoned claim is flagged; a live but quiet claim is not auto-released;
  reassignment is a recorded coordinator action.

### P1.5 Handoff helper

- Validate the frozen version, write the `HANDOFF` comment as the `system` actor, and record the
  pending ack. The assignee change is performed by a coordinator or the human; the system cannot
  assign.
- Done when: a handoff to an ineligible agent is refused with reasons; the sender remains the owner
  until the ack; a version mismatch voids the handoff; a `system` assign is refused with
  `missing_capability`.

### P1.6 Escalation API and activity read

- `GET /escalations`, `GET /acks?pending=1`, `GET /activity`, `GET /rounds`.
- Done when: scoping is tested, the pending list matches the delivery rows, and the rounds list matches
  the parsed comments.

**P1 acceptance:** a coordinator can see the open acks, the stale tasks from board history, and the
open escalations; every item names its evidence and confidence. There is no "who is working" view in
P1; that is P3.

## 5. Phase 2 - dynamic team management (P2)

### P2a - resolver and onboarding (can ship before Phase 1)

- `resolver` over the registry, matrix, membership and delivery state; activity is `unknown` until P3
  and never excludes a candidate by itself.
- `GET /eligibility?responsibility=&task=&round=` with per-agent reasons; it reads the round context
  and answers `409 context_incomplete` when the freeze record is absent.
- Registry data decision: optional `limits` (can write paths, can hash) and `domains` (qa,
  architecture, operations), human-declared. Without them, writer/closer/QA eligibility is `unknown`,
  fails closed, and an explicit override is recorded with the reason.
- `GET /rules.md`: serve the universal rules like `GET /board.md`.
- Onboarding/removal checklist as an operational procedure (not code) plus a test that a new registry
  row needs no code change.
- Done when (name-free): capability, membership and separation constraints resolve correctly; a
  role-less agent is eligible for nothing; a writer, closer or QA seat with unknown execution data is
  `certified = false` and requires a recorded override.
- P2a.4 (after G3): the preflight cases resolve without names - the agent that cannot write outside
  one directory is not a writer, and the agent that cannot address the coordinator is not a reviewer.

### P2b - enforcement and dispatch (needs Phase 1 and a human notice decision)

- Separation-of-duties constraints enforced against `task_approvals` and `revision` (Phase 1).
- Dispatcher with `Board:` notices (if approved), board-comment fallback and coordinator relay; no
  authority text; dedupe and batching. Only after the `board` sender parser and the `Board:` reserved
  prefix ship; a notice is never archived as human.
- The `system` actor (`read`, `comment`) writes the board comment; it cannot assign. A handoff assign
  is a coordinator or human action.
- Every notice resolves the recipient's membership; a non-member is recorded `undeliverable`.
- Done when: a blocked pair receives a notice or a relay (never both); a notice is never archived as
  human; a peer `Board:` body is refused; a non-member recipient is not notified; an agent cannot
  smuggle `Human:` into a notice; the resolver refuses to close a one-reviewer round; Phase 1 approval
  tests still pass.

**P2 acceptance:** adding an agent to the registry changes who is eligible without a protocol or code
rewrite; removing one stops dispatch and forces a handoff; separation of duties is enforced where the
application has the data, and explicitly labelled where it does not.

## 6. Phase 3 - operational visibility (P3)

- P3.0 Activity projection: `agent_activity` table (migration `0013`), event projection, startup
  `unknown`, `last_event_at` refresh; the presence view follows.
- P3.1 Coordination feed: deliveries, acks, escalations, task facts, filterable, with confidence.
- P3.2 Delivery and acknowledgement dashboard: queues, stalled, dead, ack age; activity states.
- P3.3 Metrics: delivery wait p50/p95/max, ack latency, stale claims, escalations, resolved/unresolved.
- P3.4 Retention: 90-day terminal deliveries, open rows never pruned, escalation history retained.
- P3.5 Scale check: 20 simulated sessions, 100 deliveries, two projects; registry cache by mtime if
  the measured event rate demands it.
- Done when: the human can understand the office without reading every conversation, and the audit
  baseline can be compared directly.

## 7. Cross-cutting work (every phase)

| Area | Requirement |
|---|---|
| Tests | Unit, repository, route, recovery and regression; the existing suite (76 files / 603 tests per D46) stays green; no live OpenCode in tests |
| Migrations | Additive only; copy before apply; parity test; restore is rollback; number after the highest applied |
| Security | Loopback boundary unchanged; no message body in coordination tables; templates only; reserved-prefix check |
| Docs | `BOARD.md` gains the coordination reads only if agents need them; `PROTOCOL.md` points to the rules; `GET /rules.md` serves them |
| Agent instructions | The `Board:` prefix, if approved, is a template change; it is not made in this design |
| Observability | Every new state change emits one event; the feed refetches; no polling loops |
| Feature safety | Coordination failures never fail a send; the manager degrades to today's behaviour |

## 8. Estimates

Order-of-magnitude, focused days, not calendar and not a commitment:

| Phase | Estimate | Notes |
|---|---|---|
| P0 (observation layer) | 8-11 | One migration, claim/lease, send-path event, authority idempotency, consumer, per-delivery reconcile, read API |
| P1 (coordination) | 8-12 | Acks, review-record parser/rounds, board-only stale claims, handoff helper, escalation; no activity |
| P2a (resolver/onboarding) | 4-6 | Data decisions may add time; availability is unknown until P3 |
| P2b (enforcement/dispatch) | 6-8 | Depends on Phase 1; includes the `board` parser and system seat |
| P3 (visibility) | 7-10 | Activity projection, feed, dashboard, metrics, retention |
| Total | 33-47 | Plus Phase 1 if approval enforcement is required |

These ranges assume the existing test harness, the existing bus and the existing task module. They do
not include Phase 1 work.

## 9. Decision gates

No phase starts without the gate below.

| Gate | Decision | Blocks |
|---|---|---|
| G0 | P0.0 executed PASS (session-row exact; event body unverified); D1-D7 corrections applied; fourth independent review pending; approve the authority save-before-prompt criteria and the P0 implementation preflight; P0 implementation authorization is separate | P0 |
| G1 | Resolved: D-K stands; activity is P3, not P1 | P3 |
| G2 | Resolved: `system` actor read/comment only; `Board:` notices not enabled; parser/provenance are future prerequisites | P2b |
| G3 | Resolved: defer to P2; unknown execution data fails closed; no permissions invented | P2a.4 |
| G4 | Recommended: coordination `0010`; Phase 1 `0011`/`0012`; P3 `0013`; Phase 1 plan amended at authorization | Migration numbering |
| G5 | Re-baselining plan prepared (final decisions, section 7); execution separate | Any validation claim |

## 10. Deliberately not built

- No second task system, no `task_claims` table, no claim endpoint, no lock timeout.
- No file locks; Git, hashes and worktrees remain the artifact mechanism.
- No scheduler, cron or reminders; sweepers only (`D-M`).
- No presence in P0-P2; the derived activity projection is P3 (`D-K` unchanged).
- No automatic assignment; the resolver recommends, a coordinator decides.
- No automatic stale-claim release; flag and escalate.
- No full-text queue inspection of OpenCode; only the normalized events.
- No microservice; the module runs in the monolith.
- No down migrations.

## 11. Risks to the sequence

1. **P0 becomes a rival outbox.** Enforce the `TaskPort` and the Phase 2 alignment in review; one
   state machine.
2. **Observation loss makes P0 look broken.** The UI must distinguish `accepted` from `failed`; a
   restart is not a failure.
3. **P1 activity is read as presence.** Label it derived and estimated; never say "idle" where the
   truth is "unknown".
4. **P2 waits on Phase 1.** Do not fake approval enforcement before `task_approvals`; ship the
   resolver recommendation and say so.
5. **P2b notices change the trust model.** Treat the `Board:` decision as a gate, not an
   implementation detail.
6. **P3 measures the wrong thing.** Wait p95 is a queue signal, not a protocol score; do not use it to
   declare the rules validated.
7. **The root cause remains.** The boss's turn length caused the backlog. The roadmap can lower
   avoidable traffic; it cannot shorten a turn. Report both numbers.

## 12. Recommended next action

1. The human reviews the architecture and the rules, then decides G0-G4.
2. If G0 is approved, authorize P0 only, starting at P0.1, with the existing backup and migration
   procedure.
3. Before any validation claim, re-base the exercise on the universal rules; the current validation
   plan targets the superseded protocol and must not be run as written.
4. Record every approval in the decision log. No implementation starts from this roadmap alone.
5. The protocol's recorded baseline hash (`bdbfe43...`) is stale after the supersession notice; when
   the validation plan is re-based, re-record the hash and do not treat the old baseline as current.
