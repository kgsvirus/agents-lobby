# Agent Coordination - Final Decisions and Gate Record

Date: 2026-12-09

Status: **Design boundary recorded. P0.0 PASS. Implementation not authorized.** This document closes
the architecture gates and records what remains for the human. It changes no code, schema, migration,
agent instruction, runtime or data.

Sources: the architecture, the universal rules and the roadmap signed off on 2026-12-09; the incident
audit; the protocol (retained as evidence); the live source tree read on 2026-12-09.

## 1. Sign-off and hash binding

Both reviewers approved the design on 2026-12-09:

| Reviewer | Verdict | Bound to |
|---|---|---|
| Nia (QA) | APPROVED (design, draft only) | manager `96b563e9...`, rules `de4a1c60...`, roadmap `af7ad959...`, protocol `78efff4e...` |
| Jap (architect) | APPROVED for design sign-off | the same bytes, after three narrow fixes |

After the approvals, one editorial change named the optional `DeliveryRecorder` port. The gate record
then added G1 (activity P3), G2 (system read/comment; no notices), G4 (migration order) and the P0.0
ambiguity rule. Jap confirmed those bytes (architecture `df376292...`, roadmap `9ac644f8...`) and the
D-K status line.

After that confirmation, P0.0 executed and the delivery-key semantics were clarified, then the P0
review corrections (D1-D4) were applied: conditional claims and leases, the `sending`/
`outcome_unknown`/`dead` states, per-delivery reconciliation, per-prompted-session identity, authority
client-id persistence, and the qualified P0.0 evidence.

Both reviewers then rejected the first corrected bytes in the second independent review
(2026-12-09T16:07-16:10Z). Their consolidated blockers were the mixed-terminal projection, the
undefined `outcome_unknown` resolution, and the missing proof in the test gate. The human decided D5
(projection values 0/1/2/3 with `1` sticky), D6 (an audited resolution with evidence branches) and D7
(attempt generations for human requeue); those corrections are applied here.

The third independent review rejected the proof but accepted D5, D6, D7 and the cross-document and
overall architecture: the remaining blockers were the acceptance gate, the resolve API validity
matrix and the coverage mapping. The human authorized the fourth-review corrections: the 60-test gate,
the allowed resolution matrix, dead-cause separation, unknown aging, stale-attempt recording, the
failed-retry generation fence and the corrected coverage table. D5-D7 semantics are preserved. A
fourth independent review is authorized against the new hashes; both reviewers must independently
ACCEPT before the design-review gate closes. Current hashes:

| Document | SHA-256 |
|---|---|
| `2026-12-09-agent-coordination-manager-architecture.md` | `932e73ce020b98d2ba630e7c4f057593120687e9c992bc615321cbad39122c8f` |
| `2026-12-09-universal-agent-coordination-rules.md` | `50a688a349abfc396761a3bc1b9c4e52ec1380035f719a6f6e88cbe90241610b` |
| `2026-12-09-agent-coordination-implementation-roadmap.md` | `b00f5e77603bafba9a3afcaa9641237e1a7686dd37345a9563beee3c8d1c914d` |
| `2026-12-09-agent-coordination-protocol.md` | `78efff4eb5e4a7d9fec72f46fd337e9816677e30fca9ee847017061c37e5a543` (unchanged) |
| `2026-12-09-agent-coordination-p0-preflight.md` | `4801ce2121825e12eb456c60cf18ccb3e5369949271b9a666441bd8f911d3743` |
| `2026-12-09-agent-coordination-p0-implementation-preflight.md` | `f003d771eae73a08eeca66d8d995b65e7f2dbd4dd2fa4b81bcc6075b8f9d97ba` |

The delta is the fourth-review correction set (the completeness of the acceptance gate, the resolve
matrix and the coverage mapping; D5-D7 semantics are unchanged). A fourth independent review is
required before P0 implementation. No agent message was sent in this step per the boundary. The
corrected rules are part of the fourth review.

## 2. G0 - architecture and P0 boundary

### 2.1 Confirmed shape

| Decision | Record |
|---|---|
| Coordination Manager and Phase 2 outbox | The manager is the Phase 2 outbox's observation and delivery layer, not a second delivery system. One state machine, one table set. |
| Single authoritative delivery record | `coordination_deliveries` is the per-recipient record. `messages.delivery_state` is a derived compatibility projection with `0` pending/unknown, `1` all success (sticky), `2` all terminal non-success and `3` terminal partial; the manager does not create a rival message log. |
| Single retry owner | The coordination worker owns retries. The chat's startup `reconcileDeliveries` is folded into the worker's per-delivery reconcile; two loops would double-prompt. |
| Startup reconciliation | The worker finds messages with missing recipient delivery rows regardless of `messages.delivery_state` and reconstructs them (1 -> accepted, 2 -> dead, 0/3 -> outcome_unknown); it never re-prompts an accepted/inbox recipient. A missing row is never a lost message. |
| Per-recipient tracking | One delivery row per message and **prompted session** (D2), `delivery_key = messages.id:<recipient_session>`, `messages.id:archive`, or `notice:<uuid>`. Duplicate registry entries sharing a session produce one prompt and one delivery. The client `messageId` is never the delivery key. |
| Project scoping | Task-bound deliveries carry the task project; plain message deliveries have `project = null` and are scoped by sender/recipient. A project coordinator sees task-bound project rows only; human/boss are global. |
| Three identities | `messages.id` is the durable Lobby identity; `messages.message_id` is the optional external/client key (peer idempotency, and authority D3 when supplied); `delivery_key` is the per-prompted-session delivery identity. |
| Inbox correlation | `sha256(session + "\n" + prompt_text)` matched against `session.inbox.enqueued`. A single pending match is `matched`; more than one pending match is `ambiguous` and no delivery is advanced. An `outcome_unknown` row is matched only through the audited D6 resolution, with the same ambiguity rule and no re-prompt. P0.0 is `PASS - session-row exact; live event body unverified` (D4). |
| Idempotency | Peer `(message_id, sender)` is preserved. Authority sends persist a supplied client `messageId` with sender-scoped uniqueness (D3): a duplicate returns the existing message, conflicting content is `409 idempotency_conflict`, and no client id means a retry is a new message. At-least-once, never at-most-once. |
| Authority save-before-prompt | The authority path saves the message row before prompting, as the peer path already does, and persists a supplied client `messageId` (D3). A fully failed authority send is archived and visible; its failed delivery projects `2` once terminal (`0` while the delivery is still pending). |
| Delivery concurrency | D1: conditional claim with `claimed_at`, `claimed_by`, `lease_expires_at`, `attempt_generation`; one worker prompts a row; an expired `sending` lease -> `outcome_unknown`, never `created`; requeue conflicts with an active claim. The single-instance lock is an operational safeguard, not a tested P0 precondition. |
| Failure visibility | A refused prompt, an exhausted retry, `outcome_unknown`, `dead` (with `dead_cause`), a missing observation and an ambiguous correlation are distinct states with a confidence. |
| Recovery | Six crash points: before message; after message before delivery; after delivery before prompt; after prompt before result; during correlation; during reconciliation. Per-delivery reconcile; lost observations stay `accepted` and never become `failed`; `outcome_unknown` is not auto-retried and is resolved only by audited evidence or a human decision (D6). |
| Attempt generations | D7: a human requeue starts a new `attempt_generation`, clears the claim/lease, resets the generation attempt count, preserves attempt history, is not blocked by the automatic cap, and fences stale workers. |

### 2.2 Transaction boundary: SQLite vs OpenCode HTTP

This boundary is a G0 condition.

1. The message row and its `message.created` event commit inside one `bus.transaction` (SQLite,
   synchronous).
2. The delivery row is created immediately after the message commit and before the prompt,
   **best-effort and outside the message transaction**. If the insert fails, the send proceeds, the
   error is logged, and reconciliation creates the missing per-delivery row. A coordination failure
   never rolls back a message.
3. A worker claims a `created` delivery atomically in a short transaction (`sending`, `claimed_at`,
   `claimed_by`, `lease_expires_at`). The claim is the only state that may prompt; an active lease
   cannot be claimed again.
4. The prompt is an external OpenCode HTTP request. It is **never** inside a SQLite transaction, never
   inside a `bus.transaction`, and never holds the write lock. No HTTP request is treated as part of a
   database transaction.
5. The prompt result is recorded after the request returns, in its own short transaction. A failed
   prompt does not roll back the message; it records `failed`. A crash after submission before the
   result records `outcome_unknown`; it does not roll back or auto-retry.
6. Reconciliation operates per delivery, not per message. It never re-prompts an accepted/inbox
   recipient, and it derives `messages.delivery_state` from the recipient delivery outcomes with the
   `0/1/2/3` projection (`expired` counts as success; `1` is sticky).
7. No long transaction spans a network call, a turn, or a retry wait.

### 2.3 Save-before-prompt acceptance criteria

The behavior change is accepted only if all of these hold:

1. A peer send commits the message row before the prompt; a delivery row is created best-effort
   before the prompt; no send fails because the delivery insert failed.
2. An authority send does the same; a fully failed authority send is archived and visible.
3. A crash between the message row and the delivery row leaves a message row that the startup
   reconcile turns into a delivery; the prompt is attempted once.
4. A crash between the delivery row and the prompt leaves a `created` delivery; the worker prompts it
   once.
5. A crash after the prompt and before the result can produce one duplicate prompt; the delivery
   records the attempt and the duplicate, and the agent's rule is to act only if the task is still
   theirs and unclaimed.
6. No SQLite transaction is open while the OpenCode HTTP request is in flight.
7. The existing chat tests stay green; the regression suite includes the delivery-insert failure, the
   two crash points, the failed authority send, and the restart reconcile.
8. The status is visible: `delivery_state` on the message (`0/1/2/3`), the delivery state/axes, and
   the confidence are all readable without a log dive. An uncertain row carries its audited
   resolution history.

### 2.4 G0 status

The design boundary is recorded. P0.0 is `PASS - session-row exact; live event body unverified`
(D4). The save-before-prompt criteria above remain the acceptance surface; the per-criterion
implementation reading is in the P0 implementation preflight, section 3, updated for D1-D7. P0
implementation remains unauthorized.

### 2.5 P0 delivery decisions (review corrections)

These decisions are adopted and propagated to the architecture, roadmap, P0 preflight and P0
implementation preflight.

**D1 - delivery concurrency.** Workers claim deliveries with an atomic conditional database update and
a lease: `claimed_at`, `claimed_by`, `lease_expires_at`, `last_attempt_at`. A `sending` row with an
expired lease moves to `outcome_unknown`, never back to `created`; the prompt may already have reached
OpenCode. A human requeue conflicts with an active claim (`409 claim_active`) or follows the defined
`outcome_unknown` transition; multiple workers never prompt one delivery concurrently. The
single-instance lock is an operational safeguard, not a tested P0 precondition; the atomic claim is
the tested concurrency mechanism.

**D2 - delivery identity.** Delivery identity is per prompted session:
`delivery_key = messages.id:<recipient_session>`. The existing recipient resolver deduplicates by
session, so duplicate registry entries sharing a session produce one prompt and one delivery. This is a
regression test. If recipient resolution changes to permit multiple prompts to one session, delivery
identity must be reconsidered.

**D3 - authority send idempotency.** An authority send persists a supplied client `messageId` with
sender-scoped uniqueness (`(message_id, sender)`). First submission archives and delivers; a duplicate
returns the existing logical message and delivery states without a new message or prompt; a concurrent
duplicate loses the unique race and returns the existing row; reuse with conflicting content is
`409 idempotency_conflict`; a retry after partial delivery returns the existing message and lets the
worker/reconcile continue. A send without a client id is not idempotent; a retry is a new message. Peer
idempotency is preserved.

**D4 - P0.0 evidence.** P0.0 is retained as `PASS - session-row exact; live event body unverified`.
The P0.3 event-body correlation gate stays closed until a live `session.inbox.enqueued` body is
captured or an equivalent test verifies the actual event payload. The event-body matcher has not
passed.

**D5 - legacy delivery projection.** `messages.delivery_state` stays as a compatibility projection,
derived from the authoritative per-recipient rows: `0` pending, in progress or outcome unknown;
`1` all intended recipient deliveries accepted (sticky); `2` all intended deliveries ended in
non-success; `3` terminal partial (at least one accepted and at least one terminal non-success).
`expired` counts as success because it can only follow `accepted`, so an accepted delivery that later
expires never demotes a `1`. Mixed terminal outcomes project `3`, never `0`. A partial result being
retried projects `0` until terminal. A cancelled delivery is terminal non-success; an archive-only
delivery is success; a zero-recipient message is `2` with reason `no_intended_recipients`. The peer
retry and the dashboard use per-recipient records for recipient-specific decisions and never use the
aggregate to decide an individual retry. The `/api/messages` wire contract documents `0/1/2/3`; `3` is
a new value every consumer must accept, and `0`/`3` is a summary, not a waiting send. An unresolved
`outcome_unknown` projects `0` and is labelled unknown (never waiting), with an age and a
`needs_attention` signal after `UNKNOWN_AGING_MS`. The full projection matrix is in the architecture,
6.3.4.

**D6 - outcome_unknown resolution.** `outcome_unknown` is resolved only by the audited
`POST /api/coordination/deliveries/:id/resolve` or by explicit evidence, never by a lease expiry:
exact matching live inbox evidence -> `inbox` (observed); a `session_row` resolution with
`resolution=accepted` -> `accepted` (estimated), and neither is ever re-prompted; a persisted
definitive refusal -> `failed`, with the one automatic retry when `attempts < 2`, otherwise `dead`
with `dead_cause = attempt_cap`; no evidence after explicit human investigation (evidence source
`no_evidence`, with the investigation in the reason) -> `dead` with `dead_cause = human_no_evidence`,
only by an authorized human with a mandatory reason; insufficient
or ambiguous evidence -> stays `outcome_unknown`; a lease expiry alone -> stays `outcome_unknown`.
The allowed `(resolution, evidence_source)` matrix is in the architecture, 6.3.6; every other pair is
`400 validation_error` with no state change and no successful resolution row. Every valid resolution
records actor and authorization, timestamp, evidence source and reference, reason, previous and
resulting state, and attempt generation. If an exact key could match more than one pending delivery,
the result stays `ambiguous` and advances nothing. `dead` is never a synonym for unknown, and its two
causes remain distinguishable in the audit and the API.

**D7 - attempt generations and human requeue.** A human requeue starts a new auditable
`attempt_generation`: it clears `claimed_at`, `claimed_by`, `lease_expires_at` and `dead_cause`, resets
the current generation's attempt count, preserves all previous attempts, is not blocked by the
automatic attempt cap, and records actor, reason, timestamp and generation. Reconciliation never creates a second row
for a requeued delivery. Every claim, result, automatic `failed -> created` retry and lease sweep
carries the generation; an old worker or an expired lease from a previous generation affects zero
rows, is recorded as a stale attempt, and never overwrites the new generation. The stale record
updates the existing `(delivery_id, generation, attempt_no)` attempt row to `stale`; it never inserts
a new one, so the unique constraint holds. A requeued non-success delivery projects `0` until the new
attempt is terminal (unless the message was already `1`, which cannot be requeued).

## 3. G1 - activity projection

- **D-K stands unchanged.** Presence remains deferred to Gate 3.
- The activity projection is deferred to its originally approved phase, **P3**. It is not in P0, P1 or
  P2; the `agent_activity` table is not in the P0 migration.
- Consequences:
  - P1 stale-claim detection uses **task events only**: a task `On-going` with no task event for T.
    It does not read agent activity.
  - The resolver's availability input is `unknown` until P3. `unknown` never excludes a candidate by
    itself; only an explicit `offline` would, and that state is not produced until P3.
  - The UI has no activity view until P3.
  - The rules' availability states are future-facing. Until P3, `unknown` is the honest state, and the
    wait/resend/escalate rules still apply.
- The roadmap is updated: P1.1 becomes board-only stale work; activity moves to P3.0.

## 4. G2 - system actor and board notices

### 4.1 System actor

- The `system` role is **read + comment only**. It cannot create, assign, move, approve, or produce a
  human-authority message.
- The role is immutable in `/api/settings/roles`, like `human`; a settings edit cannot widen it.
- `Caller.kind` gains `system`; `requireProjectAccess` treats it as global (it is the server, not a
  project member), and the matrix row limits it to `read` and `comment`.
- The handoff helper writes the comment as `system`; the assignee change is a coordinator or human
  action. A `system` assign is refused with `missing_capability`.

### 4.2 `Board:` reserved prefix and provenance

- A peer body may not begin with `Board:`; `RESERVED_PREFIX` is extended. A peer that tries is
  rejected.
- `parsePromptSender` gains a `board` branch. The inbox capture archives a notice as `board`, never as
  `human`. Today an unparsed prefix becomes `human`, so this is a code prerequisite.
- If the parser is not shipped, notices never target the boss session. The safe state is no notice at
  all.
- The board comment is written with `actor_kind = system`; the task event records the system actor,
  not an agent.

### 4.3 Recipient membership

- Every notice resolves the recipient's registered membership and the task's project before prompting.
- A non-member is not contacted; the fact is recorded `undeliverable`.
- The board does not validate the assignee today; the dispatcher and resolver do.

### 4.4 Scope of this decision

- The system actor is approved with `read` + `comment` only.
- `Board:` notices are **not enabled** by this decision. No broader server-originated notification is
  enabled without explicit human approval.
- The parser, the reserved prefix, the provenance and the membership check are documented
  prerequisites for any future notice, not an authorization to send one.

## 5. G3 - registry limits and domains

- Deferred to P2. It is not a P0 blocker.
- Unknown execution capabilities and domain qualifications fail closed: writer, closer and the QA seat
  require a recorded override until the registry carries `limits`/`domains`.
- No capability, role, permission, membership or agent instruction is invented or expanded. A needed
  change is a human decision.

## 6. G4 - migration ordering

Current state: migrations `0000`-`0009` are applied; `0009` is the `tasks.project_id` rebuild. Phase 1
plans `0010` and `0011`, but Phase 1 is unauthorized. P0 is the next authorized increment.

**Recommended exact sequence:**

| Order | Migration | Contents | Status |
|---|---|---|---|
| applied | `0009` | `tasks.project_id`, FK | shipped |
| next | `0010` | `coordination_deliveries`, `coordination_delivery_attempts`, `coordination_delivery_resolutions`, `coordination_rounds`, `coordination_escalations`, `system` role seat | P0, not authorized |
| later | `0011` | Phase 1 planning tables (`backlog_items`, `sprints`, `sprint_items`, `project_counters`) | Phase 1, unauthorized |
| later | `0012` | Phase 1 task link, revision, implementation ref, `created_by`, `task_approvals`, `approve` seats | Phase 1, unauthorized |
| later | `0013` | `agent_activity` (P3) | P3, unauthorized |

Why this order:

- P0 is the next increment; reserving `0010`/`0011` for an unauthorized Phase 1 would block it.
- The coordination migration creates the P1 tables empty (`coordination_rounds`,
  `coordination_escalations`) so the inventory stays in one place; no behavior runs until P1.
- The activity table is not created in P0 because G1 defers it to P3.
- Phase 1's plan currently names `0010`/`0011`; at its authorization it renumbers to `0011`/`0012`.
  This is a plan amendment, not a schema change. The Phase 1 plan must be amended then; it is not
  edited now.
- If the human instead authorizes Phase 1 first, the order swaps: Phase 1 `0010`/`0011`, coordination
  `0012`, P3 `0013`. The rule is: number after the highest applied, never reuse a number, amend the
  plan when the order changes.

Rules: additive only, no `0009` edit, no down migrations, copy the database before applying, parity
test on a copy, restore is rollback.

## 7. G5 - validation re-baselining plan

The existing validation plan targets the superseded protocol and must not be executed as written.
The protocol and incident evidence are preserved.

Re-baselining steps:

1. **Target the rules.** Replace every protocol reference with the corresponding section of
   `2026-12-09-universal-agent-coordination-rules.md` (ownership, claim, ack, freeze, review, close,
   handoff, blocked, acceptance, escalation, authority, unavailability, onboarding).
2. **Keep the evidence.** The protocol, the incident audit, the assessment and the preflight
   corrections stay as historical records; do not rewrite them.
3. **Re-scope the participants.** Use the rules' eligibility, not names. The resolver is the source;
   a participant that cannot write, hash or address the review channel is not eligible for that
   responsibility.
4. **Reuse the exercise shape.** The owner/writer split, freeze, two reviewers, mid-review edit,
   post-signature edit, closer re-hash, busy recipient and one verdict per reviewer remain. Map each
   step to a rule section.
5. **Re-record the baselines.** The current rules hash is in section 1; the current architecture and
   roadmap are in section 1. The old `bdbfe43...` baseline is stale.
6. **Keep the manager optional.** The exercise validates the rules, not the manager. The manager's P0
   observations can supplement the evidence but are not a substitute for the human-mediated exercise.
7. **Status.** The re-based plan is "Prepared, awaiting explicit human execution authorization." It is
   not executed. The old plan carries a supersession notice and is not run.

The validation plan file received a notice pointing here; the historical body is unchanged.

## 8. P0.0 gate - executed, PASS (session-row exact; event body unverified)

- Executed `2026-12-09T15:37:33Z` under the one-prompt authorization. Target: Sumit,
  `ses_dad66f6fdffe2cfLw0LXHpuQ4F`. Lobby message row **984**. OpenCode user row
  **`msg_25b73eab2001L9jxm7U3X3eta3`**.
- Observed text: **280 bytes**, SHA-256
  `342e3f972fc5a3153435c7f02a8b74b9f1a8627047cc80894796927fc6bd12c3`, byte-for-byte equal to the
  composed prompt; first differing index `-1`.
- No duplicate or ambiguous candidate; no retry; no additional recipient; no task, file or board
  action; `tasks` and `task_events` unchanged at 0. Sumit replied
  `P0.0 ACK p0-20261209-1532-c4f7` at `15:37:52.712Z`; idle at `15:37:52.861Z`; zero tool parts.
- Raw `session.inbox.enqueued` was **not independently captured**. The evidence is the OpenCode
  session user row, which is created from that inbox item. **D4:** the result is
  `PASS - session-row exact; live event body unverified`; the P0.3 event-body matcher has **not**
  passed and its gate stays closed until a live event body is captured or an equivalent test verifies
  the actual payload.
- Procedural limitation: a fresh read-only pre-send query was run before the send (SAFE true; zero
  pending; no post-idle user/assistant/part). It was a separate step, not re-queried atomically with
  the send. The `13:04` idle timestamp is historical; the fresh query is the evidence, not the old
  timestamp.
- The message-ID finding is accepted. Pre-P0 authority `/send` did not persist a client `messageId`;
  D3 changes P0 to persist it with sender-scoped uniqueness. `messages.id` remains the durable
  identity, and `delivery_key` derives from it.
- Save-before-prompt reliability, claim/lease, per-delivery reconciliation and crash recovery were
  **not tested** by P0.0; the eight criteria and the expanded acceptance gate remain the acceptance
  surface.
- Evidence: `E:\AppData\Local\Temp\opencode\p0-evidence-final.json`. It is not copied into the
  repository.

## 9. Remaining human decisions

| # | Decision | Status / recommended answer |
|---|---|---|
| 1 | Accept the save-before-prompt criteria (section 2.3) and the D1-D7 implementation reading | Pending; accept after reviewing the implementation preflight and the fourth review |
| 2 | Authorize the P0.0 test prompt | **Done**; executed, `PASS - session-row exact; live event body unverified` |
| 3 | Approve the migration sequence `0010` coordination, Phase 1 `0011`/`0012`, P3 `0013` | Pending; approve with the Phase 1 plan amended at its authorization |
| 4 | Confirm the design hashes | **Done before the P0.0 corrections**; the current bytes need the fourth review |
| 5 | Review the D1-D4 corrections and the P0 implementation preflight | **Done**; both reviewers rejected the first corrected bytes; D5-D7 applied |
| 6 | Authorize a second independent review of the corrected bytes | **Done**; both REJECT |
| 7 | Authorize a third independent review and the D5-D7 corrections | **Done**; both REJECT on proof, D5-D7 accepted |
| 8 | Authorize the fourth-review corrections and review | **Done**; corrections applied, fourth review pending |
| 9 | Authorize P0 implementation | Pending; separate, explicit authorization after both reviewers ACCEPT |
| 10 | Approve the validation re-baselining plan (not execution) | Pending; execution stays separate |

## 10. One clear next action

**Both independent reviewers must ACCEPT the corrected bytes before the design-review gate closes.**
P0 implementation remains unauthorized even if both accept; it requires a separate explicit human
authorization. No implementation, migration, task or validation exercise is authorized by this
record.
