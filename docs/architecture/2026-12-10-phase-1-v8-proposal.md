# Phase 1 - Architecture and Implementation Proposal (P1-v8)

Date: 2026-12-10

Revision: **P1-v8** - supersedes P1-v7 (rejected by both reviewers).

Status: **PROPOSAL. NOT AUTHORISED.**

## 1. What v8 corrects

Four integrity residuals, all local to D2, and all now proven by executable probes:

1. **T17 restored** (liveness + identity at approval insert) on top of composite FK (1), which now
   also carries `authorized_by`/`human_authorizer` and `authorized_boss`/`boss_actor`.
2. **Null-safe terminal CHECKs** (`IS`, not `=`) plus K22; T7(c) refuses superseding an unexpired row;
   consumption at exactly `expires_at` is refused.
3. **Pair-specific settlement**: creation, consumption and the Done gate use `latest_for_pair`; only
   classification uses `latest_overall`.
4. **Reference equality** enforced by CHECK on both tables, with an exact-string normalisation rule and
   empty-ref rejection.

## 2. Unchanged (accepted by both reviewers)

Bidirectional composite FKs as the model, the single terminal column, the shared eligibility predicate,
capability parity with the old-client guard, the `0012` normalisation snapshot, the error statuses and
precedence, the lifecycle/API additions, the 74 requirements (now 80), the 42 prior dispositions, the
twelve v4 clusters, and D2's credential limitation.

## 3. D2 in one paragraph

A human authorises a bypass for an exact task, revision, reference and boss. A boss consumes it by
inserting a bypass approval that SQLite proves belongs to that authorisation (same task, revision,
reference, human and boss), then flips the authorisation to `consumed` in the same transaction. The
authorisation has exactly one terminal outcome; expiry is derived and permits revocation or
supersession, never consumption. Creation refuses settled pairs and live rows.

## 4. Verification

`2026-12-10-phase-1-v8-d2-verification.md`: 38 probes against a disposable in-memory SQLite 3.53.2
database, one per probe, all passing after two DDL corrections that prose review had missed.

## 5. Migrations

`0012` (planning, review/retro, overrides, snapshot, plan seats) and `0013` (tasks, approvals,
authorisations, composite FKs, triggers, approve seats), after applied `0011`, additive, rehearsed on
disposable copies. Canonical execution under a separate gate.

## 6. Stages

P1.1 `0012` + snapshot + seed; P1.2 skeleton; P1.3 backlog; P1.4 sprints; P1.5 membership; P1.6
`0013`; P1.7 approval + bypass + the probe suite as tests; P1.8 report + review/retro; P1.9 UI +
settings parity; P1.10 board parity.

## 7. Exclusions

As v7: notifications, presence, burndown, capacity, per-project RBAC, scheduler, autonomous
participation, deferred Coordination Manager clauses. No implementation under this package.

## 8. Credential limitation (unchanged)

The system proves a human-kind credential created the authorisation and a boss-kind credential consumed
it; it cannot prove a human pressed a button. Identity mode is required.
