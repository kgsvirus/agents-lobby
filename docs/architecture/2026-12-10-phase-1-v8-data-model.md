# Phase 1 - Data Model and Migration Specification (P1-v8)

Date: 2026-12-10

Revision: **P1-v8** - supersedes P1-v7.

Status: **PROPOSAL. NOT AUTHORISED.**

The planning, review/retro, override, task-column and trigger inventory is unchanged from P1-v7. This
document carries the v8 D2 schema deltas; the exact DDL is in the verification report and the harness.

## 1. `task_approvals` (v8)

Columns as v7, plus:
- `implementation_ref_norm TEXT NOT NULL DEFAULT ''` with `CHECK (implementation_ref_norm = coalesce(implementation_ref,''))`
  and `CHECK (implementation_ref IS NULL OR length(trim(implementation_ref)) > 0)`.
- **Composite FK (1)** now includes identities:
  `(bypass_authorization_id, task_id, revision, implementation_ref_norm, human_authorizer, boss_actor)`
  → `task_bypass_authorizations(id, task_id, revision, implementation_ref_norm, authorized_by, authorized_boss)`.
- `UNIQUE (id, bypass_authorization_id, task_id, revision, implementation_ref_norm)` as the FK (2) target.
- CHECK 1-3 (audit block, non-bypass cleanliness, kind matrix), actor tie (`actor = boss_actor AND
  actor_kind = 'boss'` for bypass).

## 2. `task_bypass_authorizations` (v8)

- `implementation_ref_norm` and its two CHECKs (as above).
- `terminal_kind`, `terminal_at`, `consumed_approval_id`, `revoked_by`.
- **Null-safe terminal CHECKs** (K17, K18, K19, K20, K22) using `IS`.
- **Composite FK (2)**: `(consumed_approval_id, id, task_id, revision, implementation_ref_norm)` →
  `task_approvals(id, bypass_authorization_id, task_id, revision, implementation_ref_norm)`.
- `UNIQUE (id, task_id, revision, implementation_ref_norm, authorized_by, authorized_boss)` as the FK (1) target.
- `UNIQUE (id, task_id, revision, implementation_ref_norm)`.
- Partial unique K21 `(task_id, revision, implementation_ref_norm) WHERE terminal_kind IS NULL`.

## 3. Triggers (v8)

| Name | Table | Rule |
|---|---|---|
| t7_transitions | authorisations | UPDATE abort unless consume (< expiry), revoke, or supersede (>= expiry); all from a live row |
| t7_bindings | authorisations | UPDATE abort if any binding/audit column changes |
| t16_terminal_immutable | authorisations | UPDATE abort when OLD.terminal_kind IS NOT NULL |
| t13_no_delete | authorisations | DELETE abort |
| **t12_approvals_delete** | approvals | DELETE abort |
| t4_approvals | approvals | UPDATE abort (append-only) |
| **t17_bypass_insert** | approvals | BEFORE INSERT bypass: require a live authorisation matching id, task, revision, ref, human, boss, `terminal_kind IS NULL`, `expires_at > NEW.ts` |
| T5_tasks, T1_T3, T6_*, T8-T11, T15 | as v7 | unchanged |

## 4. Invariants and enforcement layer

| Invariant | Layer |
|---|---|
| Approval belongs to its authorisation (target + identities) | FK (1) |
| Consumption names that authorisation's approval | FK (2) |
| Approval only for a live authorisation | T17 |
| One terminal outcome | single column + K17-K22 |
| Terminal rows immutable / undeletable | T16, T13, T12 |
| One live authorisation per target | K21 |
| Supersession only of expired rows; strict consume boundary | T7 |
| Wire ref equals normalised ref | CHECK |
| Settlement uses the current pair | service (`latest_for_pair`) |
| Refusal mapping, classification, events | service |

## 5. Migration verification

`0012`/`0013` after `0011`; additive; `0010`/`0011` untouched; composite FKs and unique indexes
asserted through `PRAGMA foreign_key_list`/`sqlite_master`; trigger names asserted; disposable-copy
rehearsal; rollback coordinated. **Not run under this authorisation.** The scratch schema in the
verification report is the DDL that was executed; the drizzle migration must reproduce it exactly.
