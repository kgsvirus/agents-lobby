# P1-v8-r1 - Corrected Revision Record

Date: 2026-12-10

Status: **CORRECTED REVISION. Design only. Review not resubmitted under this authorisation.**

The submitted P1-v8 package (manifest `7eb22156...`) is preserved unchanged. This record is the
**correction** for the three review findings Nia raised (F1 P0, F2/F3 P1) and the evidence re-run. It
supersedes specific sections of the v8 documents as listed in Ã‚Â§5.

## F1 (P0) - the executed DDL omitted `t4_approvals`

**Defect:** the data model listed `t4_approvals` (approval UPDATE abort) and D2 Ã‚Â§9 called approval
immutability structural, but the harness DDL that was executed had no `t4`. A direct store could rewrite
`bypass_kind`, `overridden_approval_id`, `body` or `ts`, losing the audit. The v8 data model Ã‚Â§5
("reproduce the scratch exactly") would have carried the omission into `0013`.

**Correction:**
- `CREATE TRIGGER t4_approvals BEFORE UPDATE ON task_approvals BEGIN SELECT RAISE(ABORT,'approval update'); END;`
  added to the harness and required in `0013`.
- Data model Ã‚Â§5 now says: reproduce the **data model and the corrected harness**, which are identical;
  if they ever differ, the data model wins and the harness is corrected.
- R-79 includes T4; R-80 says approvals and authorisations cannot be **updated or deleted**.
- Probes added: **F1-01** update a bypass approval's `bypass_kind` -> ABORT; **F1-02** update a normal
  approval's `body` -> ABORT. Both pass.

## F2 (P1) - T7(c) trusted a supplied future `terminal_at`

**Defect:** `OLD.expires_at <= NEW.terminal_at` alone lets an attacker supersede an **unexpired**
authorisation by supplying `terminal_at` past expiry. Reproduced against the v8 DDL (accepted at
13:00 with expiry 12:00). The T7-03 probe used a pre-expiry stamp and could not catch it.

**Correction - clock-bound transitions (the database clock, not the supplied value):**

- consume: `NEW.terminal_at < OLD.expires_at` **and** `NEW.terminal_at <= now`
- revoke: `NEW.terminal_at <= now`
- supersede: `OLD.expires_at <= now` **and** `OLD.expires_at <= NEW.terminal_at` **and**
  `NEW.terminal_at <= now`, where `now = strftime('%Y-%m-%dT%H:%M:%fZ','now')`

Consequence: an unexpired authorisation cannot be superseded for any supplied stamp; only a row whose
`expires_at` is at or before the database clock can. The same clock bound closes P2-05 (future
consume/revoke stamps).
Probes added: **T7-03b** (future stamp past expiry on an unexpired row -> ABORT), **T7-09** (consume
with a future stamp -> ABORT). Both pass. Lifecycle Ã‚Â§1, proposal Ã‚Â§1, data model Ã‚Â§4 and register N-12
are superseded on this point (N-12's "store is trusted for the timestamp" is withdrawn).

**Harness clock:** the previous harness used a fixed fictional timeline, which the clock check would
have invalidated. The re-run anchors all timestamps to `Date.now()` (`iso(minutes)`) and every probe
uses past/future offsets, so the clock comparisons are real, not accidental.

## F3 (P1) - creation and revocation transactions were dropped

**Defect:** the v8 D2 document claimed to supersede the v7 D2 document but kept only consumption (Ã‚Â§8)
and the eligibility table (Ã‚Â§7). The C1 creation and C5 revocation pseudocode lived only in the
superseded v7 document, written against `superseded_at`/`revoked_at`.

**Correction - restored against `terminal_kind` / `latest_for_pair`:**

### C1. Create authorisation

```
assert identity mode; caller.kind = human
BEGIN IMMEDIATE
  task = read; if missing -> 404 task_not_found
  if task pair != (revision, ref_norm) -> 409 revision_conflict / bypass_stale
  if not boss_principal(authorizedBoss) -> 400 invalid_boss
  latest = latest_for_pair(task, revision, ref_norm)
  if satisfies_gate(latest) -> 409 approval_exists          -- settled pair
  UPDATE task_bypass_authorizations
     SET terminal_kind='superseded', terminal_at=now
   WHERE target AND terminal_kind IS NULL AND expires_at <= now   -- expired predecessor only
  INSERT authorisation                                            -- K21: one live row
COMMIT
publish task.bypass_authorized
```

### C5. Revoke

```
assert identity mode; caller.kind = human
BEGIN IMMEDIATE
  UPDATE task_bypass_authorizations
     SET terminal_kind='revoked', terminal_at=now, revoked_by=caller
   WHERE id=:authId AND task_id=:taskId AND terminal_kind IS NULL
  if changes = 0 -> 404 (unknown) / 403 (task mismatch) / 409 (terminal kind)
COMMIT
publish task.bypass_revoked
```

### Concurrency matrix

| Race | Winner/loser | Loser result |
|---|---|---|
| consume / consume | write lock; first commits | second sees a terminal kind -> 409 `bypass_consumed` |
| consume / revoke | write lock | whichever loses matches zero rows -> 409 by kind |
| create / create (same target) | one row under K21 | second -> 409 `bypass_authorization_exists` |
| create / replacement | one supersede + insert | loser re-reads; K21 or settled pair -> 409 |
| create / consume | consumption of a terminal predecessor fails; creation refuses a settled pair | deterministic refusal, no dead live row |

Every mutating path uses the **immediate** transaction variant; no path reads active state outside the
write transaction.

## Evidence re-run

`docs/architecture/evidence/p1v8-r1-d2-verification.cjs`, SQLite 3.53.2, in-memory, one database per probe,
`foreign_keys=ON`, clock-anchored timestamps: **41 probes, 41 PASS, 0 FAIL** (38 previous + F1-01,
F1-02, T7-03b, T7-09; two v7 probes merged into T7-03/03b). Harness SHA-256:
`fa18679e29f56bc49f3caf92577c01c6d3fe91d28009d32c774742926d7ce524`.

**Still not proven** (unchanged): two-connection concurrency, migration reproduction, the service
layer, the planning DDL/triggers, the UI, and the settings round-trip. The probes remain
single-connection.

## P2 items (backlog, not fixed here)

Jap's P2-01..P2-10 and Nia's P2-1..P2-6 are recorded for the implementation backlog. P2-03 (publish
every hash, hash the harness) is applied here for the harness and this record; the manifest publishes
all hashes. The rest are documentation/test-coverage items and do not change the design.
