# D2 Authorization/Approval Integrity Specification (P1-v8)

Date: 2026-12-10

Status: **SPECIFICATION. Design only. Scratch-verified (see the verification report).**

Supersedes the P1-v7 D2 specification. The executable evidence is
`2026-12-10-phase-1-v8-d2-verification.md` (38 probes, all passing).

## 1. Relationship

Both directions are enforced by composite foreign keys over `implementation_ref_norm`:

- **FK (1)** approvals → authorisations on
  `(bypass_authorization_id, task_id, revision, implementation_ref_norm, human_authorizer, boss_actor)`
  → `(id, task_id, revision, implementation_ref_norm, authorized_by, authorized_boss)`.
  An approval can only name an authorisation for its own task/revision/ref **and with the same human
  and boss identities** (v8 restores the v6 identity tie inside the FK, not only in a trigger).
- **FK (2)** authorisations → approvals on
  `(consumed_approval_id, id, task_id, revision, implementation_ref_norm)` →
  `(id, bypass_authorization_id, task_id, revision, implementation_ref_norm)`.
  Consumption can only name an approval whose `bypass_authorization_id` equals this authorisation, for
  the same target.

FK (1) is skipped by SQLite when any child column is NULL, which is exactly the non-bypass case; for
`decision='bypass'` CHECK 1 forces all six columns non-null, so the FK is always enforced there.

## 2. Liveness trigger T17 (V8-1)

FK (1) proves the *identity*; it cannot prove the authorisation is still usable at insert time. T17:

```
BEFORE INSERT ON task_approvals WHEN NEW.decision = 'bypass'
AND NOT EXISTS (
  SELECT 1 FROM task_bypass_authorizations a
  WHERE a.id = NEW.bypass_authorization_id
    AND a.task_id = NEW.task_id AND a.revision = NEW.revision
    AND a.implementation_ref_norm = NEW.implementation_ref_norm
    AND a.authorized_by = NEW.human_authorizer AND a.authorized_boss = NEW.boss_actor
    AND a.terminal_kind IS NULL AND a.expires_at > NEW.ts
) -> RAISE(ABORT)
```

A terminal (consumed/revoked/superseded) or expired authorisation cannot create an approval, even by
direct SQL.

## 3. Terminal state (V8-2)

Single `terminal_kind` (consumed/revoked/superseded) + `terminal_at`, with **NULL-safe** CHECKs:

| # | CHECK |
|---|---|
| K17 | `(terminal_kind IS NULL) = (terminal_at IS NULL)` |
| K18 | `(terminal_kind IS 'consumed') = (consumed_approval_id IS NOT NULL)` |
| K19 | `(terminal_kind IS 'revoked') = (revoked_by IS NOT NULL)` |
| K20 | `terminal_kind IS NULL OR terminal_kind IN ('consumed','revoked','superseded')` |
| K22 | `terminal_kind IS NOT NULL OR (consumed_approval_id IS NULL AND revoked_by IS NULL)` |

`IS` is null-safe equality; `=` would evaluate to NULL and pass (the v7 defect, now proven by probe
K-01/K-02). Expiry stays derived: `terminal_kind IS NULL AND expires_at <= now`.

## 4. Transition trigger T7 (V8-2)

`BEFORE UPDATE` aborts unless exactly one holds **and** every binding column is unchanged:

- (a) consume: `OLD.terminal_kind IS NULL AND NEW.terminal_kind='consumed' AND
  NEW.terminal_at < OLD.expires_at AND NEW.consumed_approval_id IS NOT NULL AND NEW.revoked_by IS NULL`
- (b) revoke: `OLD.terminal_kind IS NULL AND NEW.terminal_kind='revoked' AND NEW.revoked_by IS NOT NULL
  AND NEW.consumed_approval_id IS NULL`
- (c) supersede: `OLD.terminal_kind IS NULL AND NEW.terminal_kind='superseded' AND
  OLD.expires_at <= NEW.terminal_at AND NEW.consumed_approval_id IS NULL AND NEW.revoked_by IS NULL`

T16 additionally aborts any update of a row whose `OLD.terminal_kind` is non-null; T13 and T12 abort
deletes of authorisations and approvals. Binding columns: task, revision, ref, ref_norm, boss, reason,
authorizer, authorized_at, expires_at.

Consumption at exactly `expires_at` is refused (strict `<`, probe T7-01); supersession of an unexpired
row is refused (`OLD.expires_at <= NEW.terminal_at`, probe T7-03).

## 5. Reference equality (V8-4)

`implementation_ref_norm` is a stored column with `CHECK (implementation_ref_norm = coalesce(implementation_ref,''))`
on both tables, plus `CHECK (implementation_ref IS NULL OR length(trim(implementation_ref)) > 0)`.

Normalisation rule: **exact string**, NULL → `''`; no case folding and no trimming, so `'ref-a'`,
`'REF-A '` and `'REF-A'` are three distinct references (probes REF-01/04/05). The wire value is
authoritative; the norm column is provably derived from it by the CHECK.

## 6. Pair-specific settlement (V8-3)

Two distinct queries, both explicit:

```
latest_for_pair(task, revision, ref_norm) = SELECT * FROM task_approvals
  WHERE task_id=? AND revision=? AND implementation_ref_norm=? ORDER BY id DESC LIMIT 1
latest_overall(task) = SELECT * FROM task_approvals WHERE task_id=? ORDER BY id DESC LIMIT 1
```

- **Settlement and the Done gate use `latest_for_pair`.** A newer decision for another pair neither
  satisfies nor blocks the current pair.
- **Classification (C4) uses `latest_overall`** to choose the kind (rejected/stale/ref_mismatch).

Creation and consumption both call `satisfies_gate(latest_for_pair(...))`, so a created row is never
unconsumable at creation, and a redundant bypass is refused even when a newer unrelated decision exists
(probe PAIR-01).

## 7. Creation eligibility (V8-3)

The predicate is: pair current; no satisfying decision for the pair; no live row (K21). Predecessor
terminal kind then decides the outcome:

| Pair state | Predecessor | Result |
|---|---|---|
| settled | any | 409 `approval_exists` |
| unsettled | active | 409 `bypass_authorization_exists` |
| unsettled | expired | supersede + create |
| unsettled | revoked / superseded / consumed | create |

"Consumed + later rejection" is allowed: the rejection means the pair is unsettled again.

## 8. Consumption order (V8-1)

```
BEGIN IMMEDIATE
  read auth (by id); mode/actor/task/pair/terminal/expiry checks
  latest_for_pair -> satisfies_gate -> 409 approval_exists
  classify via latest_overall -> kind, overridden
  INSERT approval (FK 1 + T17 validate)
  UPDATE auth SET terminal_kind='consumed', terminal_at=:now, consumed_approval_id=:approvalId
    WHERE id=:authId AND task_id=:taskId AND revision=auth.revision
      AND implementation_ref_norm=auth.implementation_ref_norm
      AND terminal_kind IS NULL AND expires_at > :now AND authorized_boss=caller
  if changes = 0 -> ROLLBACK
COMMIT
```

Approval first (FK 1 is satisfiable because the authorisation exists), then the update (FK 2 is
satisfiable because the approval now exists). Probe TX-01 proves the rollback leaves no approval.

## 9. Constraint inventory

K17-K20, K22 (terminal), K6/K21 (one live row), FK1/FK2 (relationships), CHECK 1-3 (audit block and
kind matrix), CHECK actor tie, CHECK ref equality, CHECK empty-ref rejection, T4/T12 (approval
immutability and delete protection), T7/T16 (authorisation transitions and immutability), T13
(authorisation delete), T17 (liveness + identity at insert). DDL is in the verification report §2.

## 10. What is structural vs service vs UI

- Structural: FK1, FK2, K17-K22, K21, CHECK 1-3, actor tie, ref equality, T4/T7/T12/T13/T16/T17.
- Transaction-level: approval-first order, conditional update, rollback.
- Service: mode/actor checks, pair re-read, `latest_for_pair`/`latest_overall` selection, refusal
  mapping, event publication.
- UI: bypass badge, capability visibility.
