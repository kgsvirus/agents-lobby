# P0.2 Delivery Evidence

Date: 2026-12-10

Status: **IMPLEMENTATION EVIDENCE - P0.2 ONLY. VERSION 2 AFTER INDEPENDENT REVIEW. NOT P0.3 AUTHORIZATION.**

Audience: the human authorizing P0.2, Nia (independent QA), Jap (domain reviewer).

This document records the isolated delivery fixture and the per-recipient behavior. No live probe or canonical
dispatch was performed. The implementation record is `2026-12-10-p0-2-implementation-record.md`; the test
evidence is `2026-12-10-p0-2-test-evidence.md`; the QA handoff is `2026-12-10-p0-2-qa-handoff.md`.

## 1. Isolated fixture

Generated `2026-12-09T18:11:30.713Z` in a temporary database:

- One message: id `1`, body `hello`, sender `boss`, `delivery_state = 3`.
- Two intended recipients: A (`ses_a`) and B (`ses_b`).
- A prompt accepted; B was refused with `upstream-error`.

| Field | Recipient A | Recipient B |
|---|---|---|
| Delivery id | 1 | 2 |
| Delivery key | `1:ses_a` | `1:ses_b` |
| Session | `ses_a` | `ses_b` |
| Transport state | `accepted` | `failed` |
| Confidence | observed | observed |
| Claimed at | `2026-12-09T18:11:30.681Z` | `2026-12-09T18:11:30.687Z` |
| Claimed by | `evidence:1` | `evidence:2` |
| Lease expires | `2026-12-09T18:13:30.681Z` | `2026-12-09T18:13:30.687Z` |
| Attempt generation | 1 | 1 |
| Attempts | 1 | 1 |
| Accepted at | `2026-12-09T18:11:30.693Z` | null |
| Inbox at | null | null |
| Last error | null | `upstream-error` |

Dispatch results:

- A: `{ state: accepted }`.
- B: `{ state: failed, errorCode: upstream-error }`.

Message projection: `3` (terminal partial; accepted + failed).

## 2. Attempt records

| Attempt id | Delivery | Generation | Attempt | Worker | Result | Error |
|---|---|---|---|---|---|---|
| 1 | 1 | 1 | 1 | `evidence:1` | `accepted` | null |
| 2 | 2 | 1 | 1 | `evidence:2` | `failed` | `upstream-error` |

Each delivery has exactly one attempt. The claim transaction ended before the prompt; the attempt row and the
delivery state are durable.

## 3. Events

| Event id | Type |
|---|---|
| 1 | `coordination.delivery_changed` |
| 2 | `coordination.delivery_changed` |
| 3 | `coordination.delivery_changed` |
| 4 | `coordination.delivery_changed` |
| 5 | `coordination.delivery_changed` |
| 6 | `message.delivery` |
| 7 | `coordination.delivery_changed` |
| 8 | `message.delivery` |

The created events precede the claim/result events. The archive path is not present in this fixture (no human
recipient); the peer archive test covers it.

## 4. Other verified cases

| Case | Result |
|---|---|
| All recipients accepted | Message `1`, two accepted deliveries, response sent both |
| One accepted, one failed | Message `3`, per-recipient states, response sent/skipped |
| All failed | Message `2`, two failed deliveries, row saved with all labels |
| Timeout | `outcome_unknown`, `unknown_since` set, message `0` |
| Duplicate session | One delivery, one prompt |
| Authority duplicate | Existing message, no second prompt, `duplicate: true` |
| Authority conflict | `409 idempotency_conflict`, no second prompt |
| Concurrent authority duplicate | One message, one delivery set; both callers return the same per-recipient sent list; duplicate flags false/true |
| Peer mixed retry | Per-recipient sent/skipped, no second prompt |
| Pending retry summary | created/sending/outcome_unknown/expired map to `pending`; accepted/inbox to sent; failed/dead/cancelled/superseded to skipped |
| Peer human archive | One archive row, accepted, no prompt, message `1` |
| Dispatch never starts | Delivery `created`, message `0`, no prompt |
| Event publication failure | Delivery state remains durable; dispatch returns accepted |
| Recorder insert failure | No handles; chat prompts directly and keeps the message |

## 5. Claim and lease evidence

- Claim SQL is conditional on `transport_state = 'created'` and `attempt_generation`.
- The winning claim sets `sending`, `claimed_at`, `claimed_by`, `lease_expires_at`, `last_attempt_at`,
  increments `attempts` and inserts an attempt row.
- The second dispatch on the same delivery returns `skipped` / `claim_active`, publishes no transition and
  prompts once.
- The lease is 120 seconds; the dispatcher does not hold a SQLite transaction during the prompt.
- The lease sweep is P0.3/P0.4; the repository requires `(now, generation)` when it runs.

## 6. Compatibility projection

The per-recipient rows are authoritative. `messages.delivery_state` is derived after dispatch:

- All accepted -> `1` (sticky).
- All terminal non-success -> `2`.
- Mixed terminal -> `3`.
- Pending/unknown -> `0`.
- Zero intended recipients -> `2` only when the caller passes `noIntended: true`; a missing-row message is
  left for reconciliation.

## 7. Limits

- No correlation/inbox evidence, no reconciliation, no retry, no resolution/requeue endpoint.
- No canonical database migration or live dispatch.
- The fixture uses a fake prompt port; it proves the pipeline, not the live OpenCode body.

## 8. Evidence file

`E:\AppData\Local\Temp\opencode\p0-2-evidence\delivery-evidence.json` contains the full rows, attempts,
events and projection for the fixture.

## 9. Change history

- 2026-12-10: Initial P0.2 delivery evidence. Isolated mixed fan-out fixture and verified test cases.
- 2026-12-10: Version 2. Retry summary pending bucket and concurrent-duplicate both-caller consistency
  verified; fixture unchanged.
