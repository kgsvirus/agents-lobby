# Phase 1 - v8 Corrections to the Carried v7 Documents

Date: 2026-12-10

Status: **SPECIFICATION. Design only.**

The v7 capability-parity, normalization and error-code documents are carried forward **except** for the
points below, which P1-v8 supersedes. A reader must apply these corrections to those documents.

## 1. Normalization (supersedes v7 §3-4 on two points)

**D7 - exclude immutable roles from the snapshot.** The `0012` snapshot loops must skip `human` and
`system`, which the source treats as immutable (`task-service.ts:217,220`):

```
for each (role, capability) in DEFAULT_MATRIX_v6 WHERE role NOT IN ('human','system'):
  if missing -> override(granted=0)
for each existing (role, capability) not in DEFAULT_MATRIX_v6 WHERE role NOT IN ('human','system'):
  override(granted=1)
```

**D7 - the missing-human-row edge.** If the `human` row is absent, the database is treated as unseeded:
no overrides are written, and the seed will insert the full matrix. A database whose `human` row was
deleted by direct SQL is therefore indistinguishable from a fresh one; this is the documented
ambiguity, and the safe direction (grant defaults on a genuinely unseeded database) is chosen.

**D7 - unknown legacy capabilities.** The snapshot records them as `granted=1` overrides so the seed
leaves the rows untouched; they grant nothing because no route checks them.

## 2. Capability parity (supersedes v7 §3 on one point)

**D8 - the web save path.** `web/src/lib/tasks.ts` `saveRole` currently posts only `{capabilities}`.
It must also post `vocabulary: Capability[]` (the eight-value list) for the `client_outdated` guard to
work. The parity test asserts: server constant = web constant; an unchanged save writes no override;
a save without `vocabulary` returns `409 client_outdated` and writes nothing; an intentional removal
with the full vocabulary writes `granted=0`.

## 3. Error inventory (supersedes v7 on two points)

**D1 - remove editorial residue.** The v7 text contains "403 bypass_authorization_exists? no - 409 ..."
and "invalid_vocabulary? no - client_outdated". The canonical entries are:
`409 bypass_authorization_exists` and `409 client_outdated`; no alternatives exist.

**D3 - ref-only mismatch.** Creation returns `409 revision_conflict` when the **revision** differs and
`409 bypass_stale` when only the **reference** differs. Consumption returns `409 bypass_stale` for
either. The precedence list in the v7 error document is amended accordingly:
create: `bypass_unavailable` → `human_only` → `task_not_found` → `revision_conflict` →
`bypass_stale` → `invalid_boss` → `approval_exists` → `bypass_authorization_exists`.

## 4. Effect

The v7 documents remain frozen as historical evidence; these three corrections are part of P1-v8 and
must be read with them. No other v7 content changes.
