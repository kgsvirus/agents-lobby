# Phase 1 - Risks, Decisions and Exclusions (P1-v8)

Date: 2026-12-10

Revision: **P1-v8** - supersedes P1-v7.

Status: **PROPOSAL. NOT AUTHORISED.**

## 1. Decisions added in v8

| # | Decision | Note |
|---|---|---|
| D29 | T17 restored; FK (1) extended with the human and boss names | liveness and identity are structural (B-01/B-03) |
| D30 | Terminal CHECKs use `IS`; T7(c) requires `OLD.expires_at <= NEW.terminal_at`; consume is strict `<` | B-01/B-02 |
| D31 | Settlement and gate use `latest_for_pair`; classification uses `latest_overall` | B-04/B-03 |
| D32 | `implementation_ref_norm` is CHECK-derived from the wire ref; exact-string normalisation; empty ref rejected | B-02 |
| D33 | Every D2 CHECK/trigger is executed against scratch SQLite before freeze | new mandatory gate |

No owner decision changed; D29-D33 refine the integrity model.

## 2. Risk register (v8 deltas)

| ID | Risk | L | I | Mitigation |
|---|---|---|---|---|
| PR-21 | Composite FK not reproducible by drizzle-kit | low | high | the trailing DDL is hand-appended and asserted by `PRAGMA foreign_key_list`; the harness DDL is the reference |
| PR-24 | Terminal timestamps are supplied by the service; a direct store can set a future `terminal_at` within the trigger rules | low | med | accepted; the store is trusted for the timestamp, the state machine is not |
| PR-25 | `latest_for_pair` vs `latest_overall` used inconsistently in code | medium | high | two named queries, one call site each, tested by PAIR-01 and the mixed-pair fixture |
| PR-26 | Scratch probes prove one connection only | certain | med | concurrency remains specified; two-connection tests are owed at implementation |
| PR-27 | CHECK-heavy schema slows writes | low | low | measured at implementation; the tables are small |
| PR-28 | Empty-ref rejection changes a previously accepted input | low | low | documented; API 400 |

Earlier risks (PR-1..PR-23) stand as recorded in v7; PR-4/PR-5 are now materially mitigated by T17 and
the two FKs.

## 3. Open decisions

None blocking.

## 4. Exclusions

As v7: no notifications, presence, burndown, capacity, per-project RBAC, scheduler, autonomous
participation, deferred Coordination Manager clauses. No implementation, migration or deployment.

## 5. Dependencies

P0.4 deployed (`406e6f39`, `0011`); `0012`/`0013` free; task capabilities; registry membership; O1/O3
not required.
