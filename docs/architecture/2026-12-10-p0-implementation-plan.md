# P0 Implementation Plan - Delivery Reliability and Coordination Foundation

Date: 2026-12-10

Status: **PREPARATION ONLY - NOT IMPLEMENTATION AUTHORIZATION**

Audience: the human authorizing P0, the implementation owner, the independent QA reviewer and the domain reviewer.

This document is the primary execution plan. It does not authorize implementation. It describes the approved
design as an executable sequence and preserves the fourth-review baseline. The migration and rollback plan is
authoritative for database operations; the test and QA matrix is authoritative for test traceability; the risk
register is authoritative for risk tracking; the findings closure document is authoritative for the ten
non-blocking review findings; the authorization checklist is authoritative for approval.

Companion documents:

- `2026-12-10-p0-migration-and-rollback-plan.md`
- `2026-12-10-p0-test-qa-matrix.md`
- `2026-12-10-p0-risk-register.md`
- `2026-12-10-p0-review-findings-closure.md`
- `2026-12-10-p0-implementation-authorization-checklist.md`
- `2026-12-10-p0-readiness-report.md`

Approved design baseline (must remain unchanged):

- `2026-12-09-agent-coordination-manager-architecture.md`
- `2026-12-09-universal-agent-coordination-rules.md`
- `2026-12-09-agent-coordination-implementation-roadmap.md`
- `2026-12-09-agent-coordination-final-decisions.md`
- `2026-12-09-agent-coordination-p0-preflight.md`
- `2026-12-09-agent-coordination-p0-implementation-preflight.md`

## 1. Purpose and authority

P0 makes delivery visible per recipient and turns silent loss into recorded, recoverable state. It adds the
coordination delivery record, atomic claims and leases, per-delivery reconciliation, the audited
`outcome_unknown` resolution, attempt generations, read APIs and events, and the `system` role seat.

The fourth independent design review passed: both Jap and Nia returned ACCEPT against the six baseline hashes.
This plan inherits that baseline. It does not reopen D5 (projection), D6 (resolution) or D7 (generations)
without a concrete contradiction, and none was found during preparation.

## 2. Scope and exclusions

### 2.1 In scope

| Area | P0 content |
|---|---|
| Migration | `0010` coordination deliveries, attempts, resolutions, rounds, escalations and the `system` role seat |
| Send path | Save-before-prompt for the authority path; `DeliveryRecorder`; authority client-id persistence; peer retry source from per-recipient rows |
| Delivery state | `created`, `sending`, `accepted`, `inbox`, `failed`, `outcome_unknown`, `expired`, `cancelled`, `superseded`, `dead`; three axes plus transport state |
| Concurrency | Atomic conditional claim, lease, generation fencing, one worker per delivery |
| Recovery | Six crash points, bare lease expiry, per-delivery reconciliation, no automatic retry of uncertain deliveries |
| Resolution | Allowed `(resolution, evidence_source)` matrix, audit rows, dead causes, ambiguous evidence preserved |
| Requeue | Human-only requeue, generation increment, claim/lease and `dead_cause` clear, attempt history preserved |
| APIs and events | Delivery read APIs, resolve, requeue, minimal feed, delivery events |
| Projection | `messages.delivery_state` 0/1/2/3, sticky `1`, `expired` as success, per-recipient authority |
| Authorization | `system` role read/comment only, immutable settings row, membership unchanged |
| Quality | 67-test implementation gate, migration parity, typechecks, web build, D46 regression re-run |

### 2.2 Out of scope

- Phase 1 planning, sprints and approvals (`0011`/`0012`).
- P2 resolver, dispatcher, dynamic eligibility and `Board:` notices.
- P3 activity projection, presence, full dashboard, metrics and retention jobs.
- Any agent permission, role, instruction or membership change beyond the `system` seat.
- The validation exercise and any live probe.
- Any change to the protocol or the validation plan.

## 3. Confirmed existing behavior and proposed changes

| Area | Confirmed existing behavior (verified read-only) | Proposed P0 change |
|---|---|---|
| Authority send | `chat-service.ts` `#sendFromAuthority` prompts first and archives only when at least one prompt succeeds | Archive before prompting; create the delivery row before the prompt; persist a supplied client `messageId`; return `messageId` and `duplicate` |
| Peer send | `#sendPeer` archives first with `delivery_state` 0, prompts, then marks 1 or leaves 0 for one startup retry | Keep archive-first; create the delivery row; derive retry/`sent`/`skipped` from per-recipient rows, not `existing.deliveryState === 1` |
| Delivery state | `messages.delivery_state`: 0 queued, 1 delivered, 2 startup retry gave up | Compatibility projection: 0 pending/unknown, 1 all success and sticky, 2 all terminal non-success, 3 terminal partial |
| Startup reconcile | `chat.reconcileDeliveries()` one attempt per unconfirmed peer row, fire-and-forget in `app.ts` | Fold into the coordination worker; reconcile per delivery; no re-prompt of accepted/inbox; reconstruct missing rows |
| Identity | `messages.id` durable; `messages.message_id` optional client key; unique `(message_id, sender)` | Delivery key per prompted session: `messages.id:<recipient_session>`, `messages.id:archive`, `notice:<uuid>` reserved |
| Roles | `role_permissions` seeded once when empty; `KNOWN_ROLES` has no `system` | Migration inserts `read` and `comment` for `system`; code and settings treat it as immutable |
| Transactions | Message and `message.created` commit in one `bus.transaction`; prompt is external HTTP | Keep the boundary; claims/results in short transactions; no SQLite transaction during HTTP |
| API | `/api/messages` returns rows without exposing `delivery_state` semantics beyond the integer | Document 0/1/2/3; clients accept 3; per-recipient rows authoritative |

## 4. Ordered implementation steps

| Step | Deliverable | Depends on | Primary files | Acceptance |
|---|---|---|---|---|
| P0.1 | Migration `0010`, schema, repositories, claim service | G0; approved baseline | `server/src/infrastructure/database/schema.ts`, `migrations/0010_*`, new `server/src/modules/coordination/infrastructure/*` | Migration parity on a copy; counts unchanged; unique key and claim race pass |
| P0.2 | `DeliveryRecorder`, authority save-before-prompt, D3 idempotency, peer retry source | P0.1 | `chat-service.ts`, `chat/application/ports.ts`, `chat/infrastructure/message-repository.ts`, `app.ts` | Insert failure never fails a send; duplicate/conflict behave as D3; peer mixed retry uses per-recipient rows |
| P0.3 | Observation consumer, exact correlation, event-body gate | P0.2 | new `coordination/application/observation-service.ts`; `integrations/opencode/events.ts`; `shared/schemas/events.ts` | Live event body captured or equivalent test; one pending match; duplicates ambiguous |
| P0.4 | Worker, lease, reconciliation, resolution, dead, aging | P0.2, P0.3 | new `coordination/application/delivery-worker.ts`, `coordination-service.ts`, repositories | Two workers prompt once; bare lease becomes unknown; every resolution branch audited; no re-prompt |
| P0.5 | Read APIs, events, requeue, resolve | P0.4 | new `coordination/presentation/routes.ts`; `shared/schemas/events.ts`; `app.ts` | Scoping, guards, refusal invariance, projection and event contracts pass |
| P0.6 | 67-test gate, D46 re-run, dark rollout | P0.5 | `server/test/coordination-*.test.ts`; existing suite | All gates in the test matrix green; recording only; no notices |

## 5. Files and modules likely to change

| File or module | Change |
|---|---|
| `server/src/infrastructure/database/schema.ts` | Add the coordination tables, `dead_cause`, `unknown_since`, indexes and enums |
| `server/src/infrastructure/database/migrations/0010_*.sql` | Additive migration; data INSERT for `system`; journal and snapshot |
| `server/src/modules/coordination/domain/*` | Delivery states, transitions, projection, resolution matrix, generation rules |
| `server/src/modules/coordination/application/*` | Coordination service, delivery worker, observation consumer, ports |
| `server/src/modules/coordination/infrastructure/*` | Delivery, attempt, resolution, round and escalation repositories |
| `server/src/modules/coordination/presentation/routes.ts` | Delivery list/detail, requeue, resolve, activity, acks, rounds, eligibility, feed |
| `server/src/modules/chat/application/chat-service.ts` | Authority order, recorder, delivery rows, peer retry source |
| `server/src/modules/chat/application/ports.ts` | `DeliveryRecorder` and coordination ports |
| `server/src/modules/chat/infrastructure/message-repository.ts` | Per-recipient lookup, projection hook, delivery-state updates |
| `server/src/modules/chat/presentation/routes.ts` | Authority response `messageId`/`duplicate`; `/api/messages` documentation |
| `server/src/app.ts` | Wire the coordination service, worker, observation consumer and startup reconcile |
| `server/src/shared/schemas/events.ts` | `coordination.delivery_changed`, `delivery_resolved`, `delivery_requeued`, `ack_recorded`, `round_changed`, `escalated` |
| `server/src/modules/tasks/application/caller.ts` | `Caller.kind` includes `system`; `roleOfCaller`; `requireProjectAccess` treats `system` as global |
| `server/src/modules/tasks/domain/roles.ts` | `KNOWN_ROLES` includes `system` |
| `server/src/modules/tasks/presentation/routes.ts` | Settings immutability for `system`; capability checks |
| `web/` settings matrix | Hide or disable `system`; accept `delivery_state=3` where exposed |
| `server/test/coordination-*.test.ts` | New acceptance tests; no existing test weakened |

## 6. Database schema and migration sequence

The migration and rollback plan is authoritative. Summary:

- Add `coordination_deliveries`, `coordination_delivery_attempts`, `coordination_delivery_resolutions`,
  `coordination_rounds`, `coordination_escalations`.
- Add `dead_cause` and `unknown_since` to `coordination_deliveries`; both are nullable and constrained to the
  state that uses them.
- Insert `system` with `read` and `comment` into `role_permissions` using an idempotent insert.
- Do not rebuild or alter existing tables; `messages` gains no column.
- Ordering: `0010` coordination, Phase 1 `0011`/`0012`, P3 `0013`. No renumbering.

`unknown_since` is an implementation-readiness clarification for R3. It is a dedicated column because
`updated_at` moves on unrelated processing/ack updates and cannot be the age origin. Impact: one nullable
column, no backfill, set on entry to `outcome_unknown`, cleared on exit; the API derives `age_ms` and
`needs_attention`. This is not a change to D5, D6 or D7 semantics.

## 7. Delivery state transitions and per-recipient semantics

| From | To | Trigger |
|---|---|---|
| `created` | `sending` | Atomic claim with generation |
| `created` | `cancelled`, `superseded` | Withdrawal or replacement |
| `sending` | `accepted` | Prompt HTTP 2xx |
| `sending` | `failed` | Definitive prompt refusal |
| `sending` | `outcome_unknown` | Lease expiry, crash, result not persisted |
| `failed` | `created` | One automatic retry if definitive and attempts < 2, generation-scoped |
| `failed` | `dead` | Attempt cap, `dead_cause=attempt_cap` |
| `accepted` | `inbox` | Exact inbox event |
| `accepted` | `expired` | No inbox event within the window |
| `expired` | `inbox` | Late exact inbox event |
| `outcome_unknown` | `inbox` | Audited exact inbox resolution |
| `outcome_unknown` | `accepted` | Audited session-row accepted resolution |
| `outcome_unknown` | `failed` | Audited persisted definitive refusal; one retry if attempts < 2, else dead at cap |
| `outcome_unknown` | `dead` | Human no-evidence resolution, `dead_cause=human_no_evidence` |
| `outcome_unknown` | `created` | Human requeue, duplicate risk accepted |
| `dead` | `created` | Human requeue |
| `accepted`, `inbox` | `cancelled`, `superseded` | Withdrawal or replacement |

Per-recipient rules:

- One delivery row per message and prompted session. Duplicate registry entries sharing a session produce one
  prompt and one delivery.
- Archive-only is one row with no session, `accepted`, no prompt.
- `accepted`/`inbox` are never re-prompted.
- `expired` counts as success for the send projection; the per-delivery row remains `expired`.
- `dead` carries `dead_cause`; it is not a synonym for unknown.
- The message projection is derived after every transition, resolution and requeue: `0` pending/unknown, `1`
  all success and sticky, `2` all terminal non-success, `3` terminal partial.

## 8. Claim, lease and concurrency

- Claim SQL shape: conditional update `WHERE transport_state = 'created' AND attempt_generation = ?`; the
  winner sets `sending`, claim fields, lease, `last_attempt_at`, increments `attempts` and writes an attempt
  row.
- A worker that updates zero rows lost the race and skips silently. `409 claim_active` is the API answer for a
  human requeue against a live `sending`; the two outcomes are tested separately (T29).
- The prompt is outside every SQLite transaction; the result is recorded in a short transaction.
- The sweeper moves expired `sending` to `outcome_unknown` with the same generation; it never moves to
  `created` or `failed`.
- Requeue clears claim, lease and `dead_cause`, increments `attempt_generation`, resets that generation's
  `attempts`, preserves history and writes a requeue resolution row.
- Old-generation claim, result, retry and sweep updates affect zero rows and record a `stale` attempt on the
  existing attempt row; no new row is inserted when the attempt row is missing.

## 9. Crash recovery and reconciliation

| Crash point | Survives | P0 behavior |
|---|---|---|
| Before message | Nothing | Caller retries as a new request |
| After message, before delivery | Message row | Reconcile creates rows: 1 -> accepted, 2 -> dead, 3/0 -> outcome_unknown; no prompt for accepted/unknown |
| After delivery, before prompt | `created` row | Worker claims and prompts once |
| After prompt, before result | `sending` row | Lease expiry -> outcome_unknown; no auto retry; resolve or requeue |
| During correlation | `accepted` row | Late exact event -> inbox, or expiry; no false failure |
| During reconciliation | Message and rows | Restart resumes; unique key and insert-or-ignore; no duplicate row or prompt |
| Bare lease expiry | `sending` row | Sweeper -> outcome_unknown; never created/failed; no prompt |
| Old-generation update | New generation row | Zero rows affected; stale attempt recorded; old lease ignored |

Reconciliation scans messages with missing per-recipient rows regardless of `messages.delivery_state`. A
missing row is not proof that no prompt was sent. Message state 0 or 3 collapses not-attempted and unknown
into `outcome_unknown`; the conservative no-auto-prompt behavior is deliberate.

## 10. Authority and peer message idempotency

| Path | Message order | Client id | Duplicate behavior |
|---|---|---|---|
| Authority | Save message, then delivery row, then prompt | Optional; persisted with `(message_id, sender)` uniqueness | Same id/body/recipients returns existing message and delivery states, no prompt; conflict 409; concurrent loser returns existing; retry after partial returns existing; no id means a new message |
| Peer | Save message, then delivery row, then prompt | Required `msg_...`; sender-scoped unique | Retry returns existing; per-recipient `sent`/`skipped` from delivery rows; no second prompt |
| Archive | One row, no prompt | Stored on the message | `accepted` at archive; no delivery attempt |
| Notice | Reserved | None | Not enabled in P0 |

The delivery key never uses the client `messageId`. The peer idempotent return must not use the aggregate
`existing.deliveryState === 1`; that is a compatibility summary, not a recipient decision.

## 11. Authorization and project membership

- `system` is a role with `read` and `comment` only; it cannot create, assign, move, approve or produce a
  human-authority message.
- `Caller.kind` gains `system`; `requireProjectAccess` treats it as global because it is the server, not a
  project member; the capability matrix still limits it.
- `/api/settings/roles` refuses to edit `system`, like `human`.
- The web settings matrix hides or disables `system`.
- Requeue and resolve are human-only. An agent sees only its own sends and receipts; a coordinator sees its
  project; human and boss are global.
- Requeue re-resolves registry, role, allowlist and membership; an unreachable recipient is refused.

## 12. Compatibility with existing `/api/messages`

- `GET /api/messages` keeps its shape and adds the documented meaning of `delivery_state`: 0 pending/unknown,
  1 all success and sticky, 2 all terminal non-success, 3 terminal partial.
- `3` is a new value; the wire schema and every existing consumer must accept it.
- The aggregate is a summary only; coordination per-recipient rows are authoritative.
- A `0` or `3` is not a waiting send. An unresolved `outcome_unknown` is labelled unknown, with
  `unknown_since`, `age_ms` and `needs_attention` after `UNKNOWN_AGING_MS`.
- The peer retry response shape is preserved; its source becomes the per-recipient rows.

## 13. Events and audit behavior

| Event | Purpose |
|---|---|
| `message.delivery` | One prompt attempt for a session/notice delivery; `messageId` is `messages.id` |
| `coordination.delivery_changed` | Delivery moved; archive-only uses this event |
| `coordination.delivery_resolved` | An `outcome_unknown` resolution was recorded |
| `coordination.delivery_requeued` | A human requeue started a new generation |
| `coordination.ack_recorded` | An explicit ack or reject matched (P1) |
| `coordination.round_changed` | A parsed round changed (P1) |
| `coordination.escalated` | An escalation was raised |

Every valid resolution writes `coordination_delivery_resolutions` with actor, actor kind, authorization,
timestamp, evidence source/reference, reason, previous/resulting state and generation. Invalid pairs write no
resolution row. No message body crosses a coordination table or event.

## 14. Ten review findings

The findings closure document is authoritative. Summary of treatment:

| Finding | Treatment | Test |
|---|---|---|
| R1 test 51 terminology | Correct T51: `recipient_session` and `correlation_key` nullable; `delivery_key` NOT NULL, `messages.id:archive` | T51 |
| R2 coverage traceability | Test matrix coverage table includes T30, T04, T55 | T30, T04, T55 |
| R3 `unknown_since` origin | Dedicated nullable column, set on entry, cleared on exit; API derives age; no `updated_at` origin | T67 |
| R4 stale missing-row branch | Log, insert nothing, preserve unique constraint; test | T61 |
| R5 coordination absent | Explicit no-subscriber regression test | T62 |
| R6 `UNKNOWN_AGING_MS` | Single value `4 h` recorded here and in the matrix; architecture 6.5 remains authoritative | T56 |
| R7 invalid pairs | Exhaustive 14 invalid pairs; programmatic complement | T40, T63 |
| R8 unknown + human_investigation | Explicit valid pair: stays unknown, estimated, audit, mandatory reason | T64 |
| R9 reason rules | Dead/unknown require; accepted/failed optional | T65 |
| R10 requeue clears dead_cause | Assert claim, lease, dead_cause and generation attempts | T66 |

## 15. Ownership and gates

Proposed roles, subject to human confirmation:

| Role | Proposal | Constraint |
|---|---|---|
| Implementation owner | A server developer agent not involved in the design review (for example greg or ruben); human confirms | Owns P0.1-P0.6 code and unit/integration tests |
| Independent QA reviewer | Nia | Did not author the implementation; reviews evidence and green gates |
| Domain reviewer | Jap | Reviews schema, state machine, migration and authority changes |
| Execution operator | Human | Runs backup, migration and any separately authorized live smoke |

Gates: implementation owner self-check -> QA reviewer evidence review -> domain reviewer schema/design review
-> human authorization for deployment -> execution operator runs migration/live smoke. No one reviews work
they authored. Release approval stays human.

## 16. P0 acceptance criteria

1. All 67 tests in the test matrix pass, with the exact assertions recorded.
2. Server TypeScript and web TypeScript are clean; the web build exports successfully.
3. The D46 suite (76 files / 603 tests at the baseline) is re-run; the count is not current verification.
4. Migration parity and backup/restore verification pass on a copy.
5. The projection is 0/1/2/3 with `1` sticky; `expired` is success; mixed terminal is 3.
6. No send behavior changes except authority save-before-prompt, D3 idempotency and the peer retry source.
7. The dark rollout records only; no notices, no assignment, no automatic retry of uncertain deliveries.
8. The P0.0 event-body gate remains closed unless the live payload is captured.

## 17. Change history

- 2026-12-10: Initial implementation-readiness plan. Preserves the fourth-review baseline; incorporates the ten
  non-blocking findings; defines the 67-test gate and the ownership model. No implementation performed.
