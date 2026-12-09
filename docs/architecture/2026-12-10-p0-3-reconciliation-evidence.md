# P0.3 Reconciliation Evidence

Date: 2026-12-10

Status: **IMPLEMENTATION EVIDENCE - P0.3 ONLY. NOT P0.4 AUTHORIZATION.**

Audience: the human authorizing P0.3, Nia (independent QA), Jap (domain reviewer).

This document records reconciliation decisions, state transitions, backlog handling and recovery observations.
No prompts, retries, requeues or human resolutions are implemented. No live probe was performed.

## 1. Reconciliation owner

Coordination correlation is the single reconciliation owner. The legacy chat startup reconcile that could
prompt unconfirmed peer rows is no longer started by the app. `ChatService.reconcileDeliveries` remains for
its unit tests/legacy callers only. P0.4 owns automatic retry.

## 2. Missing-row reconstruction

The reconciler scans messages with a receiver and recreates delivery rows from the labels and the legacy
message projection.

| Message `delivery_state` | Channel | Reconstructed transport | Notes |
|---|---|---|---|
| 1 | session | `accepted` | no prompt; correlation key computed for session rows |
| 2 | session | `dead` | `dead_cause = attempt_cap` |
| 3 | session | `outcome_unknown` | `unknown_since` set; never auto-resolved |
| 0 | session | `outcome_unknown` | conservative; a prompt may have landed |
| 1/2/0/3 | archive | `accepted` | peer-to-human archive has no prompt |

Labels are resolved through the registry snapshot: `human` -> archive, `boss` -> boss session, agent name ->
all sessions with that name, deduplicated. An unresolvable label creates no row and does not mark the message
zero-intended.

## 3. Partial fan-out

Example: a message to `A, B` with an existing accepted `A` row and no `B` row, message state 0:

- Existing `A` remains accepted.
- Missing `B` is reconstructed as `outcome_unknown`.
- Projection stays 0 (pending/unknown).
- No prompt is sent.
- Repeated and concurrent passes create no second `B` row.

## 4. Idempotence and concurrency

- The unique `delivery_key` makes missing-row insert idempotent.
- Two concurrent `reconcile()` calls in one test produce one row per recipient.
- Repeated `reconcile()` calls do not duplicate rows or change terminal states.
- Correlation updates are conditional on `attempt_generation`; stale updates return null.
- `markInbox` only updates `accepted`/`expired` rows with `inbox_at IS NULL`.
- Ambiguous correlation updates are idempotent.

## 5. Terminal and unknown states

Reconciliation does not advance:

- `created` (no dispatch attempt)
- `sending` (active lease)
- `expired` (unless an exact live inbox event)
- `failed`
- `dead`
- `cancelled`
- `superseded`
- `outcome_unknown` (no automatic resolution)
- `accepted` with no evidence (stays accepted)
- `inbox` (already terminal for transport)

A result observed but not persisted remains `sending`; P0.4 lease expiry owns the `outcome_unknown` transition.

## 6. Backlog and pending visibility

`pendingForSession(session)` returns created/sending/accepted/outcome_unknown/expired rows with no
`inbox_at`, ordered by id (FIFO). A two-message backlog test shows:

- Both deliveries counted before evidence.
- The exact inbox event advances only the matching delivery.
- The other stays accepted/pending.
- No redispatch, no duplicate row.

This is per-session pending visibility, not an OpenCode queue-depth claim.

## 7. Crash/restart observations

- Evidence before state update: no state change if the update fails.
- Evidence after state update: the durable row is `inbox`/matched.
- Crash during reconciliation: restart reruns the pass; unique keys and conditional updates make it
  idempotent.
- Crash after prompt/result but before persistence: the row stays `sending`; P0.4 owns expiry.
- Database busy: reconciliation uses short writes and the existing busy handling; no dedicated busy test is
  claimed.
- Stale worker: generation in the update prevents overwrite.

## 8. Projection and compatibility

- Per-recipient rows are authoritative.
- Reconstruction refreshes `messages.delivery_state` with the P0.1 0/1/2/3 projection.
- No `noIntended` guess is made for unresolvable labels.
- Existing `/api/messages` and chat behavior remain unchanged.

## 9. Limits

- No retry, requeue, human resolution, notices, activity or UI.
- Session rows are estimated evidence; `outcome_unknown` is not auto-resolved.
- The live event-body gate remains closed.
- No canonical migration or live probe.

## 10. Change history

- 2026-12-10: Initial reconciliation evidence. Reconstruction, partial fan-out, idempotence, terminal
  handling, backlog and crash/restart behavior recorded.
