# P0 Risk Register

Date: 2026-12-10

Status: **PREPARATION ONLY - NOT IMPLEMENTATION AUTHORIZATION**

Audience: the human authorizing P0, the implementation owner, the independent QA reviewer and the domain reviewer.

This document is authoritative for risk tracking. It does not authorize implementation. The implementation plan
is the primary execution document; the migration plan is authoritative for database operations; the test and QA
matrix is authoritative for evidence.

Companion documents:

- `2026-12-10-p0-implementation-plan.md`
- `2026-12-10-p0-migration-and-rollback-plan.md`
- `2026-12-10-p0-test-qa-matrix.md`
- `2026-12-10-p0-review-findings-closure.md`
- `2026-12-10-p0-implementation-authorization-checklist.md`
- `2026-12-10-p0-readiness-report.md`

## 1. Scale

| Field | Values |
|---|---|
| Severity | High: message loss, duplicate work with side effects, unrecoverable state, security or data exposure. Medium: visible misreporting, stuck delivery, manual recovery. Low: cosmetic or short-lived confusion. |
| Likelihood | High: expected in normal operation or a known race. Medium: plausible under load, crash or restart. Low: requires an unusual sequence. |
| Residual | Risk remaining after the listed mitigation and tests. |

Ranking is severity first, then likelihood. A High/High or High/Medium item blocks deployment until its gate is
green.

## 2. Register

| ID | Risk | Severity | Likelihood | Impact | Mitigation | Verification | Residual |
|---|---|---|---|---|---|---|---|
| RK1 | Duplicate prompt before a claim causes duplicate agent side effects | High | Medium | Peer reports, comments, file writes or external calls repeat | At-least-once is explicit; claim-first rules; duplicate recorded; no exactly-once claim | T03, T05-T08, T11, T18, T58 | Duplicate prompt still possible after a crash; agent judgment is the remaining guard |
| RK2 | Message lost between archive and prompt | High | Low | Recipient never sees the message; sender believes it was sent | Save-before-prompt; delivery row before prompt; per-delivery reconcile; no silent loss | T02, T04, T06, T10 | A crash before archive remains a caller retry, not a delivery |
| RK3 | Prompt outcome unknown and never resolved | High | Medium | Stuck delivery; operator cannot tell sent from not sent | outcome_unknown state; audited resolve; unknown_since/aging; no auto retry | T25-T27, T33-T37, T56, T64 | Human may leave it unknown indefinitely; aging only signals |
| RK4 | Two workers prompt one delivery | High | Medium | Duplicate prompt and split state | Atomic conditional claim; lease; generation; one worker | T01, T02, T11, T54 | A stale worker can still prompt once before fencing; duplicate recorded |
| RK5 | Lease expires while the prompt is in flight | High | Medium | Prompt lands after the row becomes unknown | Lease longer than HTTP timeout; expired -> unknown, never created; no auto retry | T08, T36, T58 | Duplicate risk remains; resolution or requeue is explicit |
| RK6 | Stale worker overwrites a requeued row | High | Low | New generation state lost; wrong prompt | Generation in claim/result/retry/sweep; stale attempt recorded; old lease ignored | T30, T31, T57, T58 | A missing attempt row logs only; no state overwrite |
| RK7 | Partial fan-out is reported as fully skipped | High | Medium | Accepted recipients look undelivered; retry may re-prompt | Per-recipient rows authoritative; projection 3; peer retry source fixed; mixed retry test | T20, T21, T22, T55 | Legacy consumers that still read the aggregate can misread 3 until updated |
| RK8 | Authority retry creates a second message | High | Medium | Duplicate message and prompt | Persisted client id; sender-scoped unique; conflict 409; no id means new message | T15, T18, T19, T20 | Without a client id the retry is intentionally a new message |
| RK9 | Peer retry reports all recipients skipped after a mixed fan-out | High | Medium | Accepted recipients not re-prompted, but reported as skipped | `#sendPeer` uses per-recipient rows; response shape preserved | T21, T55 | A client that ignores the per-recipient fields sees the aggregate only |
| RK10 | Membership or role changes make a recipient unreachable | Medium | Low | Requeue fails or prompts the wrong person | Re-resolve registry, role, allowlist, membership; 409 no_longer_reachable; cancellation | T41-T45, T53 | A change during an active claim is handled on the next action |
| RK11 | SQLite busy or a long transaction blocks the HTTP path | Medium | Medium | Send latency or timeout; lock contention | Short transactions; prompt outside SQLite; busy_timeout; no transaction during HTTP | T13 | A long external prompt still consumes a worker; it does not hold the DB |
| RK12 | Restart loses in-flight observations and state | High | Medium | Deliveries stay accepted or unknown; operator sees stale state | Durable rows; startup reconcile; unknown after lease; no false failed | T02, T05-T10, T36 | Observation gaps remain lost; the design records unknown, not a false success |
| RK13 | `/api/messages` consumers mishandle `delivery_state=3` | Medium | Medium | Dashboard or external client misreads terminal partial as pending | Document 0/1/2/3; schema accepts 3; per-recipient rows authoritative | T22, T60 | External clients outside the repo must adopt the contract |
| RK14 | Migration fails or partially applies | High | Low | Database unavailable; data at risk | Additive migration; verified backup; copy parity; restore on failure; no down migration | T53, migration gate | Restore loses writes after the backup; that window is announced |
| RK15 | `system` role gains unintended capability | High | Low | Server could assign, move or create; settings widened | Migration inserts read/comment only; immutable settings; code checks; web matrix | T49, T52, T53 | A future migration or settings edit must preserve immutability |
| RK16 | Live `session.inbox.enqueued` body differs from the composed prompt | High | Medium | Correlation misses; deliveries expire or stay accepted | P0.0 session-row evidence only; event-body gate closed; exact matcher test; fallback normalized key | T16, T25, T34 | The event-body matcher is not proven until the live payload is captured |

## 3. Deployment-blocking conditions

Deployment does not start while any of these is true:

- A High/High or High/Medium risk lacks its listed verification.
- The migration backup has not passed `PRAGMA integrity_check`.
- The 67-test gate is not green, or a test is `BLOCKED`.
- The P0.0 event-body gate is claimed as passed without a live payload or equivalent evidence.
- The `system` role has any capability beyond read and comment.
- A document in the approved baseline differs from the fourth-review hash.

## 4. Residual risk summary

The design accepts at-least-once delivery, not exactly-once. A duplicate prompt can still cause duplicate side
effects before a claim; the rules require claim-first and agent judgment. An unresolved `outcome_unknown` can
remain unknown indefinitely; aging signals it but does not decide it. A live event-body mismatch remains the
main unproven integration assumption until T16 runs. These are recorded, not hidden.

## 5. Change history

- 2026-12-10: Initial risk register. 16 risks covering duplicate prompts, loss, unknown outcomes, concurrency,
  leases, stale workers, partial fan-out, authority/peer retry, membership, transactions, restart, API
  compatibility, migration and the live event body. No implementation performed.
