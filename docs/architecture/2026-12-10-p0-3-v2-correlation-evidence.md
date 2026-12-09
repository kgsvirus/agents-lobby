# P0.3 v2 Correlation Evidence

Date: 2026-12-10

Status: **P0.3 v2 IMPLEMENTATION EVIDENCE. NOT ACCEPTED. P0.4 NOT AUTHORIZED.**

Audience: the human authorizing P0.3, Nia (independent QA), Jap (domain reviewer).

This document restates correlation semantics after the v2 corrections. No live probe was performed. The
P0.0 live event-body gate remains closed.

## 1. Evidence hierarchy (unchanged)

| Evidence | Source | Transport | Confidence | Correlation confidence |
|---|---|---|---|---|
| Exact inbox observation | Live normalized `session.inbox.enqueued` body | `inbox` | observed | observed |
| Exact session row | Read-only OpenCode `session_message`, `type = user`, `data.text` | `accepted` (unchanged) | observed (from the prompt result) | estimated |
| No evidence | none | unchanged | unchanged | unchanged |
| Ambiguous | more than one candidate | unchanged | unchanged | ambiguous |

A session row is never labelled `inbox` and never observed. The v2 tests assert both.

## 2. Correlation key (unchanged)

```
key = sha256(session_id + newline + prompt_text)
```

Stored at delivery record time. A delivery created without a key is backfilled from its message row before
session matching, and the backfill is generation-fenced.

New in v2: the key is asserted end to end through `ChatService` against the exact text the prompt port
received. The v1 document claimed this test existed; it did not.

## 3. Correlation window (changed)

The window floor is now `min(recordedAt, messageTime)`:

| Row kind | Recorded at | Floor used | Why |
|---|---|---|---|
| Recorded by the send path | dispatch time | message time (a few ms earlier) | uniform, no behaviour change |
| Reconstructed by reconciliation | reconcile time | message time | the session row was created at the original prompt, which is earlier than the reconcile |
| Archive row | record time | not a candidate | archive has no session evidence |

The floor is the same on both paths (`correlationWindowStart`), so the two cannot drift apart.

The window is not removed. A session row created before the message cannot match, which is asserted with an
identical-text row one hour older than the message.

## 4. Inbox observation safety (changed)

An observation may only settle a delivery that existed before it:

```
floor = min(recordedAt, messageTime) <= observationTime
```

| Case | Behaviour |
|---|---|
| Same observation delivered twice | the row is already `inbox`; `findByCorrelationKey` excludes settled rows; no change, no event |
| Same observation after a restart | durable state gives the same answer |
| Old observation replayed after a newer delivery with identical text | the newer delivery's floor is later than the observation; it is excluded; it stays `accepted`/`unmatched` |
| Two pending identical deliveries | both eligible, both `ambiguous`, neither advanced |
| Same text, different session | different key, no cross-talk |
| Unparsable observation timestamp | ignored entirely; fail closed |
| Three or more eligible candidates | all `ambiguous`, nothing advanced |

### Limitation, stated without softening

The event stream exposes no immutable event id, so replay safety is the ordering invariant plus
single-candidate selection, not an event ledger. A replay carrying a refreshed timestamp cannot be
distinguished from a new observation and would be treated as one; if it then found exactly one eligible
candidate it could settle it. That is bounded by exact text, exact session and a single candidate, and it is
not claimed to be exactly-once. When the source exposes an event id it must become the dedupe key.

`markInbox` still takes an evidence reference and does not persist it: there is no column for it and no
schema change was authorised. The reference is used only in the call.

## 5. Confidence and state

| Result | transport_state | transport_confidence | correlation_state | correlation_confidence |
|---|---|---|---|---|
| Exact observation, one candidate | `inbox` | observed | matched | observed |
| Exact session row, one candidate | `accepted` | observed | matched | estimated |
| Multiple candidates | unchanged | unchanged | ambiguous | observed or estimated |
| Expired delivery plus exact session row | `expired` | unchanged | unmatched | unchanged |
| Expired delivery plus exact observation | `inbox` | observed | matched | observed |
| No evidence | unchanged | unchanged | unchanged | unchanged |
| `outcome_unknown` | never a candidate | - | - | - |

## 6. Tests

- `coordination-correlation-v2.test.ts`: replay (five cases), window (intersection and negative), key
  persistence, confidence and non-promotion of expired rows.
- `coordination-correlation.test.ts`: the v1 expectations, unchanged except the fixture timestamp.
- `coordination-correlation-domain.test.ts`: key, decision, confidence, correlatable states, reconstruction.

## 7. Limits

- Live event body unverified.
- No event id in the source, so no exactly-once claim.
- Session rows are estimated evidence: presence in history is not processing.
- No normalized or fuzzy matching.

## 8. Change history

- 2026-12-10: v2 correlation evidence. Window floor corrected for reconstructed rows; observation ordering
  invariant added; key persistence now actually asserted.
