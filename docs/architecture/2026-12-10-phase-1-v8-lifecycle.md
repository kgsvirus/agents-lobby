# Phase 1 - Lifecycle and Reporting (P1-v8)

Date: 2026-12-10

Revision: **P1-v8** - supersedes P1-v7.

Status: **PROPOSAL. NOT AUTHORISED.**

Item, sprint, membership, review/retro and reporting lifecycle are unchanged from P1-v7. This document
records the v8 corrections to expiry, settlement and the gate.

## 1. Expiry (v8)

Expiry is a derived condition: a row with `terminal_kind IS NULL` is active until `expires_at`, expired
afterwards. There is no stored "expired" state. An expired row has **two** exits:

- revoke (audit; `terminal_kind='revoked'`), and
- supersede by a replacement (`terminal_kind='superseded'`, `terminal_at >= expires_at`).

It can never be consumed: T7 requires `terminal_at < expires_at`, and the service predicate requires
`expires_at > now`. A consume at exactly `expires_at` is refused (probe T7-01); a supersede of an
unexpired row is refused (probe T7-03). This replaces v7's contradictory "only supersession" wording.

## 2. Settlement (v8)

Settlement, the Done gate and bypass eligibility use **the latest decision for the current
`(task, revision, implementation_ref_norm)` pair** (`latest_for_pair`). A newer decision for another
pair neither satisfies nor blocks. Classification uses `latest_overall` only to choose the bypass kind:

- `rejected` when the overall latest is a rejection for the same pair,
- `ref_mismatch` when it is for the same revision but a different ref,
- `stale` when it is for a different revision,
- `missing` when there is no decision,
- `self_approval` when the consuming boss is the task's assignee or creator and no decision satisfies.

## 3. Creation eligibility (v8)

Creation and consumption share one predicate. Predecessor terminal kind decides:

| Pair | Predecessor | Result |
|---|---|---|
| settled | any | 409 `approval_exists` |
| unsettled | active | 409 `bypass_authorization_exists` |
| unsettled | expired | supersede + create |
| unsettled | revoked / superseded / consumed | create |

A "consumed + later rejection" pair is unsettled again and may be re-authorised. No authorisation is
created that is unconsumable at creation.

## 4. Approval gate

Unchanged from v7 except the pair-specific lookup: a decision for the current pair, `approved` or
`bypass`, latest by id; self-approval refused for `approved`; bypass satisfies the gate.

## 5. Reporting

Unchanged from v7: terminal-only report, the closed identity, the started/never-started universes, the
`removed_at > started_at` boundary, `carryover_out`.

## 6. Events

Best-effort after commit. `task.approval_recorded` carries the decision; the planning item event
carries the override trio; no event creates a delivery.
