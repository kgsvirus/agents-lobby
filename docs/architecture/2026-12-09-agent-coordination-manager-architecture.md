# Agent Coordination Manager - Architecture

Date: 2026-12-09

Status: **Design only. Not authorized for implementation. Not validated.** This document proposes an
application-level coordination module. It changes no code, schema, migration, agent instruction,
runtime configuration or data. It awaits the human's decisions in section 21.

Audience: the Human, the Boss, and any registered agent or engineer who will build, review or operate
the coordination layer.

Companion documents, designed together and not independently readable:

- `docs/architecture/2026-12-09-universal-agent-coordination-rules.md` - the agent-independent
  operating contract. This document says what the application can do; the rules say what agents must
  do and what no application can enforce.
- `docs/architecture/2026-12-09-agent-coordination-implementation-roadmap.md` - the phased sequence,
  acceptance criteria, estimates and decision gates.

Evidence base: `2026-12-09-agent-coordination-assessment.md`,
`2026-12-09-phase-1-coordination-incident-audit.md`,
`2026-12-09-agent-coordination-protocol.md` (revision 2, retained as the incident record),
`2026-12-09-coordination-validation-plan.md`,
`2026-12-09-coordination-preflight-corrections.md`,
`2026-12-09-final-decision-record.md`, `BOARD.md`, `PROTOCOL.md`, and the live source tree read on
2026-12-09.

## 1. Summary: what the manager is, and what it is not

The Agent Coordination Manager is the lobby's **coordination layer**: it records what happened to a
message after `/send` accepted it, derives agent activity from observable events, dispatches
coordination facts to the agents who need them, and computes who is eligible to hold a responsibility.
It is not a second work system. The task board remains the source of work ownership (`D3`, `D43`); the
manager reads and reports on it through a narrow port, and never re-implements claim, gate or
capability rules.

The one-sentence shape:

> The board is the record of work, the chat table is the record of messages, and the coordination
> manager is the record of **what happened after a message was accepted** - nothing more.

Three consequences follow, and they shape every section below:

1. **Observation is not enforcement.** The application can prove acceptance, inbox arrival, and turn
   boundaries. It cannot prove reading, understanding or work progress. Every lifecycle field carries
   a confidence (`observed`, `estimated`, `reported`).
2. **The queue incident is made visible, not erased.** The manager can show that 45 of 51 messages
   waited more than 5 seconds and that the maximum was 525 seconds. It cannot make a busy agent read
   faster, and it must not pretend a retry fixes a slow consumer.
3. **No new authority path for agents.** The manager composes advisory `Board:` notices; it never
   composes `Human:` or `Boss:`, and it cannot widen a permission. The one server actor, `system`, is
   a record-keeper with `read` and `comment` only; it cannot assign, move, create or approve. Human
   authority stays where it is today.

## 2. Current-state assessment (verified against the source)

### 2.1 The message path

| Stage | Where | What actually happens |
|---|---|---|
| Send accepted | `chat-service.ts:462-537` (authority), `:634-732` (peer) | Identity from the token, role and allowlist checked, recipients resolved by role or name |
| Peer archive | `chat-service.ts:688-707` | One row in `messages`, `delivery_state = 0` before any prompt |
| Prompt | `integrations/opencode/prompts.ts:32-39` | `POST /api/session/{id}/prompt` with `delivery: "queue"`; HTTP 2xx means the OpenCode inbox accepted it |
| Confirm | `chat-service.ts:718-730` | `delivery_state = 1` when every prompt resolved; failed rows stay `0` |
| Retry | `chat-service.ts:768-812` | Startup only, one attempt per row, then `delivery_state = 2` |
| Authority archive | `chat-service.ts:527-535` | One row after delivery, comma-joined recipients; a fully failed authority send archives nothing |

**What `delivery_state` means:** `0` = archived, not confirmed; `1` = the OpenCode prompt call
returned 2xx; `2` = the startup retry gave up. It never meant "read" or "processed". The incident
audit confirmed this on all 936 rows.

**P0 changes the authority path on purpose:** the authority path saves the message row before
prompting, as the peer path already does, so a failed send is visible and has a delivery row. It also
persists a client `messageId` when supplied (sender-scoped uniqueness), and the chat's
`messages.delivery_state` becomes a projection of the per-recipient deliveries. These are deliberate
behavior changes, tested in P0; they are not the current state.

**Message identity:** `messages.id` is the durable Lobby identity. `messages.message_id` is the
optional client/external key; peer sends use it for sender-scoped idempotency, and P0 extends the same
uniqueness to authority sends when a client id is supplied. A duplicate request returns the existing
logical message; without a client id, a retry is a new message. The client id is never the delivery
key. The P0.0 probe confirmed the pre-P0 behavior (lobby row 984, `message_id = null` for a boss send
without an id); P0 adds the persistence.

### 2.2 What the OpenCode integration can observe

`integrations/opencode/events.ts` subscribes to one SSE stream and normalizes three kinds of event:

| Normalized event | Upstream type | Fields | What it proves |
|---|---|---|---|
| `inbox` | `session.inbox.enqueued`, `item.type === "user"` | `sessionId`, `body` (the exact prompt text), `ts` | The prompt exists in the session's inbox |
| `activity` | execution/reasoning/text/tool/shell starts and ends, `session.idle` | `sessionId`, `name`, `phase`, `turn`, `outcome` | A session-level turn boundary or phase change; **no message identity** |
| `reply` | `session.text.ended` | `sessionId`, `body`, `ts` | The session produced text; not that it answered a specific message |

The upstream stream is not replayable. A lobby restart loses every observation that happened while it
was down. There is no queue-depth endpoint, no per-item id, no read receipt and no
delivery-acknowledgement event in the integration today. **No design below assumes one.**

### 2.3 The registry and authorization

- `config/agents.json` is the runtime registry, re-read per request and per event line
  (`reader.ts:88-98`, `sessions.ts:23-36`).
- An agent's role is one token; the role is the key into `role_permissions` (seeded in
  `seed.ts:4-13`). There is no per-agent capability set.
- Membership is `project` plus optional `projects[]`, resolved per request against
  `registered_projects` (`membership.ts:37-71`); capabilities and membership are two separate gates
  (`caller.ts:58-68`). Duplicate names and unregistered projects fail closed.
- `agents.json`, the allowlist and the token file are human-owned (`D29`, `PROTOCOL.md`).
- The live matrix is: `scrum-master`/`coordinator` all six capabilities; `product-architect` read,
  create, update, comment; `developer` read, update, move, comment; `qa-reviewer` read, update, move,
  comment; `devops-maintainer` read, move, comment. There is no `system` row; the design adds one
  minimal row (`read`, `comment`) as an explicit authority (decision 5), not a bypass.

### 2.4 The task board

- `tasks.id` is AUTOINCREMENT; `project_id` is a real FK (`0009`); `external_ref` is unique per
  project.
- A claim is the CAS move `To do -> On-going` with `expected_status` (`task-service.ts:285-335`); a
  mismatch is `409 status_conflict` and is not applied.
- Forward moves require satisfied dependency gates (`gates.ts:9-20`).
- Assignment is a PATCH `assignee` requiring `assign` (`task-service.ts:339-419`); comments are
  `task_events` rows (`:421-441`).
- There is no `revision`, no `task_approvals`, and no assignment notification until Phase 1
  (unauthorized; the numbering is in section 11.3). A `Done` move is not server-gated today.
- Task events ride the bus and SSE (`task.created`, `.moved`, `.updated`, `.commented`, etc.).

### 2.5 The event bus and SSE

- `EventBus` persists every event to the shared `events` table and fans out only after commit, in id
  order (`bus.ts:60-151`). It is the one `Last-Event-ID` cursor.
- Event payloads are zod schemas in `shared/schemas/events.ts`; adding a type means adding a schema.
- SSE is open on loopback (`events.ts` route, `D-O`); the dashboard refetches on events.

### 2.6 The gaps the incident exposed

| Gap | Evidence | Consequence |
|---|---|---|
| No per-recipient delivery record | one `messages` row, comma-joined recipients | A fan-out cannot show which recipient failed or waited |
| Acceptance mistaken for delivery | `delivery_state = 1` on 936 rows | "Sent" looked successful while 45 of 51 waited over 5 s |
| No inbox correlation | `inbox` events are discarded for agent sessions (`chat-service.ts:192`) | The one strong observation available is unused |
| No durable activity | `typing-tracker.ts` is in-memory, 15 min TTL, lost on restart | No way to see "busy" vs "gone" after a restart |
| No ack tracking | ACKs are free text, if sent at all | Pending acknowledgements cannot be listed |
| No assignment notification | Phase 2 outbox is not built | Agents learn about work by being told, or not at all |
| No eligibility computation | roles are global; no per-agent limits or domains | Separation of duties is manual; the preflight found Jap and Mani ineligible only by reading files |
| 0 tasks in the incident | `.data/dev.db` | The board existed but was not used; the manager must not create a parallel board |

## 3. Enforced, observed, estimated, reported

This table is the contract of honesty for the whole design. Every field and API must declare which
row it belongs to. "Enforced" describes a refusal or a rule; it is never a delivery `confidence`
value. Each delivery axis carries its own confidence, and the enum is exactly `observed`, `estimated`
and `reported`.

| Claim | Can the application establish it? | How |
|---|---|---|
| The lobby created a delivery | **Observed** (application fact) | Row committed before the prompt (target) or with the message row (today) |
| OpenCode accepted the prompt | **Observed** | HTTP 2xx from the prompt port |
| The prompt reached the session inbox | **Observed** | `session.inbox.enqueued` with an exactly matching body |
| The session started a turn after the prompt | **Estimated** | `session.execution.started`, FIFO per session; no message id |
| The message was handled | **Reported** | The agent's explicit `ACK` or report; never inferred from a turn end |
| The agent read and understood it | **Not establishable** | No read receipt exists |
| The agent is working | **Estimated** | A turn started and has not ended and has emitted activity within the TTL |
| The agent is idle | **Estimated** | The last observed boundary was a turn end |
| The agent is offline | **Estimated** | No observed activity for the offline window, or the session is unresolvable |
| Work progressed | **Not establishable** | Activity is not progress; only the task/report says so |
| The artifact bytes are the frozen bytes | **Not establishable** | The application does not read files; the closer recomputes the hash manually |
| A verdict names the frozen version | **Observed** (text) | The review-record parser compares the declared strings; a mismatch is flagged |
| A rule was followed | **Partly** | Capabilities, membership, CAS, gates and the allowlist are enforced; reading, honesty and independence are not |

The manager's UI and API must use the words "observed", "estimated" and "reported" rather than
presenting every row as fact.

## 4. Design principles

1. **One record per concern.** Work lives in `tasks`; message content lives in `messages`; delivery
   facts live in the coordination tables. No table duplicates another's authority.
2. **Durable before visible.** A delivery row is committed before it is displayed; in-memory state is
   a cache, never the source of truth.
3. **Additive and dark-shippable.** New tables and events; the existing send path must keep working
   when the coordination module is absent or failing. A coordination write failure never fails a
   send: the message row is the durable anchor, and a missing delivery row is filled by the startup
   reconcile. The delivery insert is best-effort and never joins the message insert in a way that can
   roll it back.
4. **No new authority for agents.** Server notices are advisory `Board:` prompts; only an
   authenticated `human`/`boss` principal produces `Human:`/`Boss:`. The `system` actor has `read`
   and `comment` only and cannot assign, move, create or approve.
5. **Deterministic eligibility.** The resolver returns a reason for every agent; it never guesses and
   never weakens separation of duties to find a candidate.
6. **No scheduler.** Time-based checks are sweepers in the existing process, like `sweepReplies` and
   the typing sweep (`D-M`).
7. **No file locks.** Artifact safety stays with one writer, Git, hashes and worktrees; the manager
   records versions, it does not lock files.
8. **Loopback trust boundary unchanged.** Coordination events inherit the documented SSE openness
   (`D-O`); they carry metadata, never message bodies.

## 5. Module architecture

### 5.1 Location and layers

`server/src/modules/coordination/`, following the existing modular-monolith convention:

```
domain/
  delivery.ts        lifecycle axes, transitions, per-axis confidence, delivery keys
  activity.ts        activity states, thresholds, derivations
  eligibility.ts     responsibility -> required capabilities, constraints
  round.ts           FREEZE/REVIEW/CLOSE parsing and version-string comparison
  escalation.ts      escalation tiers, dedupe keys
application/
  delivery-service.ts     write side: record a delivery, requeue, cancel
  observation-service.ts  consume NormalizedEvent -> delivery/activity transitions
  activity-service.ts     durable activity projection
  dispatcher.ts           event -> recipients -> notice/relay/stop; board comment always
  resolver.ts             eligibility computation with reasons
  sweeper.ts              expiry, stalled, ack-overdue, escalation (batched)
  ports.ts                stores, prompts, registry, tasks, bus
infrastructure/
  delivery-repository.ts
  round-repository.ts
  activity-repository.ts
  escalation-repository.ts
  task-port.ts            adapter over the tasks module (no rule duplication)
  registry-port.ts        adapter over JsonRegistryReader + MembershipResolver
presentation/
  routes.ts
  caller.ts               principal -> coordination caller (reuse the tasks pattern)
```

### 5.2 Dependencies

```
                 +----------------------+
                 |  modules/coordination |
                 +----------+-----------+
                            |
     +----------------------+----------------------+
     |                      |                      |
  chat (events)       tasks (application)     registry / membership
     |                      |                      |
  OpenCode port        SQLite / bus            agents.json
```

- Coordination depends on the **tasks application service**, not its repository, through a small
  `TaskPort` (`getTask` including its events, `listTasks`, `assign`, `comment`). The port adapts the
  existing methods; it does not invent `listByAssignee` or `history`. The task module keeps every
  claim, gate and capability rule.
- Coordination observes the chat's normalized events from the composition root; it does not read chat
  internals.
- Coordination subscribes to the bus for task events (`task.created`, `task.moved`, `task.updated`,
  `task.commented`) to build the feed and detect stale claims.
- The chat module calls one optional `DeliveryRecorder` port after the message commit and before the
  prompt (`record({ messageId, recipient, session, channel, project, kind, taskId })`), then publishes
  one `message.delivery` bus event per session/notice prompt. The port is the only coordination
  dependency; when it is absent or throws, the send is unchanged and the startup reconcile fills the
  row. A plain message passes `project = null`, `kind = 'message'`, `taskId = null`; a task-bound
  notice passes the task context.

### 5.3 Why a module and not a service or an agent

A separate process would duplicate the database connection, the event bus and the authorization
model, and would introduce a second writer. The coordination workload is small (state transitions on
send/observe with a periodic sweep); the modular monolith is sufficient. A microservice is not
justified by the measured volume.

## 6. Message lifecycle

### 6.1 Three axes, not one enum

A single linear state would lie: an `ACK` can arrive before a turn ends, and a turn can end without the
message being handled. The delivery record therefore carries three orthogonal axes plus a terminal
transport state.

**Axis 1 - transport** (each transition requires evidence):

| State | Meaning | Evidence | Confidence |
|---|---|---|---|
| `created` | Delivery persisted, not claimed | A row committed | Observed |
| `sending` | A worker has atomically claimed it; the prompt may be in flight | Conditional claim, lease | Observed |
| `accepted` | OpenCode accepted the queued prompt | Prompt HTTP 2xx | Observed |
| `inbox` | The prompt is in the recipient session's inbox | Matching `session.inbox.enqueued` | Observed |
| `failed` | Definitive prompt refusal | Port error code | Observed |
| `outcome_unknown` | The prompt may have landed; the Lobby did not persist the result, or the lease expired | Crash/lease, no result | Estimated |
| `expired` | No inbox event within the window; not a failure | Timestamps only | Estimated |
| `cancelled` | Withdrawn (task deleted, agent removed, recipient unresolved) | Explicit transition | Observed |
| `superseded` | A newer round, assignment or request replaced it (reserved; P1 producer) | Explicit transition | Observed |
| `dead` | Automatic attempt cap (`attempt_cap`) or an adjudicated human no-evidence decision (`human_no_evidence`); explicit human recovery required | Decision/attempt cap | Observed |

`dead` is a transport state, not a flag. A row is requeueable only from `dead`, `outcome_unknown`,
`expired` or `failed` by an explicit human action; a live `sending` row is not.

**Axis 2 - processing** (session-level, FIFO estimate):

| State | Meaning | Evidence | Confidence |
|---|---|---|---|
| `none` | No turn observed since the inbox entry | - | - |
| `started` | A turn started after this delivery entered the inbox | `session.execution.started`, FIFO | Estimated |
| `ended` | That turn ended | `execution.succeeded/failed/interrupted` or `session.idle` | Estimated |

**Axis 3 - acknowledgement** (agent-reported, only for ack-required deliveries):

| State | Meaning | Evidence | Confidence |
|---|---|---|---|
| `not_required` | Ordinary message | - | - |
| `pending` | The rules require an ack and none arrived | - | - |
| `acked` | The recipient explicitly acknowledged | `ACK ...` message | Reported |
| `rejected` | The recipient explicitly declined | `REJECT` or `ACK ... start=blocked` | Reported |

A terminal `completed` is **not** an axis value. "Completed" means either the turn ended (estimated)
or the recipient sent a completion report (reported). The feed shows `processing=ended` and
`completion=reported` separately. A turn ending is not a request completed.

### 6.1.1 Claim and lease (D1)

`sending` means a worker has atomically claimed the delivery. The row carries `claimed_at`,
`claimed_by`, `lease_expires_at`, `last_attempt_at` and `last_error`. The claim is a conditional update
on one row (`WHERE transport_state = 'created' AND attempt_generation = ?`); exactly one worker wins
and `attempts` increments on the claim. A lease expiry moves `sending -> outcome_unknown`; it never
moves back to `created`. A human requeue while the lease is active answers `409 claim_active`; after
expiry the row is `outcome_unknown`, and it leaves that state only through an explicit resolution
(exact inbox evidence -> `accepted`/`inbox`; a persisted definitive refusal -> `failed`, which permits
the one automatic retry) or a human requeue. No lease expiry alone ever produces a new prompt.

The single-instance lock is an **operational safeguard**, not a tested P0 precondition: the atomic
claim is the in-process and cross-process guard, and the lock protects chat capture.

### 6.1.2 Transitions

| From | To | Trigger |
|---|---|---|
| `created` | `sending` | Atomic claim |
| `created` | `cancelled`, `superseded` | Withdrawal or replacement |
| `sending` | `accepted` | Prompt HTTP 2xx |
| `sending` | `failed` | Definitive prompt refusal |
| `sending` | `outcome_unknown` | Lease expiry, crash, or result not persisted |
| `sending` | `cancelled`, `superseded` | Withdrawal or replacement |
| `failed` | `created` | One automatic retry if the refusal is definitive and `attempts < 2` |
| `failed` | `dead` | Attempt cap reached, or human decision |
| `accepted` | `inbox` | Exact inbox event |
| `accepted` | `expired` | No inbox event within the window |
| `expired` | `inbox` | Late exact inbox event |
| `expired` | `created` | Human requeue |
| `outcome_unknown` | `accepted`, `inbox` | Explicit audited resolution: exact inbox evidence -> `inbox`; session-row evidence -> `accepted` |
| `outcome_unknown` | `failed` | Persisted definitive refusal |
| `outcome_unknown` | `dead` | Human adjudication after no evidence |
| `outcome_unknown` | `created` | Human requeue, accepting duplicate risk |
| `dead` | `created` | Human requeue only |
| `accepted`, `inbox` | `cancelled`, `superseded` | Withdrawal or replacement |

Archive-only deliveries (channel `archive`) go `created -> accepted` at archive time; there is no
`sending`, no prompt, no inbox, and no retry. `cancelled` and `superseded` are terminal.

### 6.1.3 Retry and intervention

- **Automatic:** `created -> sending` (claim); `failed -> created` once, only when the prompt was
  definitively refused and `attempts < 2`, with the claim/result/retry update scoped by
  `attempt_generation`.
- **Never automatic:** active `sending`, `accepted`, `inbox`, `outcome_unknown`, `expired`, `dead`.
- **Human only:** `dead`, `outcome_unknown`, `expired` and `failed` requeue. A requeue starts a new
  attempt generation; it is not blocked by the automatic attempt cap and preserves the attempt
  history.
- **Definitive refusal after uncertainty:** `outcome_unknown -> failed` on a persisted definitive
  refusal; the failed one-retry rule applies if `attempts < 2`. A lease expiry alone is never failure.
- **No exactly-once:** the state machine is at-least-once. A duplicate prompt is recorded, not hidden.

### 6.2 Correlation: how an inbox event is matched to a delivery

The lobby composes the prompt text (`composePrompt`: `Peer <name>:`, `Boss:` or `Human:`). The same
text is stored on the delivery, and the `inbox` event carries the body as OpenCode stored it. The
existing echo suppression already relies on exact equality (`chat-service.ts:747-756`), so this is
consistent with shipped behavior.

- Store `correlation_key = sha256(session_id + "\n" + prompt_text)` on the delivery, **not** the body.
- On an `inbox` event, compute the key for `(sessionId, body)` and find pending deliveries in
  `accepted` or `expired` with that key and no `inbox_at`.
- Exactly one: mark `inbox`, `correlation_state = matched`, confidence observed.
- More than one: record `correlation_state = ambiguous`; advance no delivery; alert a coordinator. The
  events are indistinguishable, so the manager never silently assigns one.
- None: `unmatched`; ignore. It may be a human-typed prompt or a prompt the lobby never sent.
- `outcome_unknown` rows are not matched by the default rule. A later exact event moves such a row to
  `accepted`/`inbox` only through the audited resolution in 6.3.6, which re-runs the same key and
  applies the same ambiguity rule: if the key could match more than one pending or unknown row, the
  resolution stays `ambiguous`, advances nothing and requires a human decision.
- A recovered row (`outcome_unknown -> inbox`) is never prompted again, and its match is not used to
  advance a different pending delivery; the ambiguity rule above is the guard.

**P0.0 evidence (D4): PASS - session-row exact; live event body unverified.** The live
`session.inbox.enqueued` body was not independently captured; the OpenCode session user row was the
evidence. The P0.3 event-body correlation gate stays closed until a live event body is captured or an
equivalent test verifies the actual event payload. The event-body matcher has **not** passed.

Exact equality is supported by the shipped echo suppression (`#consumeEcho` compares the delivered
prompt text with the inbox body; a mismatch would archive the boss's own prompt as a second message),
but that covers only the boss session. It is not proof for every session. If exact equality fails, the
fallback key is `sha256(session + "\n" + normalize(text))` where `normalize` trims and collapses runs
of whitespace; the fallback is tested and the limitation is recorded before P0.3.

### 6.3 Delivery identity, idempotency and concurrency

#### 6.3.1 Identity (D2)

- **D2: per prompted session.** `delivery_key` is `<messages.id>:<recipient_session>`,
  `<messages.id>:archive`, or `notice:<uuid>` (reserved; notices not enabled).
- The existing recipient resolver deduplicates by session (`chat-service.ts:565-569`): two registry
  entries that share a session produce one prompt and one delivery. This is an explicit invariant.
- If recipient resolution changes to permit multiple prompts to one session, delivery identity must be
  reconsidered. The duplicate-session case is a required regression test.
- `messages.id` is the durable Lobby identity; `messages.message_id` is the optional external/client
  id; `delivery_key` is the per-prompted-session delivery identity. The delivery key never uses the
  client `messageId`.

#### 6.3.2 Send idempotency (D3)

- Peer sends: `(message_id, sender)` is unique; a retry returns the stored result. Preserved.
- Authority sends: the client `messageId` is optional and, when present, is persisted on
  `messages.message_id` with sender-scoped uniqueness (`idx_msg_message_id` on
  `(message_id, sender)`; verified in `schema.ts`).
  - First submission: archive the message with the id and create the delivery.
  - Duplicate submission: same sender, same id, same body and recipients -> return the existing
    logical message and its delivery states; no new row, no new prompt.
  - Concurrent duplicate: the unique index decides; the loser returns the existing row.
  - Reuse with conflicting content: `409 idempotency_conflict`; no new row.
  - Retry after partial delivery: return the existing message; the worker/reconcile continues; no new
    message.
  - Without a client id: no authority idempotency; a retry is a new message, and the docs say so.
- The response carries `messageId` and `duplicate` (true or false) in addition to `sent`/`skipped`.

#### 6.3.3 Concurrency (D1)

- The claim is a conditional update on `created`; the winner sets `sending`, `claimed_at`,
  `claimed_by`, `lease_expires_at`, `last_attempt_at`, and increments `attempts`.
- Two separate outcomes: a **worker** whose conditional claim updates zero rows lost the race and
  silently skips (no error, no prompt); the **API** answers `409 claim_active` only when a human
  requeue conflicts with a live `sending` claim. They are asserted by separate tests.
- Multiple workers, concurrent startup reconciles and a human requeue cannot prompt one row
  concurrently. A lease expiry becomes `outcome_unknown`, not `created`.
- The single-instance lock is an **operational safeguard**, not a tested P0 precondition. The atomic
  delivery claim is the tested concurrency mechanism; the lock protects chat capture and is not used
  to decide delivery ownership.
- The worker records the prompt result in a separate short transaction; the HTTP request is outside
  every SQLite transaction.

#### 6.3.4 Reconciliation and the compatibility projection

Reconciliation operates per recipient delivery, not per message.

1. Find messages with missing recipient delivery records **regardless of**
   `messages.delivery_state`.
2. Reconstruct a missing row from known evidence:
   - message state 1 -> `accepted` (all prompts confirmed; no prompt);
   - message state 2 -> `dead` (the chat gave up or the recipient was cancelled);
   - message state 3 -> `outcome_unknown` (the missing row may be either side of the partial result;
     no automatic prompt);
   - message state 0 -> `outcome_unknown` (a prompt may have landed; no automatic prompt);
   - channel archive -> `accepted` with no session and no prompt;
   - unresolvable recipient -> `cancelled` with a reason.
3. Never regress `accepted`/`inbox` to `created`; never re-prompt an accepted recipient.
4. Concurrent reconciles use the unique `delivery_key` and insert-or-ignore; one row wins.
5. A missing row is **not** proof that no prompt was sent. Message state 0 or 3 deliberately
   collapses "not attempted" and "attempted, outcome unknown" into `outcome_unknown`; the
   conservative no-auto-prompt behavior is intentional, and the human-recovery cost is documented.

**Projection values** (per-recipient deliveries are authoritative):

| Value | Meaning |
|---|---|
| `0` | Pending, in progress, or outcome unknown |
| `1` | All intended recipient deliveries accepted |
| `2` | All intended recipient deliveries ended in non-success |
| `3` | Terminal partial: at least one accepted and at least one terminal non-success |

**Projection matrix** (all intended deliveries):

| Delivery outcomes | Projection |
|---|---|
| Any `created`, `sending` or `outcome_unknown`, or a mix with one of these | `0` |
| All success: `accepted`, `inbox` or `expired`, or archive `accepted` | `1` |
| All terminal non-success: `failed`, `dead`, `cancelled`, `superseded` | `2` |
| All terminal, at least one success (`accepted`/`inbox`/`expired`) and at least one non-success | `3` |
| No intended deliveries (no archive recipient) | `2`; the API reports reason `no_intended_recipients` |
| Archive-only accepted | `1` |

Rules:

- **`expired` counts as success for the send projection** because it can only follow `accepted`; the
  per-delivery row remains `expired` for observation. It never demotes a message and never keeps a
  terminal mixed result at `0`.
- **`1` is sticky.** Once every intended delivery is accepted, later observation or bookkeeping
  (including a lease expiry or `expired`) never demotes it. An explicit cancellation or supersede
  after acceptance is recorded per delivery but does not demote the message's send projection.
- A partial result being retried projects `0` until the retry is terminal; once terminal it projects
  `1`, `2` or `3`. A message that is already `1` cannot be requeued from an accepted recipient.
- `cancelled` and `superseded` are terminal non-success; archive-only is success. A `cancelled` row
  that replaced an already-accepted delivery is counted as success only when the message was already
  `1` (the sticky rule); otherwise it is a non-success.
- The projection is derived after every transition, resolution and requeue. `1` is never overwritten
  downward.
- A zero-recipient message is `2`, never `1`: nothing was delivered, and the coordination API names
  the reason. Only the per-delivery rows can distinguish a real success.
- **Consumers:** the peer idempotent retry and the dashboard read per-recipient records for
  recipient-specific decisions. The aggregate is a summary only. A retry returns `sent` for
  accepted/inbox recipients, `skipped` for terminal non-success, and `pending` for
  created/sending/outcome_unknown/expired; it never re-prompts an accepted recipient and never uses
  the aggregate to decide an individual recipient. The chat `#sendPeer` duplicate path keeps its
  response shape but replaces `existing.deliveryState === 1` with the per-recipient delivery rows for
  the `sent`/`skipped` decision.
- **Unknown aging:** an unresolved `outcome_unknown` projects `0`, which is honest unknown, not
  "waiting". The API exposes `transport_state`, `unknown_since`, `age_ms` and `needs_attention`; after
  `UNKNOWN_AGING_MS` it raises a coordinator/human signal. It is never relabelled as an ordinary
  waiting send and never auto-retried.

#### 6.3.5 Duplicate side effects

At-least-once delivery can duplicate a prompt. The board CAS protects only the task claim. Before a
claim, an agent may already have sent peer reports, task comments, file reads or writes, or external
calls; those are not deduplicated by transport. Non-task messages have no CAS at all. The rules
require claim-first and agent judgment; the manager records the duplicate and never claims
exactly-once.

#### 6.3.6 Explicit resolution of outcome_unknown

`outcome_unknown` is resolved only by an audited operation or by explicit evidence, never by a lease
expiry.

- **API:** `POST /api/coordination/deliveries/:id/resolve`. Human callers use actor `human`; the
  observation consumer and the worker use actor `system`, authorization `automatic`, for a late exact
  inbox event or a late persisted definitive refusal. Body:
  `{ resolution: accepted, failed, dead or unknown; evidence_source; evidence_ref; reason; authorization }`.
- **Evidence kinds:** `inbox_event` (live exact `session.inbox.enqueued`; matched by the same
  `correlation_key` as 6.2); `session_row` (exact OpenCode user row); `port_refusal` (persisted
  definitive OpenCode/port error); `human_investigation` (manual, reason required); `no_evidence`
  (manual, reason required). A normalized-key match is `matched_normalized`.
- **Allowed resolution matrix** (every other pair is invalid):

| Resolution | Evidence source | Resulting state | Confidence | Authorization | Prompt |
|---|---|---|---|---|---|
| `accepted` | `inbox_event` | `inbox` (never re-prompted) | observed | human; system/automatic for a late exact event | prohibited |
| `accepted` | `session_row` | `accepted` (never re-prompted) | estimated | human; manual until the P0.3 gate opens | prohibited |
| `failed` | `port_refusal` | `failed`; if `attempts >= 2`, `dead` with `dead_cause = attempt_cap` | observed | human; system/automatic for a late persisted refusal | one retry only while `attempts < 2` |
| `dead` | `no_evidence` | `dead` with `dead_cause = human_no_evidence` | estimated (no transport evidence; the decision is recorded) | human only, mandatory reason | prohibited |
| `unknown` | `human_investigation` | `outcome_unknown` | estimated | human, mandatory reason | prohibited |
| `unknown` | `no_evidence` | `outcome_unknown` | estimated | human, mandatory reason | prohibited |

- **Invalid pairs:** all pairs not in the matrix return `400 validation_error` before any state
  change, including `accepted + no_evidence`, `accepted + port_refusal`, `failed + inbox_event`,
  `failed + no_evidence`, `dead + inbox_event`, `dead + session_row`, `dead + port_refusal`,
  `dead + human_investigation`, `unknown + inbox_event`, `unknown + session_row` and
  `unknown + port_refusal`. They mutate no delivery, write no successful resolution row, do not
  increment the generation and create no prompt; the existing state is preserved. The validation
  error is logged, not recorded as a resolution.
- **Audit:** every valid resolution writes `coordination_delivery_resolutions` with actor, actor
  kind, authorization, timestamp, evidence source/reference, reason, previous state, resulting state
  and attempt generation. Automatic evidence resolutions use actor `system`, authorization
  `automatic`.
- **Ambiguity:** if an exact key could match more than one pending delivery, preserve `ambiguous`,
  advance nothing, and require human resolution. A recovered row is not matched if another pending row
  shares the key.
- **Dead causes:** `dead` is produced by the automatic attempt cap (`dead_cause = attempt_cap`) or
  by an authorized human after a no-evidence investigation (`dead_cause = human_no_evidence`). The
  dead branch uses `evidence_source = no_evidence`; the investigation itself is recorded in the
  mandatory reason, so `dead + human_investigation` is invalid. The cause is stored on the delivery
  and exposed by the API; `dead` is never a synonym for unknown.

#### 6.3.7 Attempt generations and human requeue

- `coordination_deliveries.attempt_generation` starts at 1. Every claim and result carries the
  generation; `coordination_delivery_attempts` preserves each attempt (generation, attempt number,
  worker, claim/lease, result, error, timestamp).
- A human requeue (`POST /api/coordination/deliveries/:id/requeue`) is allowed from `dead`,
  `outcome_unknown`, `expired` or `failed`; active `sending` answers `409 claim_active`;
  `accepted`/`inbox` answer `409 not_requeueable`.
- Requeue clears `claimed_at`, `claimed_by`, `lease_expires_at` and `dead_cause`; increments
  `attempt_generation`; resets the current-generation `attempts` to 0; sets `created`; writes a
  `coordination_delivery_resolutions` row of kind `requeue` with actor, reason, timestamp,
  previous/resulting state and generation.
- A human requeue is not blocked by the automatic attempt cap. The cap applies per generation.
- Every claim, result update, automatic `failed -> created` retry and lease sweep carries
  `attempt_generation`. The automatic retry includes the generation in its condition, so a human
  requeue from `failed` cannot race it: one attempt wins and the other is fenced.
- Old workers are fenced: an update from an old generation affects zero rows, is recorded as a stale
  attempt, and never overwrites the new generation's state. The stale update targets the existing
  `coordination_delivery_attempts` row for `(delivery_id, generation, attempt_no)` and sets
  `result = 'stale'`; it never inserts a new row. If the attempt row is missing, the event is logged
  and no attempt row is created, so `UNIQUE(delivery_id, generation, attempt_no)` holds. An expired
  lease from a previous generation is ignored.
- Reconciliation never creates a second row for a requeued delivery: the `delivery_key` is unchanged,
  and the existing row's generation fences the old worker.
- Projection: a requeued non-success delivery becomes `created`, so the message projects `0` until
  the new attempt is terminal (unless the message was already `1`, which cannot be requeued). The
  attempt history is preserved.

### 6.4 Ordering

- Per session, OpenCode's queue is FIFO; the manager does not reorder and does not need to.
- Cross-session ordering is not guaranteed and is not required.
- The feed orders by the delivery id, then by the observation time.
- A late observation (for example, `inbox` arriving after `execution.started` because of a reconnect)
  is recorded with its own timestamp and does not move the transport state backwards; the UI shows
  the anomaly.

### 6.5 Timeouts, stale detection and expiry

The thresholds are operating hypotheses, not application guarantees. They are named constants in one
place, and every expiry row says "inferred".

| Constant | Initial value | Basis | Action |
|---|---|---|---|
| `INBOX_EXPECT_MS` | 60 s | The audit's median wait was seconds; 60 s flags the queued tail without failing a normal turn | Mark `queued`; no state change |
| `PROCESSING_EXPECT_MS` | 15 min | Matches the existing typing/reply TTL for a lost end event | Mark `stalled`; no state change |
| `ACK_EXPECT_MS` | 10 min | A turn is not measurable; 10 min approximates "one turn" for a busy office | Resend once at the rules' direction; then escalate |
| `OFFLINE_MS` | 24 h | Longer than any normal turn; short enough to notice a retired session | Mark `offline`; no dispatch |
| `DELIVERY_MAX_ATTEMPTS` | 1 automatic retry | The prompt was definitively refused | `transport_state = 'dead'` after the retry; human requeue |
| `LEASE_MS` | 2 min | Longer than the prompt HTTP timeout (30 s), short enough to notice | `sending -> outcome_unknown`; never `created` |
| `UNKNOWN_AGING_MS` | 4 h | Long enough to rule out a normal slow turn; short enough to surface a stuck unknown within a shift | `needs_attention` signal on an unresolved `outcome_unknown`; no state change, no retry |

`ACK_EXPECT_MS` is the weakest number in the design: a turn can be 20 minutes, so a timer cannot
implement the rules' "one turn". The manager uses it only to raise a **signal** for a coordinator; the
rules' resend/escalate direction remains the authority. This is stated again in the rules.

### 6.6 Failure and recovery

| Failure | What survives | What the manager does |
|---|---|---|
| Crash before message persistence | Nothing | No message, no delivery, no acknowledgement; the caller retries as a new request |
| Crash after the message row, before the delivery row | The message row | Reconcile creates the per-recipient row: message state 1 -> `accepted` (no prompt), 2 -> `dead`, 0 -> `outcome_unknown` (no automatic prompt) |
| Crash after the delivery row, before the prompt | The delivery row (`created`) | A worker claims it and prompts once; `attempts` recorded |
| Crash after the prompt, before the result | The delivery row (`sending`) | Lease expiry moves it to `outcome_unknown`; no automatic retry; human/evidence resolves it; a duplicate is recorded if the prompt landed |
| Crash during correlation | The delivery row (`accepted`) | It stays `accepted`; a later exact event matches or it expires; no false match and no `failed` |
| Crash during reconciliation | The message and existing deliveries | Restart resumes per-delivery reconcile; unique key + insert-or-ignore; no duplicate row, no re-prompt of accepted |
| Lobby down while OpenCode processes | No inbox/processing observations | On restart, rows stay `accepted`; after the window they become `expired` (inferred), not `failed` |
| OpenCode restart, session gone | The registry may still name a dead session | The next prompt returns a port error; the row becomes `failed`; a coordinator is notified |
| Recipient busy for a long turn | The prompt is queued upstream | `accepted`; the agent is `working`; no retry |
| Task deleted with pending deliveries | The task is gone | `task_id` becomes null; the snapshot title remains; the delivery is cancelled |
| Agent removed | The registry row is gone | Dispatch stops; open deliveries become `cancelled`; open tasks need a handoff |
| Database busy | Nothing is lost if the transaction retries | The existing busy-retry pattern is reused; short transactions only |
| SSE disconnect | Lobby events replay via `Last-Event-ID` | Reconnect; OpenCode observations in the gap are lost and recorded as unknown |

**One retry owner.** The coordination worker owns delivery retries. The chat's startup
`reconcileDeliveries` is folded into the worker's per-delivery reconcile. The worker claims `created`
rows atomically; it never scans `messages.delivery_state` 0/2 to re-prompt a recipient. Two retry loops
would double-prompt and split the state.

**Lease expiry.** A `sending` row whose `lease_expires_at` has passed is moved to `outcome_unknown`,
never back to `created`. The prompt may already have reached OpenCode; only an explicit human requeue
can create a new attempt, and the duplicate risk is recorded.

### 6.7 Queue visibility

The lobby cannot read OpenCode's queue depth. It can report, per session, the deliveries it created
that are accepted but not yet observed in the inbox, and those in the inbox but not yet processing.
Those counts are inferred from timestamps and are labelled `queued` and `waiting`; they are not an
upstream queue metric. This is exactly the visibility the incident lacked: nineteen messages delivered
in four batches after long turns would appear as a rising per-session pending count, not as silence.
An unresolved `outcome_unknown` is shown separately from `waiting`, with its age and a
`needs_attention` flag after `UNKNOWN_AGING_MS`; it is never counted as a normal waiting send.

## 7. Agent activity and availability

### 7.1 Derivation, never self-report

The manager derives activity from the same normalized events the chat already receives. An agent's
message saying "I am idle" is a message, not a status; it never changes the projection.

| State | Definition | Confidence | Limitation |
|---|---|---|---|
| `working` | A turn started, no end observed, and the last event is within 15 min | Estimated | A long silent tool call looks the same as a live turn |
| `idle` | The last observed boundary was a turn end, or no start since the last end | Estimated | An idle session is indistinguishable from one that has no work |
| `unknown` | A turn started but no event for over 15 min, or no observation since lobby start | Estimated | A lost end event, a long tool call, or a restart all produce it |
| `waiting` | An overlay, not a state: idle/working with a delivery that requires an ack | Estimated | "Waiting" is a delivery fact, not an agent fact |
| `unresponsive` | A required ack is overdue after a resend, or a delivery has had no inbox event past the window | Estimated | The agent may be busy behind a queue; the escalation asks, it does not accuse |
| `offline` | No observed activity for 24 h, or the session is unresolvable | Estimated | A retired session and a long-vacation session look the same |

The five states the request names are covered, with `waiting` as an overlay and `unknown` added
because it is the honest state after a restart or a lost turn end.

### 7.2 Storage and cost

One row per session in `agent_activity` (current state, last event time, turn start time, source).
`state` changes only on a state change; `last_event_at` is refreshed on every observed event. The
write cost is one small update per event (a handful per turn), which is acceptable for accurate
staleness. The in-memory typing tracker stays for the dashboard's typing line; the durable row is the
record. `waiting` and `unresponsive` are computed from delivery rows; they are not stored in
`agent_activity`. The table is created in **P3**; until then every agent is `unknown`.

On startup every session is `unknown` until its first event. This is deliberate: an old `working` row
must never survive a restart and claim an agent is busy.

## 8. Work ownership

The manager integrates with the board; it does not replace it.

| Concern | Mechanism | New code |
|---|---|---|
| Claim | `move To do -> On-going` with `expected_status` (CAS) | None; the board already refuses a second claim |
| Assign | PATCH `assignee` with `assign` | None |
| Handoff | assignee change plus a `HANDOFF` comment naming the frozen version; receiver acks | A helper writes the comment as `system`; the assign is performed by a coordinator or the human, not the system |
| Conflict | `409 status_conflict` | None; the rules say stop and report, never blind-retry |
| Blocked | dependency gates plus a `BLOCKED` comment | None |
| Stale claim | task `On-going` with no task event for T; no activity input until P3 | A sweeper query over `task_events`; flags only |
| Ownership conflict | Two agents claim concurrently | CAS returns one winner; the loser stops |
| Assignment notice | A coordination delivery of kind `assignment` to the assignee | Dispatcher (section 9) |

**No `task_claims` table.** The final decision record already rejected one, and the CAS move is the
lock. The manager's stale-claim detector reads history; it never auto-releases a claim. Only a
coordinator with `assign` (or the human) reassigns, and the old owner is notified.

**System actor limits.** The system actor is a record-keeper: `read` and `comment` only. It cannot
assign, move, create or approve. A handoff's assignee change is a coordinator or human action; the
helper records the comment and does not impersonate the actor. The `system` role is an explicit,
minimal authority (decision 5), not a bypass of the matrix.

**Deletion.** `coordination_deliveries.task_id` uses `ON DELETE SET NULL` with a `task_title`
snapshot, so a deleted task leaves a readable history row. `task_events` continue to cascade with the
task, as today; the manager does not change that.

## 9. Coordination dispatcher

### 9.1 What it dispatches

The dispatcher reacts to facts, not to free text:

| Fact | Kind | Source | Recipients |
|---|---|---|---|
| Task assigned | `assignment` | `task.updated` with `field=assignee` | The assignee |
| Task unblocked | `unblocked` | dependency change | The assignee |
| Approval requested | `approval_request` | Phase 1 approval state | Eligible approvers |
| Review freeze | `freeze` | `FREEZE` recorded | The named reviewers |
| Ack overdue | `reminder` | Sweeper | The acking party, then the coordinator |
| Stale claim | `reminder` | Sweeper | The owner, then the coordinator |
| Delivery dead | `reminder` | Worker | The sender, then a coordinator or the human |
| Escalation | `escalation` | Any of the above | The next tier |

**Membership before every dispatch.** The dispatcher resolves the recipient's registered membership
and the task's project. A recipient that is not a member is not notified; the fact is recorded
`undeliverable` with the reason. The board does not validate the assignee today, so an assignee who
is not a member can exist; the resolver marks it ineligible and the dispatcher refuses to notify it.

### 9.2 Delivery path (in order)

The board comment is not a channel in the sequence: the dispatcher always writes it for a fact that
has a task, so the durable record exists even when the prompt path fails. For the prompt path:

1. **Server notice** (`Board:` prefix, advisory) when the human has approved notices. The server
   prompts the recipient session directly, as it already does for `/send`, but the composed prefix is
   `Board:` and the payload is a template, never free text. This is the only way to reach a pair the
   allowlist blocks without a relay. The allowlist governs peer addressing, not server notices; the
   exception is decision 1 and is never implicit. Resolve the recipient's membership before every
   notice; a non-member is not contacted.
2. **Relay** when a notice is not approved or the recipient cannot be reached. The dispatcher selects
   an eligible coordinator (section 10) and sends it the fact; that coordinator may send a peer
   `/send` where the allowlist permits. The server cannot send as the coordinator: it has no agent
   token. If no coordinator is eligible, escalate to the human.
3. **Stop** when no path is authorized. Record `undeliverable` with the reason. Never bypass the
   allowlist, never mint a role, never widen membership.

### 9.3 Authority safety

- Templates only. The dispatcher takes structured fields (task id, round, path, version, reason) and
  composes a fixed line; it never forwards an agent's free text as a notice.
- The composed text is rejected if it begins with `Human:` or `Boss:` (case-insensitive, allowing
  spaces before the colon, the same rule as `RESERVED_PREFIX` in `chat-service.ts:100`).
- **Board provenance is a code prerequisite.** `parsePromptSender` has no `Board:` branch today, and
  the inbox capture maps an unparsed prefix to `human`. A notice must never be archived as human
  authority. Before P2b, the parser gains a `board` sender kind, the inbox archives it as `board`, and
  `RESERVED_PREFIX` reserves `Board:` for peers (a peer body may not compose it). Until that ships,
  notices never target the boss session.
- `Board:` is advisory by definition in the rules. An agent that treats it as authorization is
  violating the rules, not exercising a permission.
- A notice cannot change a task, a role, a membership or a token. The only write it can cause is the
  recipient's own board action, under its own capabilities.

### 9.4 Deduplication and rate

- Dedup key: `kind + subject_id + recipient + round`. One notice per fact per recipient.
- Multiple facts for one recipient within a short window are batched into one notice (for example, a
  freeze notice carries task, round, path, hash and reviewers).
- One escalation per subject per tier. Escalation never loops: after the human tier, it stops and
  waits.
- A notice that fails to deliver is not retried indefinitely; it becomes a dead delivery and a
  coordinator decides.

## 10. Capability resolver

### 10.1 The eligibility function

```
eligible(agent, responsibility, context) =
      registered(agent)
  AND hasRole(agent)
  AND member(agent, context.project)
  AND capabilities(agent.role) contains required(responsibility)
  AND executionCapability(agent, responsibility) is not false
  AND activity(agent) is not offline
  AND separationOfDuties(agent, context) holds
  AND reachable(agent, context.channel)
```

`executionCapability` is the preflight lesson. A board capability is not the ability to do the work:
Jap has `update` but cannot write outside `docs/superpowers/**` and cannot run a hash; Mani has
`update` and shell but cannot address the review channel. The resolver needs a human-declared data
source for this, not a guess.

`activity(agent)` is `unknown` until P3. `unknown` does not exclude a candidate by itself; only an
explicit `offline` would, and that state is not produced until P3. The resolver can ship in P2 without
the activity table.

The membership check also applies to the task assignee. The board's `updateTask` validates the
caller's project but not the assignee's, so a task can be assigned to a non-member. The resolver
marks that assignee ineligible and the dispatcher records the fact `undeliverable`; it does not
notify a non-member.

### 10.2 Required capabilities by responsibility

| Responsibility | Board capabilities | Execution capability |
|---|---|---|
| Owner | `read`, `comment`, `move`, `update` (or `create` for a new task) | Can read the project and claim |
| Writer | `read`, `comment` | Can write the artifact paths; can hash |
| Reviewer | `read`, `comment` (plus `approve` in Phase 1 for acceptance) | Can read the artifact and recompute its version |
| Closer | `read`, `comment`, `move` | Can hash and record the close |
| Coordinator | `assign`, `move`, `plan` (Phase 1) | Can read the project and dispatch |
| Dispatcher/observer | `read` | None beyond reading |

These are capability sets, not names. A role may satisfy a responsibility when its matrix row
contains the set. A new role with the right capabilities is eligible without a code change.

### 10.3 Separation of duties as constraints

- `owner != reviewer`
- `writer != reviewer`
- `closer NOT IN {writer, reviewer}`
- `approver NOT IN {creator, assignee}` (Phase 1 rule `D-D`; until then the resolver labels it
  "recommended, not enforced")
- `reviewer` holds the QA responsibility when the deliverable requires QA acceptance
- at least two eligible reviewers, otherwise **no closure**; the resolver returns "insufficient
  panel" and the round stays open

The context is not inferred from whichever agent last spoke. It is a `RoundContext`:

```
{ taskId, round, project, owner, writer, reviewers[], creator, artifactPath, artifactVersion }
```

Source: the `coordination_rounds` row for `(task, round)` supplies `owner`, `writer`, `reviewers`,
`artifactPath` and `artifactVersion`, all taken from the `FREEZE` line by the review-record parser
(P1.2b). The task row supplies only `creator` (Phase 1 `created_by`; null before it) and the current
assignee, which is not the freeze owner. A reassignment after the freeze does not change the round's
owner; separation of duties uses the freeze owner. Until the parser ships, `/eligibility` requires
the fields in the request and answers `409 context_incomplete` when any is missing. The resolver never
guesses a writer or a reviewer. Tests build the context explicitly.

**Attribution.** The board actor is not always the responsible agent: a mediator performs the claim
move for a role without `move`, and a coordinator may transcribe a verdict. The design therefore
requires the owner to post its own `START` comment and the reviewer to post its own verdict comment;
the mediator or coordinator may add a pointer, not the authoritative copy. The task event records the
actor of each action; the round record records the responsibility. Neither is inferred from the other.

The resolver never relaxes a constraint to produce a candidate. "No eligible agent" is a valid,
reportable result.

### 10.4 Output and determinism

`resolve(responsibility, context)` returns, for every registered agent:

```
{ name, eligible: true|false, certified: true|false, reasons: [...], activity, pendingWork }
```

Ordering: eligible first, then least pending coordination work, then registry order. No randomness.
The reasons are shown to the coordinator and recorded when an assignment is made. `certified` is false
when a required input is unknown; an explicit assignment is recorded as an override, not a
certification. This is what makes "why was this agent chosen" auditable without hardcoding a team.

### 10.5 Data the resolver does not have

The registry has no `limits` (write scope, hash ability), no `domains` (qa, architecture, operations),
and no per-project role. Without them:

- Writer/closer eligibility is `unknown` for every agent, and the resolver fails closed (it will not
  certify a writer it cannot assess). The coordinator names one explicitly and records the reason.
  The assignment is stored as an **override**: `certified = false`, the actor, the reason and the
  round context. It is auditable and revocable; it is not a certification.
- Reviewer domain fit cannot be computed; the resolver can only use the role name as a label. The QA
  seat is filled by an explicit override until `domains` exists.
- The round context comes from `coordination_rounds`. Before P1.2b it does not exist; the resolver
  refuses to certify a review responsibility and `/eligibility` returns `context_incomplete`. An
  explicit override can assign, but separation of duties cannot be certified.
- The override is never silent: the delivery and the task comment carry the reason, and the
  `/eligibility` response marks the agent `certified = false`. After G3 the same cases become
  automatic and the override is no longer needed.

The roadmap recommends two additive registry fields (`limits`, `domains`) as a human decision. The
resolver works without them, but with explicit human choice instead of automatic certification.

## 11. Data model and migration plan

### 11.1 New tables (additive)

**`coordination_deliveries`** - one row per recipient per send or notice.

```
id                 INTEGER PK
delivery_key       TEXT NOT NULL UNIQUE      -- messages.id:session, messages.id:archive, or notice key
message_id         INTEGER NULL              -- FK messages(id) ON DELETE SET NULL; durable Lobby identity
sender             TEXT NOT NULL
recipient          TEXT NOT NULL
recipient_session  TEXT NULL                 -- NULL for archive-only (peer -> human)
channel            TEXT NOT NULL             -- session|notice|archive
project            TEXT NULL                 -- snapshot name
task_id            INTEGER NULL              -- FK tasks(id) ON DELETE SET NULL
task_title         TEXT NULL                 -- snapshot for history
round              INTEGER NULL
kind               TEXT NOT NULL             -- message|assignment|unblocked|approval_request|freeze|verdict_request|handoff|blocker|reminder|escalation|notice
correlation_key    TEXT NULL                 -- sha256(session + prompt text); NULL for archive
correlation_state  TEXT NOT NULL DEFAULT 'unmatched' -- unmatched|matched|ambiguous|matched_normalized
correlation_confidence TEXT NULL             -- observed|estimated
transport_state    TEXT NOT NULL             -- created|sending|accepted|inbox|failed|outcome_unknown|expired|cancelled|superseded|dead
transport_confidence TEXT NOT NULL           -- observed|estimated|reported
processing_state   TEXT NOT NULL DEFAULT 'none'  -- none|started|ended
processing_confidence TEXT NULL              -- estimated when set
ack_state          TEXT NOT NULL DEFAULT 'not_required' -- not_required|pending|acked|rejected
ack_confidence     TEXT NULL                 -- reported when set
-- D1 claim/lease; sending is the only state a worker can hold
claimed_at         TEXT NULL
claimed_by         TEXT NULL
lease_expires_at   TEXT NULL
last_attempt_at    TEXT NULL
attempt_generation INTEGER NOT NULL DEFAULT 1 -- human requeue increments; fences old workers
artifact_path      TEXT NULL                 -- reserved for P1 review records
artifact_version   TEXT NULL                 -- reserved for P1 review records
attempts           INTEGER NOT NULL DEFAULT 0 -- current generation only
next_attempt_at    TEXT NULL
last_error         TEXT NULL
dead_cause         TEXT NULL                 -- attempt_cap|human_no_evidence; NULL unless dead
accepted_at        TEXT NULL
inbox_at           TEXT NULL
processing_at      TEXT NULL
processing_ended_at TEXT NULL
acked_at           TEXT NULL
expires_at         TEXT NULL
created_at         TEXT NOT NULL
updated_at         TEXT NOT NULL
```

Indexes: `(transport_state, next_attempt_at)`, `(transport_state, lease_expires_at)`,
`(recipient_session, transport_state)`, `(task_id)`, `(created_at)`, `(ack_state, expires_at)`,
`(correlation_key, transport_state)`.

Enums are CHECK constraints, not comments: `transport_confidence`, `processing_confidence` and
`ack_confidence IN ('observed','estimated','reported')`; `channel IN ('session','notice','archive')`;
`transport_state IN ('created','sending','accepted','inbox','failed','outcome_unknown','expired',
'cancelled','superseded','dead')`; `processing_state IN ('none','started','ended')`;
`ack_state IN ('not_required','pending','acked','rejected')`; `kind IN ('message','assignment',
'unblocked','approval_request','freeze','verdict_request','handoff','blocker','reminder',
'escalation','notice')`; `subject_kind IN ('delivery','ack','claim','panel','authority','round')`;
`correlation_state IN ('unmatched','matched','ambiguous','matched_normalized')`;
`agent_activity.state IN ('working','idle','unknown','offline')`;
`coordination_rounds.state IN ('open','closed','invalidated')`; `tier IN (1,2,3)`;
`dead_cause IN ('attempt_cap','human_no_evidence')` when `transport_state = 'dead'`, otherwise NULL.
A migration test inserts an invalid value and expects a constraint failure.

A row with `transport_state = inbox` and `processing_state = started` carries
`transport_confidence = observed` and `processing_confidence = estimated`; the API exposes all three
axis confidences, not a single field.

**P0 scoping.** A plain message delivery has `project = NULL`; it is scoped by sender and recipient
(boss/human global; the sender and recipient see it; a project coordinator sees only task-bound rows
with that project). Task-bound deliveries carry the task's project snapshot. `notice` and
`superseded` are reserved; no P0 producer. `artifact_path`/`artifact_version` are reserved for the P1
review records. The P0 `DeliveryRecorder` passes `project`, `kind` and `taskId` when known.

**`coordination_delivery_attempts`** - one row per claim/attempt, preserving history across generations.

```
id              INTEGER PK
delivery_id     INTEGER NOT NULL          -- FK coordination_deliveries(id) ON DELETE CASCADE
generation      INTEGER NOT NULL
attempt_no      INTEGER NOT NULL
worker          TEXT NOT NULL
claimed_at      TEXT NOT NULL
lease_expires_at TEXT NOT NULL
result          TEXT NOT NULL             -- sending|accepted|failed|outcome_unknown|stale
error           TEXT NULL
created_at      TEXT NOT NULL
UNIQUE(delivery_id, generation, attempt_no)
```

**`coordination_delivery_resolutions`** - one row per explicit resolution or requeue.

```
id              INTEGER PK
delivery_id     INTEGER NOT NULL          -- FK coordination_deliveries(id) ON DELETE CASCADE
kind            TEXT NOT NULL             -- resolve|requeue
actor           TEXT NOT NULL
actor_kind      TEXT NOT NULL             -- human|coordinator|system
authorization   TEXT NOT NULL             -- human|automatic|coordinator
evidence_source TEXT NULL                 -- inbox_event|session_row|port_refusal|human_investigation|no_evidence
evidence_ref    TEXT NULL
reason          TEXT NOT NULL
previous_state  TEXT NOT NULL
new_state       TEXT NOT NULL
generation      INTEGER NOT NULL
created_at      TEXT NOT NULL
```

`messages.delivery_state` is a compatibility projection with values `0` pending/unknown, `1` all
accepted (sticky), `2` all terminal non-success, `3` terminal partial. It is derived from the
per-recipient rows; it is never used to decide an individual recipient's retry.

**`coordination_rounds`** - one row per review round, the assignment record the resolver reads.

```
id              INTEGER PK
task_id         INTEGER NOT NULL          -- FK tasks(id) ON DELETE CASCADE; no taskless round
project         TEXT NOT NULL
round           INTEGER NOT NULL
owner           TEXT NOT NULL
writer          TEXT NULL
reviewers_json  TEXT NOT NULL DEFAULT '[]' -- JSON array; the set is small and read whole
artifact_path   TEXT NULL
frozen_version  TEXT NULL
state           TEXT NOT NULL             -- open|closed|invalidated
opened_at       TEXT NOT NULL
closed_at       TEXT NULL
closed_by       TEXT NULL
closed_version  TEXT NULL
created_at      TEXT NOT NULL
updated_at      TEXT NOT NULL
UNIQUE(task_id, round)
```

Populated by the review-record parser (P1.2b) from the `FREEZE`, `REVIEW`, `CLOSE` and
`ROUND n INVALIDATED` task comments. A row is created only when a complete FREEZE line is parsed;
there is no partial row. An absent round is `context_incomplete`, never a guess. The parser compares
the declared version strings (freeze vs verdict vs close) and records a mismatch. It cannot read the
file, so the byte comparison remains the closer's manual re-hash.

**`agent_activity`** - one row per session, current projection.

```
session_id     TEXT PK
name           TEXT NOT NULL
state          TEXT NOT NULL    -- working|idle|unknown|offline
state_since    TEXT NOT NULL
last_event_at  TEXT NOT NULL    -- refreshed on every event
turn_started_at TEXT NULL
source         TEXT NOT NULL    -- event|startup|delivery
updated_at     TEXT NOT NULL
```

**`coordination_escalations`** - one row per escalation.

```
id           INTEGER PK
subject_kind TEXT NOT NULL      -- delivery|ack|claim|panel|authority|round
subject_id   INTEGER NULL
reason       TEXT NOT NULL
tier         INTEGER NOT NULL   -- 1 responsible peer/coordinator, 2 boss, 3 human
raised_by    TEXT NOT NULL
raised_at    TEXT NOT NULL
resolved_at  TEXT NULL
details      TEXT NULL
```

No `task_claims` and no generic `coordination_items`: the round record is the one new record the
resolver needs, and a delivery row carries its own ack fields. This is one table, not a parallel work
system.

### 11.2 Changes to existing tables

- `messages`: no column change. P0 changes the authority path to save before prompting, persist a
  supplied client `messageId` with sender-scoped uniqueness, and derive `delivery_state` from the
  per-recipient deliveries (behavior, not schema).
- `task_events`: no change; `actor_kind` gains `system` (free text).
- `role_permissions`: the migration inserts one `system` row with `read` and `comment`; `Caller.kind`
  gains `system`. This is an explicit minimal authority, not a bypass: no `assign`, no `move`, no
  `create`. The code changes outside the migration are: `Caller.kind`, `roleOfCaller`/`capabilitiesOf`
  handling, `requireProjectAccess` treating `system` as global, `KNOWN_ROLES`, the settings
  `immutable_role` check, and the web settings matrix. The `system` role is immutable in
  `/api/settings/roles`, like `human`; otherwise a settings edit could grant it assign or move.
- No change to `tasks`, `task_dependencies`, `registered_projects`.

### 11.3 Migration rules

- Additive only; no rebuild of an existing table.
- Number after the highest applied migration. The recommended sequence is: coordination P0 takes
  `0010`; Phase 1 takes `0011` (planning tables) and `0012` (approvals); P3 takes `0013`
  (`agent_activity`). Phase 1's plan currently names `0010`/`0011`; it is amended at its
  authorization. If Phase 1 is authorized first, the order swaps (Phase 1 `0010`/`0011`,
  coordination `0012`, P3 `0013`). Never reuse a number. This is the sequence in the final decisions
  G4.
- Copy the database before applying (`D46` backup procedure).
- Parity test on a copy: same tables, same columns, same indexes; rollback is a restore, not a down
  migration (the project has no down migrations).
- `0010` performs a data INSERT for the `system` role rows; this is not the empty-only application
  seed that Phase 1 used. Test the migration against an existing database with role rows present. No
  coordination data is seeded; coordination is empty until the first send.

## 12. API contracts

All routes are under `/api/coordination`. Auth reuses the existing principal model: bearer token or
browser cookie; the caller's role and membership come from the same per-request registry read.

| Route | Method | Who | Behaviour |
|---|---|---|---|
| `/deliveries` | GET | human, boss; agent scoped | Filter by `state`, `channel`, `recipient`, `task`, `project`, `after`, `limit`; returns delivery rows with the three axis confidences, `dead_cause`, `unknown_since`, `age_ms` and `needs_attention` |
| `/deliveries/:id/requeue` | POST | human only | Requeue one `dead`, `outcome_unknown`, `expired` or `failed` row; starts a new `attempt_generation`, clears the claim/lease, resets the generation attempt count, preserves history; `409 claim_active` for a live `sending`, `409 not_requeueable` for `accepted`/`inbox`/`created`/`cancelled`/`superseded`, `409 no_archived_message` if the row has no message, `409 no_longer_reachable` if the recipient's role, allowlist or membership no longer permits it |
| `/deliveries/:id/resolve` | POST | human only | Resolve `outcome_unknown` through the allowed matrix (6.3.6): `accepted + inbox_event` -> `inbox` observed; `accepted + session_row` -> `accepted` estimated; `failed + port_refusal` -> failed or dead at cap; `dead + no_evidence` -> dead with `dead_cause=human_no_evidence`; `unknown + human_investigation/no_evidence` -> stays unknown; every other pair is `400 validation_error` with no state change and no successful resolution row; all valid resolutions are audited |
| `/deliveries/:id` | GET | same as list | One row with its timestamps and escalation link |
| `/activity` | GET | human, boss; agent scoped to project | Current activity state per session, with `state_since` and `last_event_at` |
| `/acks` | GET | human, boss; agent scoped | Ack-required deliveries; `pending=1` filters open ones |
| `/rounds` | GET | human, boss; agent scoped | Parsed review rounds: task, round, owner, writer, reviewers, frozen version, state, close |
| `/escalations` | GET | human, boss, coordinator | Escalation history |
| `/eligibility` | GET | human, boss, coordinator | `responsibility`, `task`, `round`; reads `coordination_rounds`; if the round is absent or incomplete, `409 context_incomplete`; returns per-agent eligibility, `certified` and reasons |
| `/feed` | GET | human, boss; agent scoped | Merged coordination feed: deliveries, acks, rounds, escalations, task facts |

Rules:

- An agent sees only deliveries where it is the sender or the recipient, and activity for its own
  project members. A coordinator (`assign` + `move`) sees its project. The human and the boss are
  global.
- No route creates a delivery directly. Deliveries are created by the send path and the dispatcher.
- No route sends an agent message. Requeue re-prompts through the delivery worker, under the same
  authority as the original send (the original sender is recorded; a notice remains a notice).
- Requeue re-resolves the registry, role, allowlist and membership. A recipient that is no longer
  reachable is refused, not prompted. Requeue from `dead`, `outcome_unknown`, `expired` or `failed`;
  a live `sending` answers `409 claim_active`; `accepted`/`inbox` are not requeueable.
- The chat `/send` route adds `messageId` and `duplicate` to its response. An authority send with a
  supplied client id follows D3: a duplicate returns the existing message, a conflicting reuse is
  `409 idempotency_conflict`, and a send without a client id is not idempotent (a retry is a new
  message).
- The system actor cannot assign, move or create; a handoff's assignee change is a coordinator or
  human action.
- Handoff history is read from `task_events` and the `HANDOFF` comment; there is no separate handoff
  table and no separate endpoint.
- Errors reuse the existing envelope: `404 delivery_not_found`, `409 not_requeueable`,
  `409 no_archived_message`, `409 context_incomplete`, `409 no_longer_reachable`,
  `403 project_forbidden`, `403 missing_capability`, `403 human_only`, `400 validation_error`.

**Chat message wire contract.** `GET /api/messages` returns `delivery_state` as `0` pending/unknown,
`1` all success (sticky), `2` all terminal non-success or `3` terminal partial. `3` is a new value:
the schema and every existing consumer must accept it. The per-recipient coordination rows remain
authoritative; `0` or `3` is a summary, not a waiting send, and is never used to decide an individual
recipient's retry.

## 13. Event contracts

Add to `shared/schemas/events.ts`:

| Event | Payload | Purpose |
|---|---|---|
| `message.delivery` | `{ messageId: number or null, recipient, session: string or null, channel, accepted, errorCode? }` | Emitted by the chat send path after a session/notice prompt attempt; `messageId` is `messages.id`, not the client `messageId`. Archive-only deliveries have no prompt: they are created through the recorder and emit `coordination.delivery_changed` with `channel=archive` and state `accepted`, not `message.delivery` |
| `coordination.delivery_changed` | `{ deliveryId, recipient, channel, transportState, processingState, ackState, correlationState, transportConfidence, processingConfidence, ackConfidence, taskId? }` | A delivery moved; the feed and dashboard refetch |
| `coordination.ack_recorded` | `{ deliveryId, actor, version? }` | An explicit ack or reject was matched |
| `coordination.delivery_resolved` | `{ deliveryId, resolution, previousState, newState, evidenceSource, generation }` | An outcome_unknown resolution was recorded |
| `coordination.delivery_requeued` | `{ deliveryId, generation, previousState }` | A human requeue started a new attempt generation |
| `coordination.round_changed` | `{ roundId, taskId, round, state }` | A parsed review round opened, closed or was invalidated |
| `coordination.activity_changed` | `{ name, state }` | An agent's derived state changed |
| `coordination.escalated` | `{ escalationId, subjectKind, subjectId?, reason }` | An escalation was raised |

All payloads are small and metadata-only; no message body crosses a coordination event. SSE inherits
the existing open-loopback trust boundary and is documented as such.

## 14. OpenCode integration changes

1. **Extend the normalized sink, not the wire parser.** The parser already emits `inbox`,
   `activity` and `reply`. The coordination observation service consumes the same `NormalizedEvent`;
   no new OpenCode endpoint is required and no upstream shape is guessed.
2. **Use `inbox` for all sessions.** The chat discards an agent session's inbox event (it is not chat
   history). Coordination consumes it for matching only; it stores a hash, never the body.
3. **Do not add per-message ids.** The upstream event has none. Any design that claims to know which
   message a turn processed is wrong; the manager estimates with FIFO and says so.
4. **Tolerate loss.** The upstream SSE is not replayable. A restart loses observations; the manager
   never turns a missing observation into `failed`. Only a prompt refusal or an exhausted retry is a
   failure.
5. **Availability check stays neutral.** `prompts.isAvailable()` is still the only health signal; the
   manager does not invent a queue probe.
6. **Optional future probe (not part of this design):** if OpenCode later exposes a session status or
   inbox listing endpoint, the adapter can map it to the same normalized model. Until then, no
   assumption.
7. **Board provenance is a parser change, not just a prefix.** The chat's `parsePromptSender` has no
   `Board:` branch today; an unparsed notice to the boss session would be archived as `human`. Before
   P2b, add a `board` sender kind, archive it as `board`, and extend `RESERVED_PREFIX` so a peer body
   may not begin with `Board:`. Until then, notices never target the boss session.

## 15. Authorization model

| Actor | Can read | Can write | Cannot |
|---|---|---|---|
| Human | Everything | Requeue, registry, roles, projects, settings | - |
| Boss | Everything | Normal board actions within capabilities | Widen policy, mint authority messages |
| Agent (member) | Its own and its project's coordination data | Its own board actions under its role | See another project, requeue, create notices |
| Coordinator | Its project | Assignment and dispatch actions the board allows | Bypass separation of duties, approve its own work |
| `system` (server) | - | Delivery/activity/escalation rows; task comments (`read` and `comment` only) | Assign, move, create, approve, change task fields or policy, compose `Human:`/`Boss:` |

Preserved guarantees:

- Capabilities and membership remain two independent gates (`caller.ts:58-68`).
- The `system` actor has its own minimal matrix row (`read`, `comment`); it is not a human or boss
  identity and cannot perform an assignment, move or creation.
- The allowlist governs peer addressing. A server `Board:` notice is a documented, human-approved
  exception (decision 1); it is not a peer message and carries no authority. The dispatcher resolves
  the recipient's membership before every notice.
- The token file remains the identity source; a revoked token still needs a restart today.
- `human_only` settings stay human-only.
- No coordination route can produce a human-authority message.

## 16. Onboarding and removal

### 16.1 Onboarding a new agent (no protocol rewrite)

1. The human creates the session and adds the registry row: `name`, `project`, `session`, `role`,
   optional `projects`, optional future `limits`/`domains`.
2. The human mints a token in `.data/peer-auth.json` and restarts (today's behavior).
3. The server re-reads the registry on the next request; membership resolves; the role matrix gives
   capabilities. Nothing else is granted.
4. The agent reads `PROTOCOL.md`, `BOARD.md` and the universal rules (served at `GET /rules.md` as a
   roadmap step), then sends its first message under its own token.
5. The resolver can now consider it for any responsibility whose capability set its role satisfies.
   Registration alone never grants project access beyond the registry row, and never grants a role.

### 16.2 Removal

1. Stop dispatching to the session first (a flag or registry removal).
2. Reassign open tasks through the handoff procedure; a removed agent's open claim is flagged
   stale and handed off, never silently released.
3. Remove the registry row and revoke the token. Registry removal takes effect on the next request;
   token revocation takes effect after a restart (today's behavior).
4. Keep the coordination history: deliveries, acks and escalations reference names, not FKs to the
   registry.
5. A removed agent's session may still emit events; an unresolvable session is ignored by the
   resolver (`sessions.ts:28-36`), which is the desired behavior.

## 17. Failure and recovery scenarios

Covered in section 6.6 for message delivery. The remaining coordination-specific cases:

| Scenario | Expected behavior |
|---|---|
| Observation service throws | The chat handler still runs; the error is logged; the delivery remains at its last state |
| Bus event schema unknown | The bus skips unknown types on replay; the feeder ignores them |
| Delivery row references a deleted task | `task_id` null, title snapshot kept, state `cancelled` |
| Escalation for an agent that no longer exists | Recorded, then `resolved` with the reason "recipient removed" |
| Two coordinators act at once | The board CAS decides; the loser stops and reports |
| Clock jumps backwards | Timestamps are server-generated; the sweeper uses `max(now, last)` and skips a negative interval |
| Database write lock contention | The same 250 ms capped busy retry used by chat ingest; coordination writes are short |
| Retention prune while a row is open | Open rows are never pruned; only terminal rows older than the window |

## 18. Testing strategy

| Layer | Tests |
|---|---|
| Domain | Table-driven lifecycle transitions including `created -> sending -> accepted -> inbox`, `sending -> outcome_unknown`, and `dead`; no automatic retry from `sending`/`outcome_unknown`; ack orthogonal to processing; per-axis confidence; dead causes (`attempt_cap`, `human_no_evidence`) distinct; every enum and `dead_cause` has a CHECK and an invalid insert fails |
| Matcher | Exact hash match; whitespace mismatch; the normalized fallback key (trim/collapse); a single pending match; duplicate bodies -> `ambiguous` and no delivery advanced, remaining unresolved past the window; unknown body ignored; late observation no regression; an `outcome_unknown` row is matched only through the audited resolution, with the same ambiguity rule; live `session.inbox.enqueued` event-body capture (P0.3 gate) |
| Batch | N deliveries accepted behind one long turn: the pending count rises, no retry is sent, the inbox flushes FIFO, none is lost, and no prompt is duplicated |
| Activity | Fake clock; start/end; lost end -> unknown after TTL; restart -> unknown; offline window; `last_event_at` refreshes on every event |
| Resolver | Capability sets, membership, separation constraints, unknown limits fail closed, deterministic order, reasons; `RoundContext` built explicitly; `context_incomplete`; an override records `certified = false`; a reassignment after the freeze keeps the freeze owner; a non-member assignee is ineligible |
| Dispatcher | Allowlist block -> notice/relay/stop order; no authority text; template-only; dedupe; batch; a notice is never archived as human; a peer `Board:` body is refused; a non-member recipient is undeliverable |
| Concurrency | Two workers on one `created` delivery: one atomic claim, one prompt; two startup reconciles: one row, one prompt; human requeue vs active claim: `claim_active`; new attempt generation fences stale workers; the automatic `failed -> created` retry carries the generation; human requeue after the automatic cap; no double prompt |
| Reconciliation | Per-delivery scan regardless of `messages.delivery_state`; missing row reconstruction (1 -> accepted, 2 -> dead, 3 -> outcome_unknown, 0 -> outcome_unknown); no re-prompt of accepted/inbox; outcome_unknown resolution branches (accepted/failed/dead/unknown); ambiguous evidence stays unknown; concurrent reconcile insert-or-ignore; archive row with null session |
| Projection | `messages.delivery_state` 0/1/2/3; 1 sticky; mixed terminal 3; all terminal non-success 2; pending/unknown 0; expired success; accepted -> expired no demotion; cancelled/archive/zero-recipient behavior; unknown aging is labelled unknown, not waiting; `/api/messages` accepts 3; consumers use per-recipient records |
| Authority | Authority `messageId` persisted with sender-scoped uniqueness: first, concurrent duplicate, conflicting content (`409`), retry after partial delivery; both callers consistent; duplicate returns the existing message, no second prompt; only outstanding recipients retried |
| Delivery identity | One delivery per message + prompted session; duplicate registry entries sharing a session produce one prompt and one delivery; archive is `messages.id:archive` with no prompt |
| Sweeper | Expiry, stalled, ack overdue, escalation once per tier (three tiers), lease expiry -> `outcome_unknown`, no prune of open rows |
| Repository | Migration parity on a copy; indexes; FK behavior on task delete; unique delivery key under a race; CHECK constraints including `dead_cause`; archive-only null session; `transport_state=dead` (no `dead` flag); `coordination_rounds.task_id NOT NULL`; `system` role cannot assign or move; `system` settings immutable |
| Routes | Scoping per principal; human-only requeue and resolve; `claim_active`; `no_archived_message`; `no_longer_reachable`; `not_requeueable`; `context_incomplete`; `idempotency_conflict`; `400 validation_error` for missing reason and invalid resolution/evidence pairs; refusal invariance; 403s; envelope codes |
| Recovery | Six crash points: before message; after message before delivery; after delivery before prompt; after prompt before result; during correlation; during reconciliation; plus bare lease expiry, late automatic evidence, stale-generation fencing and failed-retry/requeue race; no lost row, no state regression, no re-prompt of accepted, no false failure |
| Baseline | `accepted_at` and `inbox_at` recorded; waits computed; confidence `unknown` when an observation was lost; p50, p95 and max compared with the audit's 5 s / 525 s |
| Regression | The existing suite (76 files / 603 tests per D46) is re-run before P0; the count is not current verification; a send still succeeds when coordination is absent or throws |
| Contract | New event schemas validate; `coordination.delivery_resolved` and `coordination.delivery_requeued` are covered; SSE frames carry the new types; `Last-Event-ID` replay skips corrupt rows; the round parser fills freeze/verdict/close and flags a version mismatch; archive emits `coordination.delivery_changed`, not `message.delivery`; `/api/messages` accepts `delivery_state=3` |

The full 60-test acceptance gate (all in-P0 rows plus the projection, resolution, generation, route-guard,
batch and baseline tests) is in the P0 implementation preflight, section 10.1. No test contacts a live
OpenCode server; the integration is faked at the port boundary, as today.

## 19. Scalability

The requirement is architectural: five, seven, ten, twenty or more agents, several projects at once.

| Concern | At 5-10 agents | At 20+ | Mitigation |
|---|---|---|---|
| Registry read per event | Fine | O(N) parse per event line | Cache by file mtime; per-request reads stay for authorization |
| Delivery rows | One per recipient per send | Linear growth | Indexes + 90-day prune of terminal rows |
| SSE | One stream | Dashboard connections, not agents | Fan-out is per dashboard; event payloads stay small |
| SQLite writes | Single writer, sync | Coordination adds transitions | Batch per event; short transactions; no per-token writes |
| Sweeper | One interval | Full scans get expensive | Due-time index, batch of 200, skip open work |
| Resolver | O(N) | O(N) per request | Precompute the matrix; cache the registry snapshot; N=20 is trivial |
| Dispatch fan-out | Per fact | One row per recipient | Dedup key and batching; no broadcast |
| Multi-project | Membership scopes reads | A coordinator per project computed | Never a global "the coordinator"; resolve per project |

The manager does not assume a fixed team size anywhere. The only place a number appears is a
performance threshold (the registry cache), and it is a measured constant, not a team assumption.

## 20. Enforcement boundary (summary)

| Rule | Enforced by the app | Observed/recorded | Contract only |
|---|---|---|---|
| Capability and membership | Yes | - | - |
| Claim CAS and dependency gates | Yes | - | - |
| Allowlist and idempotency | Yes | - | - |
| Registry and token ownership | Yes (human-only settings; startup token load) | - | - |
| Delivery acceptance | - | Yes | - |
| Inbox arrival | - | Yes (when the stream is live) | - |
| Turn start/end | - | Estimated | - |
| Acknowledgement | - | Reported | - |
| Reading and understanding | - | - | Never provable |
| Freeze, one writer, review independence | - | Partly (declared version string compare from parsed comments) | Yes |
| Artifact bytes are the frozen bytes | - | - | Contract only (the closer re-hashes; the app does not read files) |
| Acceptance before Done | Not until Phase 1 | - | Yes |
| Separation of duties | Not until Phase 1 approvals | Resolver recommendation | Yes |

## 21. Risks and unresolved decisions

### 21.1 Risks

1. **Shadow task system.** The manager could grow its own ownership rules and compete with the board.
   Mitigation: a narrow `TaskPort`; no claim, gate or capability logic in coordination; code review
   enforces it.
2. **False presence.** A long silent tool call looks like `working` until the TTL, then `unknown`.
   The UI must never say "idle" where the truth is "unknown".
3. **Correlation ambiguity.** Identical prompts to one session are ambiguous; the manager advances no
   delivery and alerts a coordinator. A future per-item id from OpenCode would remove the ambiguity.
4. **Observation loss.** A restart loses in-flight evidence; the design never converts that to
   failure. The cost is that a delivery can remain `accepted` forever; the expiry signal is inferred.
5. **Notice policy.** `Board:` notices reach pairs the allowlist blocks. That is a deliberate,
   human-approved policy change, not a bypass. Without it, a relay remains mandatory for blocked
   pairs.
6. **Authority laundering.** Templates, a reserved-prefix check and the `system` actor prevent it;
   tests must cover an agent trying to smuggle `Human:` into a notice request.
7. **Progress confusion.** Activity is not progress. The feed separates "the turn ended" from "the
   work is done".
8. **Phase 1 dependency.** Separation-of-duties enforcement for approvals needs `task_approvals` and
   `revision`; until then the resolver recommends and the rules govern.
9. **Volume.** The queue incident had 169 messages in 58 minutes. Coordination adds state rows, not
   messages, except notices. A notice per fact per recipient is still traffic; batching is required.
10. **The root cause remains.** The boss's turn length caused the backlog. The manager exposes it; it
    does not shorten a turn.

### 21.2 Decisions required

| # | Decision | Status / recommendation |
|---|---|---|
| 1 | Server `Board:` notices | Not enabled. The `system` actor is approved read/comment only; the `board` parser, reserved prefix and membership check are prerequisites for any future notice |
| 2 | Activity in P1 vs presence in Gate 3 (`D-K`) | Resolved: D-K stands unchanged; activity is deferred to P3, not in P0/P1/P2 |
| 3 | Registry fields for execution limits and domains | Deferred to P2; unknown execution data fails closed; writer/closer/QA require a recorded override |
| 4 | QA responsibility mapping | Generalize `D2` from "Nia plus one" to "two eligible reviewers, at least one holding the QA responsibility" (pending) |
| 5 | System actor | Resolved: `read` and `comment` only; immutable in settings; no assign, move or create; handoff assign is a coordinator/human action |
| 6 | Retention | 90 days for terminal deliveries; escalation history retained |
| 7 | Retry policy | One automatic retry from `failed` when the prompt was definitively refused; `outcome_unknown`, `expired` and `dead` are never auto-retried (only a human requeue, or the audited resolution of `outcome_unknown` to `failed` on definitive evidence, can lead to a new attempt); no exponential retries |
| 8 | Stale claims | Flag only; only a coordinator or the human reassigns |
| 9 | Visibility scope | Task-bound deliveries by project; plain message rows (project null) by sender/recipient; human/boss global |
| 10 | Migration order | Recommended: coordination `0010`; Phase 1 `0011`/`0012`; P3 `0013`; the Phase 1 plan is amended at its authorization |
| 11 | Ack expiry | The signal is a flag, not a rule; the rules' turn-based direction stays authoritative |
| 12 | Validation | G5 re-baselining plan prepared; execution is separate and not authorized |
| 13 | Review-record parser and `coordination_rounds` | P1.2b: parse `FREEZE`/`REVIEW`/`CLOSE`/`ROUND n INVALIDATED` and compare declared versions; byte identity stays the closer's manual re-hash |
| 14 | Authority path save-before-prompt | Decided: authority saves before prompting and persists a supplied client `messageId` (D3); P0 implementation remains separate |
| 15 | `Board:` parser and reserved prefix | Prerequisites for any notice; no notice is enabled by this design |
| 16 | P0.0 inbox probe | PASS - session-row exact; live event body unverified; P0.3 event-body gate closed |
| 17 | D1 delivery concurrency | Decided: conditional claims with `claimed_at`/`claimed_by`/`lease_expires_at`; expired `sending` -> `outcome_unknown`, never `created`; requeue conflicts with an active claim |
| 18 | D2 delivery identity | Decided: per prompted session (`messages.id:<recipient_session>`); duplicate registry entries sharing a session produce one prompt and one delivery; test it |
| 19 | D3 authority idempotency | Decided: persist authority client `messageId` with sender-scoped uniqueness; duplicate returns the existing message; conflict `409 idempotency_conflict`; no client id means a retry is a new message |
| 20 | D4 P0.0 evidence | Decided: `PASS - session-row exact; live event body unverified`; do not claim the event-body matcher passed |
| 21 | D5 legacy delivery projection | Decided: keep `messages.delivery_state` as a derived compatibility projection with `0` pending/unknown, `1` all success (sticky), `2` all terminal non-success, `3` terminal partial; `expired` counts as success; mixed terminal is `3`, never `0`; per-recipient rows are authoritative and consumers use them for recipient-specific decisions |
| 22 | D6 outcome_unknown recovery | Decided: an audited `resolve` operation with allowed evidence pairs and confidence; exact inbox evidence -> `inbox`; session-row `accepted` -> `accepted`; persisted definitive refusal -> `failed` with the one-retry rule; no evidence -> `dead` with `dead_cause=human_no_evidence` only by an authorized human with a reason; the automatic cap uses `dead_cause=attempt_cap`; ambiguous/insufficient -> stays unknown; invalid pairs -> `400 validation_error`; a lease expiry alone is never failure or dead |
| 23 | D7 attempt generations | Decided: a human requeue starts a new `attempt_generation`, clears the claim/lease, resets the generation attempt count, preserves attempt history, is not blocked by the automatic cap, and fences stale workers; reconciliation does not duplicate the row |

## 22. Relationship to existing decisions

| Decision | State | Why |
|---|---|---|
| `D1` no standing Boss relay | Carry | Human authority stays explicit |
| `D2` independent panel | Generalize, needs approval | Names become capabilities; the two-reviewer rule and QA seat stay |
| `D3` board record | Carry | The board stays the durable record |
| `D4` ack timing | Make normative in the rules | One turn, one resend, escalate; no timer |
| `D5` new rounds only | Carry | No retroactive invalidation |
| `D6` product-architect gap | Superseded by the resolver | The gap becomes data and eligibility, not a special case |
| `D7` turn budget | Carry | Unchanged operating rule |
| `D8` Mani/Muskan validation scope | Carry as a validation-scope decision | The rules are universal; the exercise scope is separate |
| `D9` independent closer | Carry | The resolver encodes it |
| `D10` A1-A8 | Incorporated | Not a separate approval |
| `D-D` approval before Done | Carry | The resolver's approver constraint; enforcement waits for Phase 1 |
| `D-E` membership gates | Carry | Reused unchanged |
| `D-H` delivery is Gate 2 | Carry | This manager's P0 is that gate |
| `D-K` presence Gate 3 | Carry; resolved by G1 | Activity stays in P3; it is not pulled forward |
| `D-M` no scheduler | Carry | Sweepers only; no cron, no reminders |
| `D-N` `projects[]` | Carry | Membership source unchanged |
| `D-O` open SSE | Carry | Coordination events inherit the documented boundary |

The protocol's revision 2 is retained as the incident record and receives a supersession notice
pointing here and to the rules. Its evidence is not rewritten.
