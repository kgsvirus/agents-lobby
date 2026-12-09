# P0.3 Correlation Evidence

Date: 2026-12-10

Status: **IMPLEMENTATION EVIDENCE - P0.3 ONLY. NOT P0.4 AUTHORIZATION.**

Audience: the human authorizing P0.3, Nia (independent QA), Jap (domain reviewer).

This document records the exact correlation evidence, confidence semantics and ambiguity behavior. No live
probe was performed. The P0.0 live event-body gate remains closed.

## 1. Evidence sources

| Evidence | Source | Confidence | Use |
|---|---|---|---|
| `inbox_event` | Live normalized `session.inbox.enqueued` body (`NormalizedEvent.kind = inbox`) | observed | Exact key match -> `inbox` |
| `session_row` | Read-only OpenCode `session_message` row, `type = user`, `data.text` | estimated | Exact text -> correlation `matched`, transport stays `accepted` |
| No evidence | No candidate or no row | unknown | No state change |
| Ambiguous | More than one candidate row or session row | observed/estimated | `ambiguous`, nothing advanced |

The reader path is `LOBBY_OPENCODE_DB_PATH`; default
`~/.local/share/opencode/opencode.db`. A missing database or table means no evidence, never a thrown
reconciliation.

## 2. Exact key

```
correlation_key = sha256(session_id + "\n" + prompt_text)
```

`prompt_text` is the composed `Boss: ...`, `Human: ...` or `Peer <name>: ...` string, not the message body.
P0.2 stores it on session deliveries at creation; a missing key is backfilled from the message row before
session-row matching.

Example: session `ses_a`, prompt `Boss: hello` ->
`cd6bbcef864d161da774db2a0544fc65d89227e064c64b76d7b09300bd6403f9`.

## 3. Exact inbox event

| Field | Example |
|---|---|
| Message id | 1 |
| Delivery id | 1 |
| Delivery key | `1:ses_a` |
| Session | `ses_a` |
| Correlation key | `cd6bbcef...6403f9` |
| Evidence | `session.inbox.enqueued` with body `Boss: hello` |
| Result | `inbox`, transport confidence observed, correlation `matched`/observed |
| Inbox at | event timestamp |
| Prompt | none |

The test uses a synthetic normalized event. The raw live event body was not independently captured; the
P0.0 session row is the only live evidence. Do not claim the live event-body matcher passed.

## 4. Exact session row

| Field | Example |
|---|---|
| Message id | 1 |
| Delivery id | 1 |
| Delivery key | `1:ses_a` |
| Session | `ses_a` |
| Correlation key | `cd6bbcef...6403f9` |
| Evidence | `session_message` user row `msg_1`, text `Boss: hello` |
| Result | transport stays `accepted`; correlation `matched`/estimated |
| Inbox at | null |

A session row must not be labeled `inbox` or observed. It proves the text exists in the session history, not
that a live inbox event was observed and not that the agent processed it.

## 5. Ambiguity, conflicts and missing evidence

| Case | Behavior |
|---|---|
| Two deliveries share one exact key | Both correlation states `ambiguous`; no transport change; no inbox_at |
| Two session rows share one exact text | Correlation `ambiguous`/estimated; no transport change |
| Duplicate inbox observation for an inbox row | Candidate set is empty (inbox_at set); no change, no new event |
| Unmatched inbox body | Log only; no row change |
| Missing correlation key | Backfilled from the message row; if the message is gone, no match |
| Stale attempt generation | `markInbox`/`markCorrelation` return null; no overwrite |
| Expired delivery + exact inbox event | `expired -> inbox` observed |
| Expired delivery + session row | No promotion; only an exact live inbox event promotes it |
| `outcome_unknown` | Never auto-resolved by correlation; stays unknown |

The ambiguity rule fails closed: a candidate is not advanced merely because its text is similar. Exact
equality is the only matcher; no normalized fallback is implemented in P0.3.

## 6. Confidence and state

| Result | transport_state | transport_confidence | correlation_state | correlation_confidence |
|---|---|---|---|---|
| Exact inbox event | `inbox` | observed | matched | observed |
| Exact session row | `accepted` (unchanged) | observed (prompt 2xx) | matched | estimated |
| Ambiguous inbox | unchanged | unchanged | ambiguous | observed |
| Ambiguous session row | unchanged | unchanged | ambiguous | estimated |
| Missing | unchanged | unchanged | unchanged | unchanged |
| Stale generation | unchanged | unchanged | unchanged | unchanged |

## 7. Tests

- `coordination-correlation-domain.test.ts`: key, decision, confidence, correlatable states, reconstruction.
- `coordination-correlation.test.ts`: exact inbox, ambiguous, unmatched, duplicate observation, expired,
  session row, multiple rows, missing-key backfill, backlog, pending FIFO, stale generation, terminal states.
- `coordination-delivery-p02.test.ts`: correlation keys are persisted at record time and pending/skipped
  mapping remains correct.

## 8. Limits

- P0.0 live event-body gate remains closed.
- The session-row reader depends on the OpenCode `session_message` schema.
- No normalized fallback, no prompt, no retry, no resolution.
- No live probe or canonical database access.

## 9. Change history

- 2026-12-10: Initial correlation evidence. Exact inbox/session-row, ambiguity, confidence and generation
  fencing recorded.
