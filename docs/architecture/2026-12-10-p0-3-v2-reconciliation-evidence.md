# P0.3 v2 Reconciliation Evidence

Date: 2026-12-10

Status: **P0.3 v2 IMPLEMENTATION EVIDENCE. NOT ACCEPTED. P0.4 NOT AUTHORIZED.**

Audience: the human authorizing P0.3, Nia (independent QA), Jap (domain reviewer).

This document records reconciliation behaviour after the v2 corrections: what a sweep selects, what it
writes, and what it deliberately does not do. No prompts, retries, requeues or automatic resolutions exist.

## 1. Owner (unchanged)

Coordination correlation is the only runtime reconciliation owner: once at startup and every 60 s, with the
interval cleared on close. `ChatService.reconcileDeliveries` has no runtime call site.

## 2. What a sweep selects (changed)

| Query | Predicate | Purpose |
|---|---|---|
| `listForCoordination` | messages with a receiver | reconstruction input |
| `reconciliationCandidates` | `accepted` or `expired`, `inbox_at IS NULL`, `correlation_state NOT IN ('matched','ambiguous')` | session-row correlation |
| `findByCorrelationKey` | exact key, `accepted` or `expired`, `inbox_at IS NULL` | inbox observation |

A settled row is no longer re-opened on every sweep. That is the v2 correctness change: it removes the
repeated write and event, and it removes needless OpenCode reads.

Complexity, stated rather than hidden: reconstruction still scans every message with a receiver once per
sweep, O(messages), with two short queries per message. Correctness does not depend on it; the cost is
follow-up F1.

## 3. Reconstruction (changed)

| Legacy `delivery_state` | Channel | Reconstructed transport | Notes |
|---|---|---|---|
| 1 | session | `accepted` | correlation key computed from the composed prompt |
| 2 | session | `dead` | `dead_cause = attempt_cap` |
| 3 | session | `outcome_unknown` | `unknown_since` set, never resolved |
| 0 | session | `outcome_unknown` | conservative |
| any | archive | `accepted` | peer-to-human archive has no prompt |

Two new guards:

- **Age guard**: a message younger than 120 s is skipped. Two sweep intervals, so a message inside an active
  dispatch is never claimed. This is a race reducer; the send path also handles the conflict.
- **Unique conflict**: resolved to the existing row, silently. It is the goal state, not an error. A conflict
  can no longer be interpreted as "no row exists", which is what led to the direct-prompt path.

Labels resolve through the registry snapshot; duplicate sessions are deduplicated; an unresolvable label
creates no row and does not mark the message zero-intended.

## 4. Idempotence

| Action | Mechanism |
|---|---|
| Reconstruct a missing row | unique `delivery_key`; a second pass inserts nothing |
| Mark matched | `UPDATE ... AND (correlation_state IS NOT ? OR correlation_confidence IS NOT ?)` |
| Mark ambiguous | same guard |
| Mark inbox | `inbox_at IS NULL` plus an `accepted`/`expired` predicate |
| Set correlation key | `correlation_key IS NULL` plus generation |
| Projection | recomputed from rows; the message row is only written when the value changes |

A no-op therefore returns `null` and publishes nothing. This is asserted by event count and by a sentinel
`updated_at`, not by a successful return.

## 5. Concurrency and restart

- Three concurrent passes on one process produce one transition and one event.
- A restart is simulated with a new connection and a new service over the same file: one row, one event, the
  settled state is durable.
- Every write is generation-fenced; a stale generation returns `null` and publishes nothing.

## 6. Busy database (now tested)

A write lock is held on a second connection with `busy_timeout = 0`. The reconciliation write raises
`SQLITE_BUSY`, leaves the row unchanged (`unmatched`, original timestamp), and succeeds on retry after the
lock is released.

Residual risk, stated exactly: the test covers a single blocked write. It does not cover a sweep that is
blocked while reconstructing a large backlog, and it does not cover the app-level catch, which logs and waits
for the next 60 s sweep. No claim is made that a busy database during a full sweep is verified.

A busy failure in the live inbox path loses that observation for good: `correlateInbox` is called inside a
try/catch and the event is not replayed. The session-row pass can still settle the delivery as `estimated`;
the observed inbox state is not recoverable. This is recorded as a known limitation, not fixed (P0.4).

## 7. What reconciliation never does

- Never prompts.
- Never retries or requeues.
- Never resolves `outcome_unknown`.
- Never advances `created`, `sending`, `failed`, `dead`, `cancelled`, `superseded`.
- Never promotes an `expired` row from a session row; only an exact live observation does that.
- Never writes a second logical delivery on a conflict.

## 8. Tests

- Reconstruction of states 1, 2, 3, 0 and archive.
- Partial fan-out, repeated and concurrent passes, duplicate registry entries.
- Settled rows are not re-selected.
- Age guard, conflict reuse, no second prompt.
- Restart durability, blocked write and retry.

## 9. Change history

- 2026-12-10: v2 reconciliation evidence. Settled candidates excluded, age guard and conflict reuse added,
  busy behaviour measured, complexity and residual risks stated.
