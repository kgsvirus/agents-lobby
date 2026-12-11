# Phase 1 - Source-to-Contract Evidence (P1-v8)

Date: 2026-12-10

Status: **EVIDENCE. Design only.**

Base `406e6f39`. Observations S1-S26 from the P1-v7 report are carried unchanged (same worktree). This
document adds what v8 changed.

## 1. Additions

| # | Claim | Evidence |
|---|---|---|
| S27 | The v7 CHECK defect is reproducible in the bundled SQLite | in-memory probe: `k=NULL, v=7` accepted by `(k='consumed')=(v IS NOT NULL)` |
| S28 | The same CHECK with `IS` rejects it | probe K-01 in the v8 harness |
| S29 | Composite FK (2) is not enforced when it is absent from the DDL - a v7 transcription gap, not a semantic limit | probe FK2-01 failed until the FK was declared, then aborted with `SQLITE_CONSTRAINT_FOREIGNKEY` |
| S30 | Approval delete needs its own trigger; authorisation delete protection does not cover it | probe DEL-02 failed until `t12_approvals_delete` was added |
| S31 | Approval-first insertion then conditional consumption rolls back cleanly | probe TX-01: approvals=0, terminal=null after the failed consumption |

## 2. Corrections to earlier evidence

None. S6 (canonical root), S14 (read-only canonical), S18 (accepted from the cited test) stand as
annotated in v7.

## 3. Unverified

The four earlier observations (drizzle filenames, real two-connection behaviour, canonical DB beyond
the read-only facts, ops-log extracts) plus: whether the generated migration reproduces the harness
DDL exactly, trigger/index names in a migrated database, and the service layer on top of the schema.

## 4. Method

Read-only source inspection plus disposable in-memory SQLite probes; no source, migration, canonical
database or runtime change.
