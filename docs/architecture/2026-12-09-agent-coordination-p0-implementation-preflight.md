# P0 Implementation Preflight

Date: 2026-12-09

Status: **Corrected against the third independent review; fourth review pending. P0 implementation is
not authorized.** This document defines the first implementation gate. It changes no code, schema,
migration, agent instruction, runtime or data. No task or exercise artifact is created. P0.0 is
`PASS - session-row exact; live event body unverified`.

Sources: the architecture, the universal rules, the final decisions, the P0.0 preflight and evidence,
the roadmap, and the three independent review rounds with the consolidated blocker registers. The
third review accepted D5-D7 and the overall design but rejected the proof; this correction adds the
session-row and automatic evidence branches, the resolve matrix and route guards, the batch/baseline
tests, the P0.1 evidence, dead-cause separation, unknown aging and stale-attempt recording.

## 1. Scope and exclusions

### 1.1 In scope

- Migration `0010`: coordination delivery, attempt, resolution, round and escalation tables, plus the
  `system` role seat.
- The `DeliveryRecorder` port, the chat send-path claim, and the authority/peer send behavior.
- The observation consumer for `inbox` and `activity` events, exact-text correlation and the
  conservative ambiguity rule.
- The delivery worker: atomic claims, leases, one retry owner, per-delivery reconciliation, expiry,
  `outcome_unknown`, `dead`, the audited resolution, attempt generations and human requeue.
- Read APIs and events for deliveries, acks, rounds and the minimal feed.
- Tests, dark rollout, and the D46 regression suite re-run.
- The `system` role is seeded `read` + `comment`; the settings route refuses to edit it.

### 1.2 Out of scope

- Phase 1 planning, sprints, approvals (`0011`/`0012`).
- P2 resolver, dispatcher, dynamic eligibility, notices.
- P3 activity projection, presence, full dashboard, metrics, retention jobs.
- Any `Board:` notice or server-originated prompt.
- Any agent permission, instruction, role or membership change beyond the `system` seat.
- The validation exercise.

## 2. Identity model (D2)

| Identity | Field | Meaning | Used for |
|---|---|---|---|
| Lobby message id | `messages.id` | Durable, AUTOINCREMENT, one row per `/send` | The delivery key base; the durable record |
| External/client id | `messages.message_id` | Optional; peer `msg_...`; authority D3 when supplied | Sender-scoped send idempotency |
| Delivery id | `coordination_deliveries.delivery_key` | One per message and **prompted session** | Per-delivery state and retry |

Rules:

- `delivery_key = messages.id:<recipient_session>`, `messages.id:archive`, or `notice:<uuid>` (reserved;
  notices not enabled).
- The key never derives from the client `messageId`.
- The existing recipient resolver deduplicates by session (`chat-service.ts:565-569`). Duplicate
  registry entries sharing a session produce one prompt and one delivery. This is an explicit
  invariant and a regression test.
- If recipient resolution changes to permit multiple prompts to one session, delivery identity must be
  reconsidered.
- Archive-only delivery (peer -> human): `channel=archive`, no session, no prompt,
  `delivery_key = messages.id:archive`.
- Plain message delivery: `project = null`; scoped by sender and recipient (boss/human global; a
  project coordinator sees only task-bound rows with that project). Task-bound delivery carries the
  project snapshot and `task_id`.
- The `DeliveryRecorder` signature carries
  `{ messageId, recipient, session, channel, project, kind, taskId }`.

## 3. Save-before-prompt criteria and implementation reading

The eight criteria are reproduced verbatim from the final decisions, section 2.3.

```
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
8. The status is visible: `delivery_state` on the message, the delivery state/axes, and the confidence
   are all readable without a log dive.
```

### 3.1 Per-criterion reading

| # | Module | Persistence and key | Transaction | Crash / recovery | Required test | Interface |
|---|---|---|---|---|---|---|
| 1 | Chat `#sendPeer`; `DeliveryRecorder`; claim service | Message row first; delivery `messages.id:session`; insert best-effort | Message + `message.created` in one `bus.transaction`; delivery insert after commit, before prompt; claim before prompt | Insert failure logs, send proceeds; reconcile creates the missing row; no second prompt | Insert throws; send succeeds; reconcile creates `accepted`/`outcome_unknown`; no re-prompt | New `DeliveryRecorder` and claim port |
| 2 | Chat `#sendFromAuthority`; `DeliveryRecorder`; D3 idempotency | Message row first, `delivery_state=0`; key `messages.id:session`; client id persisted when supplied | Same; prompt outside every transaction; duplicate check before save | Failed prompt leaves a visible message and `failed` delivery; duplicate returns existing | Prompt failure; duplicate/conflict; message and delivery visible | Same port; authority order and idempotency change |
| 3 | Worker; message/delivery repositories | Message row; missing delivery | Reconcile in short transactions; no prompt for missing accepted | Restart creates per-recipient rows (1 -> accepted, 2 -> dead, 3 -> outcome_unknown, 0 -> outcome_unknown) | Crash after message; restart; one row per recipient; no re-prompt | Existing store + new repository |
| 4 | Worker | Delivery `created`; claim `sending` with lease | Claim in a short transaction; prompt outside; result after | Restart claims `created` once; lease expiry -> `outcome_unknown` | Crash between delivery and prompt; one prompt | Claim service; no new external interface |
| 5 | Worker; agent rules; task board | One delivery row; `attempts` increments; `sending` -> `outcome_unknown` on crash | Prompt outside; result update after; no exactly-once claim | Duplicate prompt possible; delivery records unknown; agent acts only if the task is still theirs and unclaimed | Two prompts; one delivery; one work start under CAS; no exactly-once claim | No stable delivery id; no receiver transport dedup |
| 6 | Chat/worker | Commits separate from HTTP | No SQLite transaction, no `bus.transaction`, no write lock during HTTP | Slow prompt does not hold the DB lock | Slow fake prompt + concurrent DB write; both complete | Existing ports |
| 7 | Test suite | Fixtures | Test harness | Simulated crashes | The 60-test gate in section 10.1 | Test-only fakes |
| 8 | Read API/events | All states, claim fields, `outcome_unknown`, `dead`, `correlation_state`, per-axis confidence | Read-only | State survives restart; failed/unknown/ambiguous rows visible | Route and event tests | New read API/event |

### 3.2 Criterion 5

At-least-once is the contract. A crash after the prompt and before the result can produce a second
identical prompt. The system does not claim exactly-once.

Three protections, kept separate:

1. **Delivery identity.** `delivery_key` is unique per message+prompted session, so a retry updates
   the same row. It prevents a second delivery record, not a second prompt.
2. **Receiver-side deduplication.** There is no stable delivery id in the prompt text, so the agent
   cannot dedupe by a transport id. Two identical prompts may reach the session; the delivery records
   `attempts` and `outcome_unknown`; it does not pretend the second prompt did not happen.
3. **Logical work idempotency.** The task board is the work lock: a claim is the CAS
   `To do -> On-going` with `expected_status`; a second agent gets `409 status_conflict`; the rules
   say act only when the task is still theirs and unclaimed. Task ownership checks are not transport
   deduplication; they protect against duplicate work.

A duplicate prompt can still cause side effects before a claim: peer reports, task comments, file
reads/writes, external calls. Non-task messages have no CAS. The only protections are claim-first and
agent judgment; the manager records the duplicate and never claims exactly-once.

## 4. Migration 0010

One additive migration, applied after `0009`, numbered `0010` in the recommended sequence.

Contents:

- `coordination_deliveries`: `delivery_key`, `message_id` FK, sender/recipient/recipient_session
  (nullable), `channel`, `project`, `task_id`, `task_title`, `round`, `kind`, `correlation_key`,
  `correlation_state`, `correlation_confidence`, `transport_state`, `transport_confidence`,
  `processing_state`, `processing_confidence`, `ack_state`, `ack_confidence`, `claimed_at`,
  `claimed_by`, `lease_expires_at`, `last_attempt_at`, `attempt_generation`,
  `artifact_path`/`artifact_version` (reserved for P1), `attempts`, `next_attempt_at`, `last_error`,
  `dead_cause`, timestamps.
- `transport_state` CHECK: `created|sending|accepted|inbox|failed|outcome_unknown|expired|cancelled|
  superseded|dead`. `dead` is a state, not a flag. `dead_cause IN ('attempt_cap','human_no_evidence')`
  when the state is `dead`, otherwise NULL; the API exposes it.
- `coordination_delivery_attempts`: one row per claim across generations, `UNIQUE(delivery_id,
  generation, attempt_no)`, result including `stale` (an old-generation update was refused and
  updated the existing attempt row; no new row is inserted).
- `coordination_delivery_resolutions`: one row per successful resolve or requeue: actor, actor kind,
  authorization, evidence source/reference, reason, previous/resulting state, generation, timestamp.
  Invalid resolve pairs write no row.
- `coordination_rounds`: `task_id NOT NULL` FK `ON DELETE CASCADE`; `UNIQUE(task_id, round)`;
  reviewers JSON; empty in P0.
- `coordination_escalations`: empty in P0; used in P1; `subject_kind` includes `round`.
- `role_permissions`: **INSERT** one `system` row with `read` and `comment` in 0010. This is not the
  empty-only application seed used by Phase 1; test against an existing roles table.
- No `agent_activity`; G1 defers it to P3 (`0013`).
- No change to `0009`, `tasks`, `task_dependencies`, `registered_projects`, `messages` columns.
- Reserved, no P0 producer: `notice` kind, `superseded` state, `artifact_path`/`artifact_version`.
- No down migration; rollback is a restore.

Code changes outside 0010:

- `Caller.kind` gains `system`; `roleOfCaller`/`capabilitiesOf` handle it through the role.
- `requireProjectAccess` treats `system` as global.
- `KNOWN_ROLES` includes `system`.
- `/api/settings/roles` refuses `system` (`immutable_role`), like `human`.
- The web settings matrix hides or disables `system`.
- The chat's authority path persists the supplied client `messageId` and returns the duplicate result.
- The chat's `messages.delivery_state` becomes the 0/1/2/3 projection of recipient deliveries
  (`expired` counts as success; `1` is sticky; mixed terminal is `3`; consumers use per-recipient
  rows). The `/api/messages` contract documents `3` and that `0`/`3` is not a waiting send.
- The chat `#sendPeer` duplicate path keeps its response shape but decides `sent`/`skipped` from the
  per-recipient delivery rows, not `existing.deliveryState === 1`.
- The resolve service enforces the allowed `(resolution, evidence_source)` matrix before any state
  change; invalid pairs return `400 validation_error` and write no resolution row.
- An unresolved `outcome_unknown` is exposed with `unknown_since`, `age_ms` and `needs_attention`
  after `UNKNOWN_AGING_MS`; the UI labels it unknown, never waiting.

## 5. Implementation sequence and dependencies

```
P0.0 PASS - session-row exact; live event body unverified (D4)
  -> P0.1 migration 0010 + repositories + claim service
  -> P0.2 DeliveryRecorder + authority save/idempotency + peer path
  -> P0.3 live event-body gate + observation/correlation
  -> P0.4 worker claim/lease + per-delivery reconcile + outcome_unknown resolution/dead
  -> P0.5 read API + events + requeue + resolve
  -> P0.6 60-test gate + dark rollout
```

| Step | Deliverable | Depends on | Done when |
|---|---|---|---|
| P0.1 | Migration, repositories, claim service | P0.0; G0 | A copy migrates; counts unchanged; unique key and claim hold under a race; existing roles preserved |
| P0.2 | Recorder, authority save/idempotency, peer path | P0.1 | Insert failure never fails a send; duplicate/conflict authority returns correctly; authority failure visible |
| P0.3 | Event-body gate, observation, correlation | P0.2 | A live event body is captured; one pending match is `matched`; multiple are `ambiguous` |
| P0.4 | Worker claim/lease, reconcile, expiry, resolution, dead | P0.2, P0.3 | Two workers prompt once; lease expiry -> `outcome_unknown`; resolution branches audited; missing rows reconstructed; no re-prompt of accepted |
| P0.5 | Read APIs, events, requeue, resolve | P0.4 | Scoping, `claim_active`, `no_archived_message`, `no_longer_reachable`, resolution authorization/reason, confidence fields |
| P0.6 | Tests and dark rollout | P0.5 | 60-test gate green; D46 re-run; recording only; no notices |

## 6. State model and transitions

### 6.1 Transport states

| State | Meaning | Retry |
|---|---|---|
| `created` | Persisted, not claimed | Automatic claim |
| `sending` | Worker claimed; prompt may be in flight | No concurrent claim; lease expiry -> `outcome_unknown` |
| `accepted` | OpenCode 2xx | No; wait for inbox/ack |
| `inbox` | Exact inbox event | No |
| `failed` | Definitive prompt refusal | One automatic retry if `attempts < 2`; at the cap, `dead` with `dead_cause = attempt_cap` |
| `outcome_unknown` | Prompt may have landed; result not persisted or lease expired | Never automatic; the allowed matrix resolves it to `inbox` (exact event), `accepted` (session row), `failed` (definitive refusal, one retry while `attempts < 2`), `dead` (human no-evidence with reason), or leaves it unknown; human requeue is separate |
| `expired` | No inbox within the window | No automatic; human requeue; late inbox can move to `inbox` |
| `cancelled` | Withdrawn (task deleted, agent removed, unresolved) | No |
| `superseded` | Replaced (reserved; P1 producer) | No |
| `dead` | Automatic attempt cap (`attempt_cap`) or human no-evidence adjudication (`human_no_evidence`); explicit human recovery required | Human requeue only |

Processing and acknowledgement remain separate axes: `processing` is `none/started/ended` (estimated);
`ack` is `not_required/pending/acked/rejected` (reported).

### 6.2 Transitions and claim

- `created -> sending` by atomic conditional update; set `claimed_at`, `claimed_by`,
  `lease_expires_at`, `last_attempt_at`; increment `attempts`. The update carries
  `attempt_generation`.
- `sending -> accepted` on 2xx; `sending -> failed` on definitive refusal;
  `sending -> outcome_unknown` on lease expiry/crash/result not persisted.
- `failed -> created` once if the refusal is definitive and `attempts < 2`, with the update scoped by
  `attempt_generation`; otherwise `failed -> dead` with `dead_cause = attempt_cap`.
- `accepted -> inbox` on exact event; `accepted -> expired` on timeout; `expired -> inbox` on a late
  exact event.
- `outcome_unknown -> inbox` on an exact matching live inbox event through the audited resolve; never
  prompted again.
- `outcome_unknown -> accepted` on an audited `session_row` resolution with `resolution=accepted`;
  never prompted again.
- `outcome_unknown -> failed` on a persisted definitive refusal; the failed one-retry rule applies if
  `attempts < 2`, otherwise `dead` with `dead_cause = attempt_cap`.
- `outcome_unknown -> dead` only by an authorized human with a mandatory reason after investigation,
  with `dead_cause = human_no_evidence`; no evidence, a lease expiry, or an unanswered window keeps
  it `outcome_unknown`.
- `outcome_unknown -> created` only by explicit human requeue (duplicate risk).
- `dead -> created` only by human requeue; requeue is allowed from `dead`, `outcome_unknown`, `expired`
  or `failed`, clears the claim/lease and `dead_cause`, increments `attempt_generation`, resets the
  current generation's attempt count, preserves the attempt history and is not blocked by the
  automatic cap.
- `cancelled`/`superseded` terminal; archive is `created -> accepted` with no `sending`.
- An expired `sending` lease is moved to `outcome_unknown` by the sweeper; it is **never** moved to
  `created`. The sweeper's update carries the generation, so an old lease cannot touch a requeued row.
- Worker and API outcomes are separate: a worker whose conditional claim updates zero rows skips
  silently; `409 claim_active` is the API answer when a human requeue conflicts with a live `sending`.

### 6.3 Resolution, dead causes and attempt generations

- `POST /api/coordination/deliveries/:id/resolve` is the human HTTP route; the observation consumer
  and the worker use the same service with actor `system` and authorization `automatic` for a late
  exact inbox event or a late persisted refusal. Body:
  `{ resolution: accepted, failed, dead or unknown; evidence_source; evidence_ref; reason; authorization }`.
- Evidence: `inbox_event` (live exact event); `session_row` (exact OpenCode user row, manual until the
  P0.3 event-body gate opens); `port_refusal` (persisted definitive error); `human_investigation` and
  `no_evidence` (manual, reason required). A normalized match is `matched_normalized`.
- **Allowed matrix** (all other pairs invalid):

| Resolution | Evidence source | Resulting state | Confidence | Authorization | Prompt |
|---|---|---|---|---|---|
| `accepted` | `inbox_event` | `inbox` | observed | human; system/automatic for a late exact event | prohibited |
| `accepted` | `session_row` | `accepted` | estimated | human | prohibited |
| `failed` | `port_refusal` | `failed`; at the cap, `dead` with `dead_cause = attempt_cap` | observed | human; system/automatic for a late persisted refusal | one retry only while `attempts < 2` |
| `dead` | `no_evidence` | `dead` with `dead_cause = human_no_evidence` | estimated (decision recorded) | human only, mandatory reason | prohibited |
| `unknown` | `human_investigation` | `outcome_unknown` | estimated | human, mandatory reason | prohibited |
| `unknown` | `no_evidence` | `outcome_unknown` | estimated | human, mandatory reason | prohibited |

- **Invalid pairs:** every other pair returns `400 validation_error` before any state change,
  including `accepted + no_evidence`, `accepted + port_refusal`, `failed + inbox_event`,
  `failed + no_evidence`, `dead + inbox_event`, `dead + session_row`, `dead + port_refusal`,
  `dead + human_investigation`, `unknown + inbox_event`, `unknown + session_row` and
  `unknown + port_refusal`. No delivery state, claim, lease, generation or successful resolution row
  changes; the error is logged.
- **Audit:** a valid resolution writes `coordination_delivery_resolutions` with actor, actor kind,
  authorization, timestamp, evidence source/reference, reason, previous/resulting state and
  generation. Exact live inbox evidence sets `inbox` (observed); a `session_row` accepted resolution
  sets `accepted` (estimated); a definitive refusal may trigger the one retry; no evidence stays
  unknown unless a human marks dead with a reason. A `requeue` row records the requeue with actor,
  reason, timestamp, previous/resulting state and the new generation.
- **Dead causes:** `attempt_cap` on the automatic `failed -> dead` cap; `human_no_evidence` on the
  human resolution. The dead branch uses `evidence_source = no_evidence`; the investigation is in the
  mandatory reason, so `dead + human_investigation` is invalid. Both causes are exposed by the API and
  remain distinguishable in the audit; `dead` is never a synonym for unknown.
- **Stale attempts:** an old-generation update that affects zero rows updates the existing
  `coordination_delivery_attempts` row for `(delivery_id, generation, attempt_no)` to `stale`; it
  never inserts a new row. If that attempt row is missing, the event is logged and no row is created,
  so the unique constraint holds.
- **Unknown aging:** an unresolved `outcome_unknown` projects `0`, is exposed with `unknown_since`,
  `age_ms` and `needs_attention` after `UNKNOWN_AGING_MS`, and is labelled unknown, never waiting; it
  is never auto-retried.
- If the key could match more than one pending or unknown delivery, the result stays `ambiguous`,
  advances nothing and requires a human decision.

## 7. Retry ownership and reconciliation

- The coordination worker is the only retry owner. The chat's startup reconcile is folded into it.
- Reconcile per recipient delivery, not per message:
  1. Find messages with missing recipient delivery rows regardless of `messages.delivery_state`.
  2. Reconstruct: message state 1 -> `accepted` (no prompt); 2 -> `dead`; 3 -> `outcome_unknown`
     (missing row may be either side of the partial result); 0 -> `outcome_unknown` (no automatic
     prompt); archive -> `accepted` with no session; unresolved recipient -> `cancelled`.
  3. Never regress `accepted`/`inbox` to `created`; never re-prompt an accepted recipient.
  4. Concurrent reconcilers use the unique key and insert-or-ignore; one row wins.
  5. Derive `messages.delivery_state` with the 0/1/2/3 projection: `1` all intended deliveries are
     success (`accepted`/`inbox`/`expired`, or archive accepted) and sticky; `2` all terminal
     non-success (`failed`/`dead`/`cancelled`/`superseded`); `3` terminal with at least one success
     and at least one non-success; `0` any pending/in-progress/unknown, or a mix with one. Zero
     intended deliveries -> `2` with reason `no_intended_recipients`.
  6. A partial fan-out being retried projects `0` until all recipients are terminal; an accepted
     recipient is never re-prompted; `expired` never demotes a `1`.
  7. Reconciliation never creates a second row for a requeued delivery; the generation fences an old
     worker.
- The 0/3 -> `outcome_unknown` mapping is stricter than 0 -> `created`: a message marked 0 or 3 may
  already have prompted some recipients; an uncertain attempt is not automatically safe to retry.
- An unresolved `outcome_unknown` projects `0`, is labelled unknown (never waiting), exposes
  `unknown_since`, `age_ms` and `needs_attention` after `UNKNOWN_AGING_MS`, and is never auto-retried.
- `dead` carries `dead_cause`: `attempt_cap` for the automatic cap, `human_no_evidence` for the human
  adjudication; the API and audit keep the causes distinct.
- Requeue: from `dead`, `outcome_unknown`, `expired` or `failed`; active `sending` -> `409
  claim_active`; `accepted`/`inbox` -> `409 not_requeueable`; null message -> `409
  no_archived_message`; no longer reachable -> `409 no_longer_reachable`. A requeue clears
  `claimed_at`/`claimed_by`/`lease_expires_at`/`dead_cause`, increments the generation, resets that
  generation's attempts, and writes the audit row.
- `outcome_unknown` is never auto-retried. The audited resolve is the only automatic path (to
  accepted/inbox, or to failed with the one-retry rule); no evidence stays unknown; dead requires an
  authorized human reason.
- The chat `#sendPeer` duplicate path keeps its response shape but decides `sent`/`skipped` from the
  per-recipient delivery rows, not `existing.deliveryState === 1`; a mixed peer fan-out retry is a
  required test.

## 8. Authority and peer send behavior (D3)

| Path | Message row | Client `messageId` | Delivery key | Duplicate / failure |
|---|---|---|---|---|
| Authority | Saved before prompt; `delivery_state=0` | Optional; persisted with `(message_id, sender)` uniqueness | `messages.id:session` | Same body/recipients -> return existing, no prompt; conflict -> `409 idempotency_conflict`; concurrent -> unique race returns existing; retry after partial -> existing; no id -> new message |
| Peer | Saved before prompt; `delivery_state=0` | Required `msg_...`; sender-scoped uniqueness | `messages.id:session` | Retry returns existing; no second prompt |
| Archive | One row; no prompt | Stored on the message | `messages.id:archive` | No delivery attempt; `accepted` at archive |
| Notice | No chat row; not enabled | None | `notice:<uuid>` | Reserved |

The authority response carries `messageId` and `duplicate` in addition to `sent`/`skipped`. The peer
response shape is preserved; its recipient-level `sent`/`skipped` decision comes from the
per-recipient delivery rows, not `existing.deliveryState === 1`.

## 9. Failure handling and observability

| Failure | State | Visibility |
|---|---|---|
| Delivery insert fails | Message survives; delivery missing | Log; per-delivery reconcile; API shows the row |
| Prompt refused | `failed` | Delivery API; event |
| Prompt hangs | `sending` with lease | Lease expiry -> `outcome_unknown` |
| Inbox never observed | `expired` (inferred), not `failed` | Confidence `estimated` |
| Duplicate body | `ambiguous`; no delivery advanced | Correlation state; coordinator alert |
| Crash after prompt, before result | `sending` -> `outcome_unknown` on lease | `attempts`, `last_error`; no auto retry; an audited resolve or human requeue is required |
| Dead after attempt cap | `dead` with `dead_cause=attempt_cap` | Human requeue |
| Definitive refusal after uncertainty | `outcome_unknown -> failed` | One retry if `attempts < 2`; audit row; at the cap, `dead_cause=attempt_cap` |
| No evidence after investigation | `outcome_unknown` stays, or human `dead` with `dead_cause=human_no_evidence` and a reason | Audit row; no automatic `failed` |
| Invalid resolve pair | No state change | `400 validation_error`; no resolution row |
| Unknown past the aging window | Still `outcome_unknown`, projected `0` | `unknown_since`, `age_ms`, `needs_attention`; labelled unknown, never waiting |
| Ambiguous inbox evidence | `ambiguous`; no delivery advanced | Correlation state; human resolution; no auto-advance past the window |
| Task deleted | `task_id` null; title snapshot; `cancelled` | Delivery readable |
| Recipient removed | `cancelled`; no dispatch | Escalation/record |

Events:

- `message.delivery` for session/notice prompt attempts; `messageId = messages.id`.
- Archive-only deliveries emit `coordination.delivery_changed` with `channel=archive`, state
  `accepted`; no `message.delivery`.
- `coordination.delivery_changed`, `coordination.delivery_resolved`,
  `coordination.delivery_requeued`, `coordination.ack_recorded`, `coordination.round_changed`,
  `coordination.escalated` (P1 for rounds/acks/escalations).

APIs: `/api/coordination/deliveries`, `/deliveries/:id`, `/deliveries/:id/requeue`,
`/deliveries/:id/resolve`, `/activity`, `/acks`, `/rounds`, `/eligibility`, `/feed`. No message bodies
in coordination tables or events. Plain message rows (`project=null`) are scoped by
sender/recipient; task-bound rows by project. Delivery rows expose `dead_cause`, `unknown_since`,
`age_ms` and `needs_attention`. `GET /api/messages` exposes `delivery_state` 0/1/2/3 and documents
that `0`/`3` is a summary, not a waiting send; per-recipient rows are authoritative.

## 10. Acceptance tests and gates

### 10.1 The 60-test gate

| # | Test | Assertions |
|---|---|---|
| 1 | Concurrent workers on one `created` delivery | One claim; one prompt; one delivery row; the loser updates zero rows and skips silently (no `409`) |
| 2 | Concurrent startup reconciles | One row; one prompt; no state regression; no duplicate |
| 3 | Duplicate peer submission with same `messageId` | One message row; one delivery; one prompt; second returns the stored result |
| 4 | Delivery insert failure with successful prompt | Reconcile creates `accepted`; no second prompt; row visible |
| 5 | Crash before message persistence | No message; no delivery; no false acknowledgement |
| 6 | Crash after message, before delivery | Reconcile creates per-recipient rows: 1 -> accepted, 2 -> dead, 3 -> outcome_unknown, 0 -> outcome_unknown; no prompt for accepted/unknown |
| 7 | Crash after delivery, before prompt | One prompt; `attempts` and the attempt generation recorded |
| 8 | Crash after prompt, before result | `sending` -> `outcome_unknown`; no auto retry; one explicit requeue later; duplicate recorded |
| 9 | Crash during correlation | Stays `accepted`; late exact event -> `inbox` or expiry; no false match, no false `failed` |
| 10 | Crash during reconciliation | Restart completes; one delivery; one prompt; no partial row, no duplicate |
| 11 | Human requeue racing the worker | One prompt; active claim -> `409 claim_active`; requeue clears claim/lease and starts a new generation |
| 12 | Peer and authority send failures | Peer recipient skipped and visible; authority message archived and `failed`; no message loss |
| 13 | No SQLite transaction during HTTP | Slow fake prompt + concurrent DB write; both complete; no lock timeout |
| 14 | Duplicate-session recipients | One prompt; one delivery; defined identity; no lost row |
| 15 | Authority retry with same client `messageId` (sequential) | Duplicate returns existing; one message/delivery; no second prompt; conflict `409` |
| 16 | P0.0 live event-body capture | Exact matcher runs on a live `session.inbox.enqueued` payload, not the session row; PASS/FAIL recorded; the gate stays closed until it passes |
| 17 | Authority success projection | `delivery_state = 1` when all recipient deliveries are accepted/inbox/expired; no re-scan and no re-prompt |
| 18 | Concurrent authority duplicate | Same id and body at once: one message row, one delivery set, one prompt; both callers receive the same `messageId` and per-recipient states; the loser returns the existing message |
| 19 | Conflicting authority content | Same client id, different body or recipients -> `409 idempotency_conflict`; no new message, delivery or prompt |
| 20 | Authority retry after a partial fan-out | Returns the existing message; only the outstanding delivery is prompted; the accepted recipient is not re-prompted |
| 21 | Mixed terminal projection | Accepted + failed/dead in one message -> `delivery_state = 3` (never `0`); per-delivery states correct; the peer retry uses per-recipient rows and does not report the accepted recipient as skipped |
| 22 | Full projection matrix | All success -> 1; all terminal non-success -> 2; mixed terminal -> 3; any pending/unknown -> 0; zero intended recipients -> 2 with reason; archive-only -> 1 |
| 23 | Accepted -> expired non-regression | A message that was `1` stays `1`; the delivery row is `expired`; `accepted_at`/`expires_at` recorded; no re-prompt |
| 24 | Cancelled, superseded and archive-only projection | Terminal non-success -> 2 or mixed 3; an already-`1` message is not demoted; archive-only is success and emits `coordination.delivery_changed`, not `message.delivery` |
| 25 | `outcome_unknown` exact inbox resolution | Live exact inbox evidence -> `inbox` (observed), not `accepted`; no prompt; resolution row records actor, authorization, evidence, reason, previous/resulting state, generation |
| 26 | `outcome_unknown` definitive refusal (human) | Resolve with a persisted definitive refusal -> `failed`; one automatic retry if `attempts < 2`; at the cap, `dead` with `dead_cause=attempt_cap`; audit row records the evidence |
| 27 | `outcome_unknown` no evidence and human `dead` | Insufficient/ambiguous evidence stays `outcome_unknown`; a human `dead` requires authorization, `no_evidence` and a mandatory reason, and sets `dead_cause=human_no_evidence`; no automatic retry |
| 28 | Ambiguous correlation and recovered ambiguity | Two identical pending matches -> `ambiguous`, no delivery advanced; a recovered row is not matched if another pending/unknown row shares the key; a human decision is required |
| 29 | Worker no-row vs API `claim_active` | The worker's claim race updates zero rows and skips without an error; the API returns `409 claim_active` only for a live `sending`; the two paths are asserted separately |
| 30 | Human requeue after the automatic cap | Requeue from `dead`/`outcome_unknown`/`expired`/`failed` is allowed after the cap; `attempt_generation` increments; `claimed_at`/`claimed_by`/`lease_expires_at` cleared; current-generation `attempts` reset; attempt history and the requeue audit row preserved |
| 31 | New generation fences stale workers | An old-generation claim/result update affects zero rows and is recorded `stale`; an old lease is ignored by the sweeper; the new generation's state is never overwritten; reconciliation does not create a duplicate row |
| 32 | In-P0 Architecture section 18 rows | Every row in P0 scope is exercised; Activity, Resolver and Dispatcher are named deferred, not claimed |
| 33 | Session-row accepted resolution | `outcome_unknown + accepted + session_row` -> `accepted`, estimated confidence, actor human, audit row, no prompt |
| 34 | Automatic late exact inbox | The observation consumer sees a late exact `inbox_event` for `outcome_unknown` -> `inbox`, observed, actor system/authorization automatic, audit row, no prompt |
| 35 | Automatic late persisted refusal | The worker sees a late persisted `port_refusal` -> `failed`, actor system/automatic, audit row; one retry if `attempts < 2`, otherwise `dead` with `dead_cause=attempt_cap`; no duplicate prompt |
| 36 | Bare lease expiry without a crash | A `sending` row with an expired lease and no result -> `outcome_unknown`; never `created` or `failed`; no prompt; only a later resolve/requeue leaves it |
| 37 | Ambiguous correlation remains unresolved | After the ambiguity window, no delivery is advanced, no auto-resolution occurs and the escalation signal remains; a human decision is required |
| 38 | Resolve by non-human | `403 human_only`; no state, claim/lease, generation or audit change |
| 39 | Resolve with a missing reason | `400 validation_error`; no state, claim/lease, generation or audit change |
| 40 | Invalid resolution/evidence pairs | Every invalid pair (`accepted+no_evidence`, `accepted+port_refusal`, `failed+inbox_event`, `failed+no_evidence`, `dead+inbox_event`, `dead+session_row`, `dead+port_refusal`, `dead+human_investigation`, `unknown+inbox_event`, `unknown+session_row`, `unknown+port_refusal`) -> `400 validation_error`; no state mutation; no successful resolution row |
| 41 | Requeue by non-human | `403 human_only`; no state, claim/lease, generation or audit change |
| 42 | Requeue an archived message | `409 no_archived_message`; no state, claim/lease, generation or audit change |
| 43 | Requeue an unreachable recipient | `409 no_longer_reachable`; no state, claim/lease, generation or audit change |
| 44 | Requeue a non-requeueable state | `accepted`/`inbox`/`created`/`cancelled`/`superseded` -> `409 not_requeueable` as applicable; no change |
| 45 | Requeue with an active claim | Live `sending` -> `409 claim_active`; no change |
| 46 | Refusal invariance | Every refusal in tests 38-45 leaves delivery state, claim/lease, generation and audit history unchanged; only documented refusals with their own audit are exempt |
| 47 | Batch/FIFO behind one long turn | N deliveries accepted while the recipient is busy: pending count rises, no unnecessary retry, inbox flushes FIFO, none lost, no duplicate prompt |
| 48 | Baseline measurement | `accepted_at` and `inbox_at` recorded; a lost observation gives unknown latency, not zero; p50, p95 and max computed against the documented 5 s / 525 s baseline |
| 49 | P0.1 system role | `system` has `read` and `comment` only; settings immutable; assign, move, create and approve are refused |
| 50 | P0.1 CHECK constraints | Invalid `transport_state`, `channel`, `processing_state`, `ack_state`, `correlation_state` and `dead_cause` inserts fail; required NOT NULLs hold |
| 51 | P0.1 archive rows | Archive deliveries allow a null session/key, use `messages.id:archive`, produce no prompt and emit `coordination.delivery_changed` |
| 52 | P0.1 rounds | `coordination_rounds.task_id` is NOT NULL; `UNIQUE(task_id, round)`; task delete cascades |
| 53 | P0.1 migration parity | A copy migrates cleanly; counts unchanged; existing roles preserved; the `system` seat is inserted once |
| 54 | P0.1 delivery key and claim race | The unique `delivery_key` holds under concurrent insert; the claim race picks one worker; task delete sets `task_id` NULL |
| 55 | Peer mixed retry | A peer fan-out with one accepted and one failed recipient, retried with the same `messageId`, reports the accepted recipient as accepted and the failed one as skipped from per-recipient rows; the aggregate `3` does not make all recipients skipped; no re-prompt |
| 56 | Unknown aging | An unresolved `outcome_unknown` projects `0`, exposes `unknown_since`/`age_ms`, sets `needs_attention` after `UNKNOWN_AGING_MS`, is labelled unknown (never waiting) and is never auto-retried |
| 57 | Stale attempt row | An old-generation update updates the existing `(delivery_id, generation, attempt_no)` row to `stale`; no new row is inserted; the unique constraint holds; an old lease is ignored |
| 58 | Failed retry vs human requeue | The automatic `failed -> created` retry carries `attempt_generation`; a human requeue from `failed` races it; one new attempt wins, the loser is fenced, no double prompt |
| 59 | Dead causes | The automatic cap sets `dead_cause=attempt_cap`; the human no-evidence decision sets `dead_cause=human_no_evidence`; the API and audit distinguish them; neither is treated as unknown |
| 60 | Message wire contract | `/api/messages` returns `delivery_state` 0/1/2/3; the schema and consumers accept `3`; per-recipient rows are authoritative; `0`/`3` is not a waiting send |

Each implementation acceptance test asserts database state, prompt count, delivery record count,
work-start count where applicable, no state regression, whether duplicate work started, whether both
concurrent callers got consistent results, and whether resolution/retry acted only on the intended
recipient. HTTP status codes alone are insufficient. Tests 49-54 are the P0.1 repository evidence and
are numbered gate items, not an umbrella claim. The D46 baseline (76 files / 603 tests) is re-run
during implementation; the count is not current verification.

The dark rollout (recording only, no notices, no assignment) is a separate operational step. It
cannot substitute for any numbered test, and the incident replay is test 47, not a rollout-only
activity.

### 10.2 Coverage of the 18 architecture test rows

| Architecture row (section 18) | Covered by |
|---|---|
| Domain | 6, 8, 26, 32, 33, 35, 36, 50, 59 |
| Matcher | 9, 16, 25, 28, 34, 37 |
| Batch | 47 |
| Activity | Deferred to P3; not in P0 |
| Resolver | Deferred to P2; not in P0 |
| Dispatcher | Deferred to P2; no notices in P0 |
| Concurrency | 1, 2, 11, 18, 29, 30, 31, 54, 57, 58 |
| Reconciliation | 2, 6, 10, 31, 36 |
| Projection | 17, 21, 22, 23, 24, 56, 60 |
| Authority | 15, 18, 19, 20, 35 |
| Delivery identity | 3, 14, 51 |
| Sweeper | 8, 23, 31, 36, 57 |
| Repository | 49, 50, 51, 52, 53, 54 |
| Routes | 11, 27, 29, 30, 38, 39, 40, 41, 42, 43, 44, 45, 46 |
| Recovery | 5-10, 31, 33, 34, 35, 36, 57, 58 |
| Baseline | 48 |
| Regression | D46 re-run; 4 and 12 (a send still succeeds when coordination is absent or throws) |
| Contract | 9, 16, 24, 25, 34, 60; `coordination.delivery_resolved` and `coordination.delivery_requeued` in 33, 34, 35, 58 |

Every row has a traceable test reference or an explicit deferred status. Activity, Resolver and
Dispatcher are deferred and are not claimed as P0 evidence. Tests 1-60 are implementation acceptance
tests; the dark rollout is a separate step.

### 10.3 Gates

- P0.0 session-row exact; live event body still pending for P0.3.
- D1-D7 applied; no contradictory state, resolution, generation or projection definitions.
- Migration parity on a copy; backup before apply.
- The 60-test gate green; both typechecks clean; D46 suite re-run.
- Dark rollout: recording only; no notices; no assignment; no send behavior change except the
  authority save-before-prompt, D3 authority idempotency and the peer retry source.
- Human review of the diff and evidence before any commit.

## 11. Rollback and backup

1. Stop the single lobby instance (supervisor) before the migration.
2. Copy `.data/dev.db` to a timestamped backup; verify the copy.
3. Apply `0010`; run the parity, claim and smoke tests.
4. If anything fails, restore the backup and the prior code; there is no down migration.
5. The new tables and the `system` seat are additive; a restore removes them with the database state.
6. Do not delete the backup until the human accepts the rollout.

## 12. Correction matrix

| Finding | Resolution | Document section |
|---|---|---|
| A1 delivery key recipient identity | D2: per prompted session; duplicate registry entries sharing a session produce one prompt and one delivery; regression test; reconsider only if resolution changes | Architecture 6.3.1; this doc 2, 10 |
| A2 authority idempotency | D3: persist authority client id with sender-scoped uniqueness; duplicate/conflict/retry semantics; no id means a new message | Architecture 6.3.2; this doc 8 |
| A3 P0.0 event body | D4: `PASS - session-row exact; live event body unverified`; P0.3 event-body gate closed until a live event body/test | Architecture 6.2; P0 preflight 8; roadmap P0.0/P0.3 |
| B1 message-level reconcile | Per-delivery reconcile; missing rows regardless of message state; no re-prompt; projection | Architecture 6.3.4; this doc 7 |
| B2 no claim/lease | D1: atomic claim with `claimed_at`/`claimed_by`/`lease_expires_at`; lease expiry -> `outcome_unknown`; requeue conflict | Architecture 6.1.1; this doc 6 |
| C1 no in-progress/unknown states | `sending`, `outcome_unknown`, `dead`; six crash points; tests | Architecture 6.1; this doc 6, 10 |
| D1 duplicate side effects | Enumerated: reports, comments, reads/writes, external calls; task CAS only for claims; non-task messages unprotected | Architecture 6.3.5; rules 3/5 |
| A4 recorder context | `project`, `kind`, `taskId` in the recorder; project-null scoping by sender/recipient | Architecture 5.2; this doc 2, 9 |
| A5 archive event | Archive emits `coordination.delivery_changed`, not `message.delivery` | Architecture 13; this doc 9 |
| B3 `delivery_state` 2 divergence | Projection rules: 1 all success (sticky), 2 all terminal non-success, 0 pending/unknown, 3 terminal partial; expired counts as success | Architecture 6.3.4; this doc 7 |
| E1 P0.6 wording | "No send behaviour change except authority save-before-prompt and D3 idempotency" | Roadmap P0.6 |
| E2 system seat code | 0010 INSERT plus Caller.kind/roleOfCaller/requireProjectAccess/KNOWN_ROLES/settings/web changes; immutability | Architecture 11.2; this doc 4 |
| E3 transport CHECK/reserved | Full `transport_state` CHECK; notice/superseded/artifact fields reserved | Architecture 11.1; this doc 4 |
| N1 duplicate side effects | Same as D1; rules updated | Rules 3/5 |
| N2 system seat seed | 0010 data INSERT, not the empty-only seed; test existing roles | Architecture 11.3; this doc 4 |
| N3 rounds.task_id | `task_id NOT NULL`; `UNIQUE(task_id, round)`; cascade | Architecture 11.1; this doc 4 |
| N4 crash matrix | Six points cited in the 60-test gate | Architecture 18; this doc 10 |
| B4/F1 missing tests | The 60-test gate; D46 re-run | This doc 10 |
| P1 legacy projection | D5: 0/1/2/3; 1 sticky; mixed terminal 3; expired success; consumers use per-recipient rows; matrix tests 21-24 | Architecture 6.3.4; this doc 7, 10 |
| P2 outcome_unknown recovery | D6: audited resolve; exact inbox -> inbox (observed); session_row -> accepted (estimated); definitive refusal -> failed + one retry; no evidence -> dead only by human reason; ambiguous stays unknown; lease expiry stays unknown | Architecture 6.3.6; this doc 6.3, 10 (25-27, 33-37) |
| P3 test gate | The 60-test gate plus the 18-row coverage table; every row traced or explicitly deferred | This doc 10.1-10.2 |
| P4 authority proof | Tests 15, 18, 19, 20: concurrent duplicate, both callers, conflicting content, partial retry | Architecture 6.3.2; this doc 10 |
| P5 not-attempted vs unknown | Documented deliberate collapse; conservative no-auto-prompt; human recovery cost; no speculative state | Architecture 6.3.4; this doc 7 |
| P6 worker claim vs API | Separate outcomes and tests (test 29) | Architecture 6.3.3; this doc 6.2, 10 |
| P7 D4 event body | Gate closed; test 16 is the gate; no claim it passed | P0 preflight 8; this doc 10 |
| P8 cancelled/archive projection | Cancelled/superseded are terminal non-success; archive-only success; sticky 1 not demoted; test 24 | Architecture 6.3.4; this doc 7, 10 |
| P9 recovered inbox ambiguity | Same ambiguity rule in the audited resolution; tests 28 and 37 | Architecture 6.2/6.3.6; this doc 6.3, 10 |
| P10 single-instance lock | Operational safeguard, not a tested P0 precondition; atomic claim is the tested mechanism | Architecture 6.1.1/6.3.3; roadmap P0.4 |
| P11 index name | Verified in `schema.ts`: `idx_msg_message_id` on `(message_id, sender)`; migration 0006 creates it | Architecture 6.3.2 |
| P12 requeue attempts | D7: requeue clears claim/lease, increments generation, resets that generation's attempts, is not blocked by the cap, preserves history; test 30 | Architecture 6.3.7; this doc 6.2, 10 |
| G1 test-gate completeness | 60 numbered tests: session-row and automatic evidence (33-35), bare lease (36), ambiguity (37), all route guards (38-46), batch (47), baseline (48), P0.1 evidence (49-54), peer retry (55), unknown aging (56), stale attempt (57), failed retry fence (58), dead causes (59), wire contract (60) | This doc 10.1-10.2 |
| G2 resolve API matrix | Allowed `(resolution, evidence_source)` matrix; invalid pairs -> `400 validation_error` with no state/audit change; tests 38-40 | Architecture 6.3.6; this doc 6.3, 10 |
| G3 coverage mapping | Coverage table names tests for every row; Batch 47, Baseline 48, Repository 49-54, resolve/requeue routes 38-46, contract events named; test 32 is in-P0 only; deferred rows named | This doc 10.2 |
| R1 session-row summary | `outcome_unknown -> accepted` on an audited session_row resolution in 6.2; test 33 | This doc 6.2, 10 |
| R2 exact inbox test | Test 25 asserts `inbox` observed; test 33 asserts `accepted` estimated | This doc 10.1 |
| R3 dead causes | `dead_cause` (`attempt_cap` or `human_no_evidence`) stored and exposed; test 59 | Architecture 6.3.6/11.1; this doc 6.3, 9, 10 |
| R4 wire contract | `/api/messages` 0/1/2/3; `3` accepted; per-recipient rows authoritative; test 60 | Architecture 6.3.4/12; this doc 7, 10 |
| R5 peer retry source | `#sendPeer` keeps the response shape but reads per-recipient rows; mixed fan-out retry test 55 | Architecture 6.3.4; this doc 7, 8, 10 |
| R6 unknown aging | Unresolved `outcome_unknown` projects `0`, labelled unknown, `needs_attention` after `UNKNOWN_AGING_MS`, no auto-retry; test 56 | Architecture 6.3.4/6.5/6.7; this doc 7, 10 |
| R7 stale attempt rows | Stale update targets the existing attempt row; no new insert; unique constraint holds; test 57 | Architecture 6.3.7; this doc 6.3, 10 |
| R8 failed retry fencing | Automatic `failed -> created` carries `attempt_generation`; requeue race fenced; test 58 | Architecture 6.1.3/6.3.7; this doc 6.2, 10 |

Consolidated mapping: CB1 (claim/lease, outcome-unknown) = B2/C1 -> D1 and section 6; CB2 (per-delivery
reconcile, orphan row) = B1/Nia B2 -> section 7; CB3 (crash states/matrix) = C1 -> sections 6 and 10;
CB4 (test gate) = F1/B4 -> section 10; CB5 (P0.6 wording) = E1 -> roadmap P0.6. Second-review
blockers P1-P3 map to D5-D7 and the expanded gate; P4-P12 map to the rows above. Third-review
blockers G1-G3 map to the 60-test gate, the resolve matrix and the corrected coverage table; R1-R8
map to the rows above.

## 13. Unresolved decisions

| # | Decision | Effect |
|---|---|---|
| 1 | Accept the eight criteria and the D1-D7 implementation reading | Blocks P0.2 |
| 2 | Approve migration `0010` and the sequence | Blocks P0.1 |
| 3 | Authorize a fourth independent review of the corrected bytes | Pending; both must ACCEPT |
| 4 | Authorize P0 implementation | Blocks all P0 code; separate from the review |
| 5 | Validation re-baselining approval (not execution) | Separate from P0 |
| 6 | Notice policy (not enabled) | Out of P0 |
| 7 | Activity projection (P3) | Out of P0 |
| 8 | Retention (P3) | Out of P0 |

## 14. Authorization boundary

No code, schema, migration, runtime, configuration, permission, agent instruction, task or exercise
artifact is created by this document. P0 implementation requires the human's separate explicit
authorization after both reviewers ACCEPT the corrected bytes. No commit or push.
