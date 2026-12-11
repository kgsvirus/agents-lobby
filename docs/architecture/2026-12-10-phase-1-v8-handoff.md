# Phase 1 P1-v8 - Independent Review Handoff (prepared, NOT submitted)

Date: 2026-12-10

Status: **PREPARED. SUBMISSION NOT AUTHORISED.**

## 1. Candidate

**P1-v8 is the sole candidate.** P1-v7 (both REJECT), P1-v6, P1-v5, P1-v4 (rejected) and P1-v3 remain
preserved with manifests and review records.

## 2. Manifest

`2026-12-10-phase-1-v8-manifest.md`; its SHA-256 is published with the submission.

## 3. What changed

- **B-01/B-03/B1 (T14)**: FK (1) now carries the human and boss identities; T17 restores liveness at
  insert (terminal or expired authorisation cannot create an approval).
- **B-01/B-02/B2 (checks)**: null-safe `IS` terminal checks plus K22; T7(c) refuses unexpired
  supersession; consume boundary is strict.
- **B-04/B3 (settlement)**: settlement, gate and eligibility use `latest_for_pair`; classification uses
  `latest_overall`.
- **B-02/N1 (ref)**: `implementation_ref_norm` is CHECK-derived from the wire ref; exact-string
  normalisation; empty ref rejected.
- **New gate**: 38 executable probes against disposable SQLite; two real DDL gaps found and fixed.

## 4. Requested scrutiny

1. Do T17 and the extended FK (1) together close the insert side (liveness + identities) without
   making a legal insert impossible?
2. Are the null-safe CHECKs complete - is there any remaining combination that SQLite accepts?
3. Is `latest_for_pair` the right lookup for settlement/gate, and is the classification split sound?
4. Does the ref-equality CHECK plus the exact-string rule leave any divergence path?
5. Does the probe suite actually prove what the document claims, and is anything material unproven
   (concurrency, migration reproduction, service layer)?

## 5. Evidence discipline

The 38 probes are executed; concurrency, migration rehearsal, UI and the service layer are **specified,
not executed**. The probes use one connection and one database per case.

## 6. Review rules

Same frozen revision; verdict `ACCEPT`, `ACCEPT WITH NON-BLOCKING FINDINGS` or `REJECT`; finding ID,
severity, document/section, explanation, correction, acceptance criterion; no edits after submission;
both acceptances required.
