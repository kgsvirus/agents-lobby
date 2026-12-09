# P0.0 Inbox Correlation Verification - Preflight and Test Design

Date: 2026-12-09

Status: **P0.0 PASS recorded as "session-row exact; live event body unverified" (D4). P0 implementation
is not authorized.** This document designed the first P0 technical gate and now records its result. It
changes no code, schema, migration, agent instruction, runtime or data. No task is created.

Scope: can `session.inbox.enqueued` be reliably correlated with an existing Lobby message? The result
is PASS, FAIL or INCONCLUSIVE. A PASS does not authorize the manager; it authorizes P0.3 only, and the
event-body gate below stays closed.

## 1. What is already known

### 1.1 The observable event

`integrations/opencode/events.ts:154-167` normalizes:

```
session.inbox.enqueued
  data.sessionID
  data.item.type === "user"
  data.item.payload.text
```

into `{ kind: "inbox", sessionId, body, ts }`. The body is the prompt text as OpenCode stored it.

### 1.2 The prompt text

`integrations/opencode/prompts.ts:32-39` sends:

```
POST /api/session/{id}/prompt
{ "text": "<composed prompt>", "delivery": "queue" }
```

The composed prompt is `Boss: <body>`, `Human: <body>`, or `Peer <name>: <body>`
(`chat/domain/prefix.ts:25-29`). There is **no delivery id or correlation field** in the request.

### 1.3 Existing evidence

- The shipped echo suppression compares the delivered prompt text with the inbox body by exact
  equality (`chat-service.ts:747-756`); a mismatch would archive the boss's own prompt as a second
  human message.
- The incident audit matched 51 of 51 agent-to-boss messages by their first 50 characters against
  OpenCode session rows.
- A read-only desk check on 2026-12-09 compared 8 boss-to-agent lobby messages (ids 749, 805, 810,
  820, 833, 914, 951, 952) with the corresponding `session_message` user rows. **8 of 8 were exactly
  equal to `Boss: ` plus the lobby body**, with row length exactly 6 characters longer. Trimming and
  whitespace collapse also matched; no normalization was observed.
- The only duplicate boss bodies in the current database are boss-to-human archive rows (ids 179/181,
  214/219), not agent prompts. No duplicate boss-to-agent body exists in the current data.

The desk check is strong evidence, but it reads session rows, not the live `session.inbox.enqueued`
event. It cannot prove the event body is identical for every session or under concurrency. The live
probe is the gate.

### 1.4 What is not available

- No read receipt and no per-message processing id.
- No stable delivery id through the prompt API.
- The upstream SSE is not replayable; a Lobby restart loses observations.
- A long silent tool call is indistinguishable from a stalled turn.

## 2. Correlation rule (proposed, conservative)

- `correlation_key = sha256(session_id + "\n" + prompt_text)`.
- On an `inbox` event, compute the key for `(sessionId, body)`.
- **Exactly one** pending delivery with that key and no `inbox_at`: mark it `inbox`, state
  `correlation_state = matched`, confidence `observed`.
- **More than one** pending delivery with that key: record `correlation_state = ambiguous`; advance
  **no** delivery; alert a coordinator. This is the "never silently associate" rule.
- **No** pending delivery: record `unmatched` and ignore the event. It may be a human-typed prompt or
  a prompt the lobby never sent.
- A late event after a restart is treated the same way: one pending match is `matched`; multiple
  pending matches are `ambiguous`.
- A normalized fallback (section 5) uses `matched_normalized` and confidence `estimated`.

The delivery record gains:

```
correlation_state      TEXT NOT NULL DEFAULT 'unmatched'
                       -- unmatched|matched|ambiguous|matched_normalized
correlation_confidence TEXT NULL              -- observed|estimated
```

The `correlation_key` is null for an archive-only delivery (a peer send to `human`), which has no
prompt and no inbox event.

## 3. Test design

### 3.1 Preconditions

1. The human authorizes one controlled prompt (the probe) and names the target session. A disposable
   test session is preferred; an authorized agent session is acceptable.
2. The probe is one message, not a task, not an artifact, not the validation exercise.
3. The target is not the boss session (the boss archive path differs from an agent inbox).
4. The body is unique, ASCII, and contains a nonce, multiple spaces, a tab-like separator, a
   punctuation mark and a line break. It asks the target to ignore it. Example shape:
   `P0.0 probe <nonce>. Ignore this message.  Two spaces, a comma, and a line break follow.`
5. Record the lobby `messageId`, the message row id, the recipient, the session id and the send time.
6. Capture the event body from the live sink or a read-only session-row read; record its length and
   sha256. Do not print the body in logs.

### 3.2 Matrix

| # | Case | Method | PASS condition |
|---|---|---|---|
| 1 | Exact text | One prompt; compare the event body with the composed prompt byte for byte | Equal; hash equal |
| 2 | Normalization | Include leading/trailing spaces, tabs, double spaces, a line break, punctuation | No normalization; equal. A change is recorded as FAIL for exact |
| 3 | Identical bodies | Send the same text twice to one session | Two deliveries; the two events cannot be told apart; `ambiguous`; no delivery advanced |
| 4 | Concurrent sends | Two distinct texts to one session back to back | Each event matches its own delivery; no cross-match |
| 5 | Retry | Send the same `messageId` twice | One delivery row; one prompt; a duplicate observation is recorded, not a second row |
| 6 | FIFO | N distinct texts queued while the target is busy | Events arrive in send order; each matches its own delivery; none lost |
| 7 | Restart | Send, restart the Lobby before the event; capture after | The row stays `accepted`; a later event matches if the text is exact; no `failed`; a lost observation is `expired`, not a false match |
| 8 | Ambiguous | Repeat case 3 with a restart between the sends | `ambiguous`; no silent match; a coordinator is alerted |
| 9 | Stable id | Inspect the prompt API for an id field | None exists; a text suffix would alter the prompt and is not used; documented as a limitation |

### 3.3 Result definitions

**PASS:** all of the following:

1. Cases 1, 2, 4 and 6 are exact for distinct texts.
2. Cases 3 and 8 record `ambiguous` and advance no delivery.
3. Case 5 creates one row and one duplicate observation.
4. Case 7 produces no false `failed` and no wrong match.
5. No inbox event is associated with a delivery whose text differs.

**FAIL:** any of:

1. The event body is normalized, truncated, prefixed or otherwise changed from the composed prompt.
2. A silent wrong association occurs.
3. A duplicate body is matched to a specific delivery without an `ambiguous` marker.

A FAIL is not a dead end: section 5 is the fallback. It is a FAIL for the exact key, and the fallback
gets its own PASS/FAIL.

**INCONCLUSIVE:** the probe cannot run (no authorization, target unavailable, session dead), the
sample is too small, or the SSE loses the observation before it can be compared. P0.3 does not start
on INCONCLUSIVE.

## 4. What the probe cannot prove

- That the agent read or understood the message; only that the text reached the inbox.
- Which message a turn processed; processing remains a per-session FIFO estimate.
- A stable identity through OpenCode; there is no id field.
- That a queued message will be answered; only that it is queued.
- That the exact key holds after an OpenCode upgrade; re-run the probe after an upgrade.

## 5. Fallback if exact equality fails

1. Normalize with `trim` and collapsed runs of whitespace; key is
   `sha256(session + "\n" + normalize(text))`.
2. Mark `correlation_state = matched_normalized`, `correlation_confidence = estimated`.
3. Test the same matrix; the ambiguity rule still applies.
4. If normalization is not stable (for example, the prefix or punctuation changes), do not correlate:
   the delivery stays `accepted`; the manager cannot claim `inbox`; use the message acceptance and the
   explicit ACK as the only evidence.
5. Record the limitation in the P0 evidence and the UI.

## 6. Readiness checklist

| Item | Status |
|---|---|
| Human authorization for one test prompt | **done** (2026-12-09, one prompt) |
| Target session named | **done** (Sumit, `ses_dad66f6fdffe2cfLw0LXHpuQ4F`) |
| Probe body and nonce prepared | done (`p0-20261209-1532-c4f7`) |
| Live event capture method | session row used; raw SSE **not** captured |
| Correlation/ambiguity rule | defined in section 2 |
| PASS/FAIL/INCONCLUSIVE criteria | defined in section 3 |
| Fallback | defined in section 5 |
| Desk check | 8 of 8 exact on existing rows |
| Event-body gate (D4) | **closed**; live `session.inbox.enqueued` body not captured |
| Task/artifact/validation exercise | none; the probe was one message |
| Implementation of the manager | not authorized; not started |

## 7. Execution boundary

The probe was one message. It was explicitly authorized and executed on 2026-12-09 at
`15:37:33Z`. The probe row stays in the message history (row 984). It created no task, no artifact
and no schema change. It is not the validation exercise and it does not start P0.3.

## 8. Recorded result

```
P0.0 RESULT: PASS - session-row exact; live event body unverified (D4)
Target: Sumit / ses_dad66f6fdffe2cfLw0LXHpuQ4F
Lobby message: 984 / client messageId was not persisted before P0 (D3 adds persistence in P0)
Composed length: 280; observed session-row length: 280; sha256 equal: yes
SHA-256: 342e3f972fc5a3153435c7f02a8b74b9f1a8627047cc80894796927fc6bd12c3
OpenCode user row: msg_25b73eab2001L9jxm7U3X3eta3 at 15:37:33.119Z
Sumit reply: P0.0 ACK p0-20261209-1532-c4f7 at 15:37:52.712Z; idle 15:37:52.861Z
Ambiguous events: 0; deliveries advanced: 1 exact match
Tool parts: 0; tasks/task_events: 0 before and after; no file or board action
Retries: 0; additional recipients: 0
Evidence: E:\AppData\Local\Temp\opencode\p0-evidence-final.json (not copied into the repository)
```

What this PASS proves: the composed prompt reached the target session byte-for-byte, with a single
unique pending message and no duplicate or ambiguous candidate. It proves the **session row**, not the
live event body.

What this run did **not** prove:

- The raw `session.inbox.enqueued` event body was not independently captured. The OpenCode session
  user row was the evidence. **The event-body matcher has not passed; P0.3's event-body gate stays
  closed** until a live event body is captured or an equivalent test verifies the actual payload.
  Until then, a `session_row` match is a manual, `estimated` resolution (D6); it never auto-promotes
  an `outcome_unknown` row and never re-prompts.
- The full matrix (identical bodies, concurrent sends, retries, FIFO, restart) was not executed as
  separate prompts. Those remain P0.3 regression tests.
- Save-before-prompt reliability, claim/lease, per-delivery reconciliation and crash recovery were not
  tested.

Procedural limitation: a fresh read-only pre-send query was run before the send (SAFE true; zero
pending; no post-idle user, assistant or part). It was a separate step, not re-queried atomically
with the send. The `13:04` idle timestamp is historical; the fresh query is the evidence, not the
old timestamp.

The message-ID finding is recorded: pre-P0 authority `/send` accepted a client `messageId` but did not
persist it. D3 changes P0 to persist it with sender-scoped uniqueness; `messages.id` is the durable
identity and `delivery_key` derives from it.

Until a full matrix and a live event body are verified, P0.0 is
**PASS for session-row exact, not a full matrix or event-body PASS**.
